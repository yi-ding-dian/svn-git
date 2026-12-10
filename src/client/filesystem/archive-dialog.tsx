/** 压缩 / 解压弹窗（右键「压缩…」「解压到…」）。
 *
 *  压缩：选格式（ZIP / tar.gz）+ 填文件名；解压：当前目录或仓库内指定目录。
 *  真正的执行在 index.tsx（后台任务 + transfer-progress），这里只收集参数并校验。 */
import React, { useState } from 'react';
import { ModalShell } from '../ui/modal-shell.js';
import { t } from '../../shared/i18n/index.js';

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
  const dest = mode === 'here' ? props.dir : custom;
  const valid = mode === 'here' || custom !== '';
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
          <button className="primary" disabled={!valid} onClick={() => props.onConfirm(dest)}>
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
      {picking &&
        props.renderPickDir?.({
          title: t('fs.archive.pickDir'),
          startDir: props.root,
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
