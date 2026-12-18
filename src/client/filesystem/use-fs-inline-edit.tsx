/** 就地编辑：新建文件夹/文件、重命名未版本化/忽略条目。
 *  列表/网格里直接"长"出一个输入框条目或把名字换成输入框：回车确认 / 失焦确认 / Esc 取消。
 *  已版本化条目的改名不在这里（走 svn/git move 确认弹窗，由调用方分流）。 */
import React, { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { isImeComposing } from '../shared/utils.js';
import { post } from '../shared/api.js';
import type { LocateTarget } from './use-fs-locate.js';
import { namePrefixEnd } from './utils.js';

export type InlineEditState =
  | { kind: 'new'; type: 'dir' | 'file' }
  | { kind: 'rename'; rel: string }
  | null;

export function useFsInlineEdit(opts: {
  dir: string;
  repoType: 'svn' | 'git' | 'dir';
  onToast: (msg: string, err?: boolean) => void;
  load: (dir: string, force: boolean, quiet?: boolean) => Promise<unknown>;
  invalidateCache: () => void;
  setPendingLocate: React.Dispatch<React.SetStateAction<LocateTarget | null>>;
  setSelected: React.Dispatch<React.SetStateAction<Set<string>>>;
}) {
  const { dir, repoType, onToast, load, invalidateCache, setPendingLocate, setSelected } = opts;
  const [inline, setInline] = useState<InlineEditState>(null);
  const [inlineText, setInlineText] = useState('');
  /** Esc 取消时置位：onBlur 也会触发，避免"取消"又被当成确认 */
  const cancelInlineRef = useRef(false);
  /** 就地输入框（重命名时用于设置「只选前缀」的选区） */
  const inputRef = useRef<HTMLInputElement | null>(null);

  /** 重命名：默认只选中文件名前缀（扩展名不选），直接输入即替换前缀；新建（空输入框）不干预 */
  useLayoutEffect(() => {
    if (inline?.kind !== 'rename') return;
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(0, namePrefixEnd(el.value));
  }, [inline]);

  const cancelInline = () => {
    cancelInlineRef.current = true;
    setInline(null);
    setInlineText('');
  };

  /** 确认就地编辑：回车或点击别处（失焦）时调用；**名字留空 = 悄悄取消**（不当错误提示） */
  const commitInline = async () => {
    const cur = inline;
    const text = inlineText.trim();
    setInline(null);
    setInlineText('');
    if (!cur || !text) return;
    if (/[/\\]/.test(text)) {
      // 名字不能包含 / 或 \
      onToast(t('fs.inline.badName'), true);
      return;
    }
    const isRename = cur.kind === 'rename';
    const oldRel = isRename ? cur.rel : '';
    const oldName = isRename ? (oldRel.split('/').pop() ?? '') : '';
    if (isRename && text === oldName) return; // 名字没动：安静收场，不必跑一趟
    const parent = isRename ? (oldRel.includes('/') ? oldRel.slice(0, oldRel.lastIndexOf('/')) : '') : dir;
    const rel = parent ? `${parent}/${text}` : text;
    try {
      let r: { ok?: boolean; message?: string };
      if (isRename) r = await post.fsMove(oldRel, rel);
      else if (cur.type === 'dir') r = await post.newDir(rel);
      else r = await post.newFile(rel);
      invalidateCache(); // 改动了当前目录 → 失效缓存再静默强刷（与其他写操作一致）
      await load(dir, true, true);
      setPendingLocate({ rel, at: Date.now() }); // 选中并定位到刚落地的条目
      if (isRename) {
        // 已重命名为 {name}
        onToast(t('fs.inline.renamed', { name: text }));
      } else {
        // git 不跟踪目录本身：空文件夹不会出现在提交里，不提醒的话用户会以为建失败了
        // （空**文件**没这问题，git 会照常显示为未跟踪）
        onToast(
          cur.type === 'dir' && repoType === 'git'
            // 已新建 {rel} / （空目录不会被 Git 提交，放个文件进去才会出现在变更里）
            ? (r.message ?? t('fs.inline.created', { rel })) + t('fs.inline.emptyDirGit')
            // 已新建 {rel}
            : (r.message ?? t('fs.inline.created', { rel })),
        );
      }
    } catch (e) {
      // {action}失败：{msg} / 重命名 / 新建
      onToast(t('fs.inline.failed', { action: isRename ? t('fs.rename.title') : t('fs.inline.new'), msg: (e as Error).message }), true); // 同名已存在等原样带出来
    }
  };

  /** 就地编辑的输入框（新建条目与重命名共用同一份行为）：
   *  回车确认 / 失焦（点空白处）确认 / Esc 取消 —— 三者都不能打架 */
  const inlineInput = (align: 'left' | 'center', placeholder: string) => (
    <input
      ref={inputRef}
      className="inline-edit-input"
      // 输入框自身禁止拖拽：行的 draggable 会把它上面的"拖选文字"变成"拖拽条目"（HTML5 拖拽优先于文本选择）
      draggable={false}
      autoFocus
      value={inlineText}
      placeholder={placeholder}
      style={{ textAlign: align }}
      onChange={(e) => setInlineText(e.target.value)}
      onKeyDown={(e) => {
        if (isImeComposing(e)) return; // 输入法选词不算确认/取消
        if (e.key === 'Enter') {
          e.preventDefault();
          void commitInline();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelInline();
        }
      }}
      onBlur={() => {
        if (cancelInlineRef.current) {
          cancelInlineRef.current = false; // Esc 取消触发的失焦：什么都不做
          return;
        }
        void commitInline();
      }}
    />
  );

  /** 进入「新建文件夹/文件」就地输入（清掉旧选中：焦点即将转到新条目上） */
  const startCreate = (type: 'dir' | 'file') => {
    setSelected(new Set()); // 焦点已转到即将生成的条目上，清掉旧选中免得看着像"还选着上一个"
    setInlineText('');
    cancelInlineRef.current = false;
    setInline({ kind: 'new', type });
  };
  /** 进入「重命名」就地输入（保持该条目选中：一看就知道在改哪个） */
  const startRename = (rel: string) => {
    setSelected(new Set([rel])); // 就地改名时保持该条目选中（一看就知道在改哪个）
    setInlineText(rel.split('/').pop() ?? '');
    cancelInlineRef.current = false;
    setInline({ kind: 'rename', rel });
  };

  return { inline, inlineInput, startCreate, startRename };
}
