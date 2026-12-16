/** 压缩 / 解压弹窗（右键「压缩…」「解压到…」）。
 *
 *  压缩：选格式（ZIP / tar.gz）+ 填文件名；解压：当前目录或仓库内指定目录。
 *  真正的执行在 index.tsx（后台任务 + transfer-progress），这里只收集参数并校验。 */
import React, { useEffect, useMemo, useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { t } from '../../shared/i18n/index.js';
import { post } from '../shared/api.js';
import { ArchiveTreeView, buildTree, toggleCollapsed, type ArchiveEntry } from './views/preview/archive-tree.js';

/** 目录选择弹窗的参数：组件实例由 shell 组合根注入（filesystem 域不直接引用 repo 域的弹窗，
 *  「目录选择」界面属于打开项目流程，跨域引用会破坏前端分层，见 check-boundaries）。 */
export interface PickDirRequest {
  title: string;
  startDir: string;
  restrictTo?: string;
  allowFiles?: boolean;
  onPick: (path: string) => void;
  onClose: () => void;
}

export type RenderPickDir = (props: PickDirRequest) => React.ReactNode;

/** 仓库根绝对路径 + 当前浏览目录（相对仓库根）→ 绝对路径（分隔符跟随 root） */
function absDirOf(root: string, dir: string): string {
  const sep = root.includes('\\') ? '\\' : '/';
  const r = root.replace(/[\\/]+$/, '');
  if (!dir) return r;
  return `${r}${sep}${dir.replace(/\//g, sep)}`;
}

/** 仓库根绝对路径 → 相对路径（'/' 分隔）；不在根内返回 '' */
function relOfRoot(root: string, abs: string): string {
  const r = root.replace(/[\\/]+$/, '');
  const a = abs.replace(/[\\/]+$/, '');
  if (!a.startsWith(r)) return '';
  return a.slice(r.length).replace(/^[\\/]+/, '').replace(/\\/g, '/');
}

/** 默认压缩包名：单选取原名去掉压缩扩展名；多选取当前目录名 */
function defaultName(items: { name: string }[], dir: string): string {
  const base =
    items.length === 1
      ? items[0]!.name.replace(/\.(zip|tar|tar\.gz|tgz)$/i, '')
      : dir.split('/').filter(Boolean).pop() ?? '';
  return base || 'archive';
}

export function ArchiveCompressModal(props: {
  dir: string;
  items: { rel: string; name: string; isDir: boolean }[];
  onConfirm: (format: 'zip' | 'tar.gz', name: string) => void;
  onClose: () => void;
}) {
  const [format, setFormat] = useState<'zip' | 'tar.gz'>('zip');
  const [name, setName] = useState(() => defaultName(props.items, props.dir));
  // 文件名不能带路径分隔符（后端也会拒）；空名不允许
  const valid = name.trim() !== '' && !/[\\/]/.test(name) && name.trim() !== '.' && name.trim() !== '..';
  const submit = () => {
    if (!valid) return;
    props.onConfirm(format, name.trim());
  };
  return (
    <ModalShell
      title={t('fs.archive.compressTitle')}
      width={460}
      minWidth={380}
      closeIcon
      onClose={props.onClose}
      foot={
        <>
          <button onClick={props.onClose}>{t('common.cancel')}</button>
          <button className="primary" disabled={!valid} onClick={submit}>
            {t('fs.archive.confirmCompress')}
          </button>
        </>
      }
    >
      <div className="form-row">
        <label>{t('fs.archive.format')}</label>
        <div className="row" style={{ gap: 16 }}>
          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
            <input type="radio" checked={format === 'zip'} onChange={() => setFormat('zip')} />
            <span>{t('fs.archive.formatZip')}</span>
          </label>
          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
            <input type="radio" checked={format === 'tar.gz'} onChange={() => setFormat('tar.gz')} />
            <span>{t('fs.archive.formatTarGz')}</span>
          </label>
        </div>
      </div>
      <div className="form-row">
        <label>{t('fs.archive.name')}</label>
        <input
          type="text"
          autoFocus
          value={name}
          placeholder={t('fs.archive.namePlaceholder')}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit();
          }}
        />
      </div>
    </ModalShell>
  );
}

export function ArchiveExtractModal(props: {
  /** 当前浏览目录（相对仓库根；'' = 根） */
  dir: string;
  file: { rel: string; name: string };
  /** 仓库根绝对路径（目录选择器的范围） */
  root: string;
  onConfirm: (destDir: string) => void;
  onClose: () => void;
  /** 目录选择弹窗（由 shell 组合根注入；不传则不显示「选择目录」按钮） */
  renderPickDir?: RenderPickDir;
}) {
  const [mode, setMode] = useState<'here' | 'custom'>('here');
  const [custom, setCustom] = useState('');
  const [picking, setPicking] = useState(false);
  /** 「解压到子文件夹」：包内没有单一顶层目录时会平铺到目标目录，默认勾上包一层（以压缩包名命名） */
  const [wrapDir, setWrapDir] = useState(false);
  const [wrapTouched, setWrapTouched] = useState(false);
  const baseDest = mode === 'here' ? props.dir : custom;
  const valid = mode === 'here' || custom !== '';
  // 解压后目录树预览：只读列出压缩包内结构（根为当前选择的目标目录）；加载失败不影响解压
  const [entries, setEntries] = useState<ArchiveEntry[] | null>(null);
  const [listErr, setListErr] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const fileRel = props.file.rel;
  useEffect(() => {
    let cancelled = false;
    setEntries(null);
    setListErr('');
    setCollapsed(new Set());
    void post
      .archiveList(fileRel)
      .then((r) => {
        if (cancelled) return;
        if (!r.ok) throw new Error(r.error ?? '');
        setEntries(r.entries);
        // 条目很多时默认全部收起（只显示顶层），避免弹窗卡顿
        if (r.entries.length > 300) {
          const dirs = new Set<string>();
          for (const e of r.entries) {
            const clean = e.name.replace(/^\/+/, '').replace(/\/+$/, '');
            if (e.isDir && clean) dirs.add(clean);
          }
          setCollapsed(dirs);
        }
      })
      .catch((e: Error) => {
        if (!cancelled) setListErr(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [fileRel]);
  const tree = useMemo(() => (entries ? buildTree(entries) : []), [entries]);
  /** 包内所有文件是否都在同一个顶层目录里；否则（顶层直接是文件或有多个顶层项）直接解会平铺/散开 */
  const needWrap = useMemo(() => {
    if (!entries) return false;
    const files = entries.filter((e) => !e.isDir);
    if (files.length === 0) return false;
    let top: string | null = null;
    for (const e of files) {
      const segs = e.name.replace(/^\/+/, '').split('/').filter(Boolean);
      if (segs.length < 2) return true;
      if (top == null) top = segs[0]!;
      else if (top !== segs[0]) return true;
    }
    return false;
  }, [entries]);
  const wrapName = useMemo(() => {
    const base = props.file.name.replace(/\.(zip|tar\.gz|tgz|tar)$/i, '').trim();
    return base || 'archive';
  }, [props.file.name]);
  useEffect(() => {
    if (!wrapTouched) setWrapDir(needWrap);
  }, [needWrap, wrapTouched]);
  const wrapActive = needWrap && wrapDir;
  const finalDest = wrapActive ? (baseDest ? `${baseDest}/${wrapName}` : wrapName) : baseDest;
  const destLabel = mode === 'custom' && !custom ? '…' : finalDest ? `${finalDest}/` : '/';
  return (
    <ModalShell
      title={t('fs.archive.extractTitle')}
      width={500}
      minWidth={420}
      closeIcon
      onClose={props.onClose}
      foot={
        <>
          <button onClick={props.onClose}>{t('common.cancel')}</button>
          <button className="primary" disabled={!valid} onClick={() => props.onConfirm(finalDest)}>
            {t('fs.archive.confirmExtract')}
          </button>
        </>
      }
    >
      <div className="form-row">
        <label>{t('fs.archive.dest')}</label>
        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
          <input type="radio" checked={mode === 'here'} onChange={() => setMode('here')} />
          <span>{t('fs.archive.destHere', { dir: props.dir || t('fs.repoRootDir') })}</span>
        </label>
        <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
          <input type="radio" checked={mode === 'custom'} onChange={() => setMode('custom')} />
          <span>{t('fs.archive.destCustom')}</span>
        </label>
        {mode === 'custom' && (
          <div className="row" style={{ gap: 8, marginTop: 6 }}>
            <span
              className="mono"
              style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              title={custom}
            >
              {custom ? `${custom}/` : '—'}
            </span>
            <button onClick={() => setPicking(true)} disabled={!props.renderPickDir}>
              {t('fs.archive.pickDir')}
            </button>
          </div>
        )}
      </div>
      {needWrap && (
        <div className="form-row" style={{ marginTop: 6 }}>
          <label className="row" style={{ gap: 6, cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={wrapDir}
              onChange={(e) => {
                setWrapTouched(true);
                setWrapDir(e.target.checked);
              }}
            />
            <span>{t('fs.archive.wrapSubdir', { name: wrapName })}</span>
          </label>
        </div>
      )}
      <div className="form-row" style={{ marginTop: 8 }}>
        <label>
          {t('fs.archive.treePreview')}
          {entries ? ` · ${t('fs.archive.entryCount', { n: entries.length })}` : ''}
        </label>
        <div className="archive-tree-preview">
          {!entries && !listErr && (
            <div className="row dim small" style={{ padding: 10, gap: 8, alignItems: 'center' }}>
              <span className="spinner" style={{ width: 16, height: 16 }} />
              {t('fs.archive.treeLoading')}
            </div>
          )}
          {listErr && (
            <div className="dim small" style={{ padding: 10 }}>
              {t('fs.archive.treeFailed')}
            </div>
          )}
          {entries && entries.length === 0 && (
            <div className="dim small" style={{ padding: 10 }}>
              {t('fs.archive.emptyArchive')}
            </div>
          )}
          {entries && entries.length > 0 && (
            <ArchiveTreeView
              nodes={tree}
              rootLabel={destLabel}
              collapsed={collapsed}
              onToggleDir={(p) => setCollapsed((prev) => toggleCollapsed(prev, p))}
              compact
            />
          )}
        </div>
      </div>
      {picking &&
        props.renderPickDir?.({
          title: t('fs.archive.pickDir'),
          // 以当前浏览目录为定位（范围仍限仓库根内）
          startDir: absDirOf(props.root, props.dir),
          restrictTo: props.root,
          onPick: (abs) => {
            setCustom(relOfRoot(props.root, abs));
            setPicking(false);
          },
          onClose: () => setPicking(false),
        })}
    </ModalShell>
  );
}
