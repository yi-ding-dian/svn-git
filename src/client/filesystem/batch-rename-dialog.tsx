/** 批量重命名弹窗：多选条目按规则改名（查找替换 / 前缀后缀），实时预览新名字并校验，逐个执行。
 *  未版本化/忽略/文件夹项目走磁盘改名（fsMove）；版本化条目走 svn/git move（提交后生效）。 */
import React, { useMemo, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { post } from '../shared/api.js';
import { ResizableModal } from '../ui/modal-shell.js';

export interface BatchRenameItem {
  rel: string;
  name: string;
  isDir: boolean;
  code: string;
}

export function BatchRenameDialog(props: {
  items: BatchRenameItem[];
  repoType: 'svn' | 'git' | 'dir';
  onClose: () => void;
  /** 至少成功改名一项后调用：调用方刷新目录并关闭弹窗 */
  onDone: () => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [mode, setMode] = useState<'replace' | 'affix'>('replace');
  const [find, setFind] = useState('');
  const [replaceWith, setReplaceWith] = useState('');
  const [useRegex, setUseRegex] = useState(false);
  const [prefix, setPrefix] = useState('');
  const [suffix, setSuffix] = useState('');
  const [keepExt, setKeepExt] = useState(true);
  const [busy, setBusy] = useState(false);

  const { rows, error } = useMemo(() => {
    let re: RegExp | null = null;
    let regexErr = '';
    if (mode === 'replace' && useRegex && find) {
      try {
        re = new RegExp(find, 'g');
      } catch {
        regexErr = t('fs.batchRename.badRegex');
      }
    }
    const srcNames = new Set(props.items.map((it) => it.name));
    const seen = new Set<string>();
    const out = props.items.map((it) => {
      let stem = it.name;
      let ext = '';
      if (!it.isDir && keepExt) {
        const dot = it.name.lastIndexOf('.');
        if (dot > 0) {
          stem = it.name.slice(0, dot);
          ext = it.name.slice(dot);
        }
      }
      let nextStem = stem;
      if (mode === 'replace' && find) {
        nextStem = useRegex && re ? stem.replace(re, replaceWith) : stem.split(find).join(replaceWith);
      } else if (mode === 'affix') {
        nextStem = `${prefix}${stem}${suffix}`;
      }
      const nextName = nextStem + ext;
      const changed = nextName !== it.name;
      let rowErr = '';
      if (!nextStem) rowErr = t('fs.batchRename.empty');
      else if (/[/\\]/.test(nextName)) rowErr = t('fs.batchRename.badName');
      else if (seen.has(nextName)) rowErr = t('fs.batchRename.duplicate');
      else if (changed && srcNames.has(nextName)) rowErr = t('fs.batchRename.conflict');
      if (!rowErr) seen.add(nextName);
      return { it, nextName, rowErr, changed };
    });
    return { rows: out, error: regexErr };
  }, [props.items, mode, find, replaceWith, useRegex, prefix, suffix, keepExt]);

  const changedRows = rows.filter((r) => r.changed);
  const hasErr = !!error || rows.some((r) => r.rowErr);
  const canApply = !busy && !hasErr && changedRows.length > 0;

  const apply = async () => {
    if (!canApply) return;
    setBusy(true);
    let ok = 0;
    const failures: string[] = [];
    for (const row of rows) {
      if (!row.changed || row.rowErr) continue;
      const it = row.it;
      const dirPart = it.rel.includes('/') ? it.rel.slice(0, it.rel.lastIndexOf('/')) : '';
      const toRel = dirPart ? `${dirPart}/${row.nextName}` : row.nextName;
      try {
        const fsOnly = it.code === '?' || it.code === 'I' || props.repoType === 'dir';
        const r = fsOnly ? await post.fsMove(it.rel, toRel) : await post.move(it.rel, toRel);
        if (r.ok === false) failures.push(`${it.name}: ${r.message ?? ''}`);
        else ok += 1;
      } catch (e) {
        failures.push(`${it.name}: ${(e as Error).message}`);
      }
    }
    setBusy(false);
    if (ok > 0) props.onToast(t('fs.batchRename.done', { ok }));
    if (failures.length > 0) {
      props.onToast(t('fs.batchRename.failed', { n: failures.length, msg: failures[0] }), true);
    }
    if (ok > 0) props.onDone();
    else if (failures.length === 0) props.onClose();
  };

  return (
    <div className="modal-mask">
      <ResizableModal width={580} minWidth={520} onEsc={props.onClose}>
        <h3>{t('fs.batchRename.heading')}</h3>
        <div className="body">
          <div className="row" style={{ gap: 12, marginBottom: 10, flexWrap: 'wrap' }}>
            <label className="row" style={{ gap: 4 }}>
              <input type="radio" checked={mode === 'replace'} onChange={() => setMode('replace')} />
              {t('fs.batchRename.modeReplace')}
            </label>
            <label className="row" style={{ gap: 4 }}>
              <input type="radio" checked={mode === 'affix'} onChange={() => setMode('affix')} />
              {t('fs.batchRename.modeAffix')}
            </label>
          </div>
          {mode === 'replace' ? (
            <div className="row" style={{ gap: 8, marginBottom: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input
                type="text"
                placeholder={t('fs.batchRename.find')}
                value={find}
                onChange={(e) => setFind(e.target.value)}
                style={{ flex: 1, minWidth: 120 }}
              />
              <span className="dim">→</span>
              <input
                type="text"
                placeholder={t('fs.batchRename.replace')}
                value={replaceWith}
                onChange={(e) => setReplaceWith(e.target.value)}
                style={{ flex: 1, minWidth: 120 }}
              />
              <label className="row" style={{ gap: 4 }}>
                <input type="checkbox" checked={useRegex} onChange={(e) => setUseRegex(e.target.checked)} />
                {t('fs.batchRename.regex')}
              </label>
            </div>
          ) : (
            <div className="row" style={{ gap: 8, marginBottom: 8, alignItems: 'center' }}>
              <input
                type="text"
                placeholder={t('fs.batchRename.prefix')}
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                style={{ flex: 1 }}
              />
              <input
                type="text"
                placeholder={t('fs.batchRename.suffix')}
                value={suffix}
                onChange={(e) => setSuffix(e.target.value)}
                style={{ flex: 1 }}
              />
            </div>
          )}
          <label className="row" style={{ gap: 4, marginBottom: 8 }}>
            <input type="checkbox" checked={keepExt} onChange={(e) => setKeepExt(e.target.checked)} />
            {t('fs.batchRename.keepExt')}
          </label>
          {error && (
            <div className="small" style={{ color: 'var(--err)', marginBottom: 6 }}>
              {error}
            </div>
          )}
          <div className="batch-rename-list">
            <div className="batch-rename-row batch-rename-head dim small">
              <span>{t('fs.batchRename.orig')}</span>
              <span />
              <span>{t('fs.batchRename.newName')}</span>
            </div>
            {rows.map((r) => (
              <div key={r.it.rel} className={`batch-rename-row${r.rowErr ? ' err' : ''}`}>
                <span className="mono ellipsis" title={r.it.rel}>{r.it.name}</span>
                <span className="dim">→</span>
                <span className="mono ellipsis" title={r.nextName}>
                  {r.nextName}
                  {r.rowErr ? <span className="small" style={{ color: 'var(--err)', marginLeft: 8 }}>{r.rowErr}</span> : null}
                </span>
              </div>
            ))}
          </div>
        </div>
        <div className="foot">
          <button onClick={props.onClose}>{t('common.cancel')}</button>
          <button className="primary" disabled={!canApply} onClick={() => void apply()}>
            {busy ? t('fs.batchRename.running') : t('fs.batchRename.apply')}
          </button>
        </div>
      </ResizableModal>
    </div>
  );
}
