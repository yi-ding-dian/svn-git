/** 压缩包内容浏览（zip / tar / tar.gz）：只读。
 *  左侧文件树（archive-tree 共用组件：单击文件即切换右侧预览），右侧按类型内联预览：
 *  文本 / Markdown / 图片 / 音频 / 视频 / PDF / Word(.docx) / Excel(.xlsx)。
 *  列表走 /api/archive-list，单条内容走 /api/archive-entry（后端限制条目大小与格式，不改动磁盘）。 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../../../shared/i18n/index.js';
import { post } from '../../../shared/api.js';
import { renderMarkdown } from '../../../shared/markdown.js';
import { isImageFile, isKnownTextFile, mediaKindOf, officeKindOf, type OfficeFileKind } from '../../../shared/utils.js';
import { OfficeBytesView } from './office/office-view.js';
import { IconResizeHorizontal } from '../../../ui/icons.js';
import { ResizeCursor, useResizeCursor } from '../../../ui/use-resize-cursor.js';
import { ArchiveTreeView, buildTree, toggleCollapsed, type ArchiveEntry, type TreeNode } from './archive-tree.js';
import { AudioPlayer } from './audio-player.js';

type PreviewState =
  | { kind: 'loading'; path: string }
  | { kind: 'text'; path: string; text: string }
  | { kind: 'md'; path: string; html: string }
  | { kind: 'image'; path: string; url: string }
  | { kind: 'video'; path: string; url: string }
  | { kind: 'audio'; path: string; url: string }
  | { kind: 'office'; path: string; buf: ArrayBuffer; officeKind: OfficeFileKind; name: string }
  | { kind: 'other'; path: string }
  | { kind: 'error'; path: string; msg: string }
  | null;

export function ArchiveView(props: { rel: string; name: string; onError: (msg: string) => void }) {
  const { rel, onError } = props;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const [entries, setEntries] = useState<ArchiveEntry[] | null>(null);
  const [err, setErr] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState>(null);
  /** 左侧文件树宽度（可拖动分隔条调整；localStorage 记住） */
  const [listWidth, setListWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem('svngit:archive-list-width'));
      return v >= 160 && v <= 800 ? v : 300;
    } catch {
      return 300;
    }
  });
  const listWidthRef = useRef(listWidth);
  listWidthRef.current = listWidth;
  const { ghostRef, start: startResizeCursor, move: moveResizeCursor, stop: stopResizeCursor } = useResizeCursor();
  const dragState = useRef<{ startX: number; startW: number } | null>(null);
  const startDrag = (e: React.MouseEvent): void => {
    dragState.current = { startX: e.clientX, startW: listWidthRef.current };
    startResizeCursor(e.clientX, e.clientY);
  };
  useEffect(() => {
    const move = (e: MouseEvent): void => {
      if (!dragState.current) return;
      moveResizeCursor(e.clientX, e.clientY);
      const w = Math.min(800, Math.max(160, dragState.current.startW + (e.clientX - dragState.current.startX)));
      setListWidth(w);
    };
    const up = (): void => {
      if (!dragState.current) return;
      dragState.current = null;
      stopResizeCursor();
      try {
        localStorage.setItem('svngit:archive-list-width', String(listWidthRef.current));
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
  }, [moveResizeCursor, stopResizeCursor]);
  const objUrlRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** 当前已发起预览的条目路径：双击会连续触发两次 click，同一文件不重复请求/闪烁 */
  const openedPathRef = useRef<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    openedPathRef.current = null;
    setEntries(null);
    setErr('');
    setCollapsed(new Set());
    setSelectedPath(null);
    setPreview(null);
    if (objUrlRef.current) {
      URL.revokeObjectURL(objUrlRef.current);
      objUrlRef.current = null;
    }
    void post
      .archiveList(rel)
      .then((r) => {
        if (cancelled) return;
        if (!r.ok) throw new Error(r.error ?? '');
        setEntries(r.entries);
      })
      .catch((e: Error) => {
        if (cancelled) return;
        setErr(e.message);
        onErrorRef.current(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [rel]);

  useEffect(
    () => () => {
      if (objUrlRef.current) URL.revokeObjectURL(objUrlRef.current);
      if (abortRef.current) abortRef.current.abort();
    },
    [],
  );

  const tree = useMemo(() => (entries ? buildTree(entries) : []), [entries]);

  const revokeObj = (): void => {
    if (objUrlRef.current) {
      URL.revokeObjectURL(objUrlRef.current);
      objUrlRef.current = null;
    }
  };
  async function errText(res: Response): Promise<string> {
    let msg = `HTTP ${res.status}`;
    try {
      const j = (await res.json()) as { error?: string };
      if (j.error) msg = j.error;
    } catch {
      /* 非 JSON 错误体 */
    }
    return msg;
  }

  const openPreview = async (node: TreeNode): Promise<void> => {
    if (node.isDir) return;
    if (openedPathRef.current === node.path) return;
    openedPathRef.current = node.path;
    setSelectedPath(node.path);
    if (abortRef.current) abortRef.current.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    revokeObj();
    const path = node.path;
    const url = `/api/archive-entry?file=${encodeURIComponent(rel)}&entry=${encodeURIComponent(node.entryName)}`;
    const kind = mediaKindOf(node.name);
    const officeKind = officeKindOf(node.name);
    try {
      if (kind || isImageFile(node.name)) {
        setPreview({ kind: 'loading', path });
        const res = await fetch(url, { signal: ac.signal });
        if (!res.ok) throw new Error(await errText(res));
        const blob = await res.blob();
        const obj = URL.createObjectURL(blob);
        objUrlRef.current = obj;
        if (isImageFile(node.name)) setPreview({ kind: 'image', path, url: obj });
        else if (kind === 'video') setPreview({ kind: 'video', path, url: obj });
        else setPreview({ kind: 'audio', path, url: obj });
        return;
      }
      if (officeKind) {
        setPreview({ kind: 'loading', path });
        const res = await fetch(url, { signal: ac.signal });
        if (!res.ok) throw new Error(await errText(res));
        const buf = await res.arrayBuffer();
        setPreview({ kind: 'office', path, buf, officeKind, name: node.name });
        return;
      }
      const lower = node.name.toLowerCase();
      if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
        setPreview({ kind: 'loading', path });
        const res = await fetch(url, { signal: ac.signal });
        if (!res.ok) throw new Error(await errText(res));
        const text = await res.text();
        setPreview({ kind: 'md', path, html: renderMarkdown(text, { baseDir: '' }) });
        return;
      }
      if (isKnownTextFile(node.name)) {
        setPreview({ kind: 'loading', path });
        const res = await fetch(url, { signal: ac.signal });
        if (!res.ok) throw new Error(await errText(res));
        const text = await res.text();
        setPreview({ kind: 'text', path, text });
        return;
      }
      setPreview({ kind: 'other', path });
    } catch (e) {
      if (ac.signal.aborted) return;
      // 失败后允许再单击同一项重试
      if (openedPathRef.current === path) openedPathRef.current = null;
      setPreview({ kind: 'error', path, msg: (e as Error).message });
    }
  };

  return (
    <div className="archive-view">
      <div className="archive-list" style={{ width: listWidth }}>
        <div className="archive-list-head dim small">
          {entries ? t('fs.archive.entryCount', { n: entries.length }) : props.name}
        </div>
        {!entries && !err && (
          <div className="office-loading">
            <div className="spinner" style={{ width: 20, height: 20 }} />
            <div className="dim small" style={{ marginTop: 6 }}>{t('fs.archive.reading')}</div>
          </div>
        )}
        {err && (
          <div className="error small" style={{ padding: 10, wordBreak: 'break-all' }}>
            {err}
          </div>
        )}
        {entries && entries.length === 0 && (
          <div className="dim small" style={{ padding: 10 }}>{t('fs.archive.emptyArchive')}</div>
        )}
        {entries && entries.length > 0 && (
          <ArchiveTreeView
            nodes={tree}
            collapsed={collapsed}
            onToggleDir={(p) => setCollapsed((prev) => toggleCollapsed(prev, p))}
            selectedPath={selectedPath}
            onSelectFile={(n) => void openPreview(n)}
          />
        )}
      </div>
      {/* 拖动调整左侧文件树与右侧预览的宽度（与历史栏/侧栏同一套分隔条样式） */}
      <div className="sb-resizer archive-resizer" onMouseDown={startDrag} title={t('fs.archive.dragResizer')}>
        <span className="sb-resizer-grip">
          <IconResizeHorizontal size={14} />
        </span>
      </div>
      <ResizeCursor ghostRef={ghostRef} />
      <div className={`archive-preview${preview?.kind === 'office' ? ' office' : ''}`}>
        {!preview && <div className="dim small archive-hint">{t('fs.archive.pickEntry')}</div>}
        {preview?.kind === 'loading' && (
          <div className="office-loading">
            <div className="spinner" style={{ width: 20, height: 20 }} />
          </div>
        )}
        {preview?.kind === 'text' && <pre className="archive-text">{preview.text}</pre>}
        {preview?.kind === 'md' && (
          <div className="md-render archive-md" dangerouslySetInnerHTML={{ __html: preview.html }} />
        )}
        {preview?.kind === 'image' && <img className="archive-image" src={preview.url} alt="" />}
        {preview?.kind === 'video' && (
          <video className="media-video archive-media" controls playsInline preload="metadata" src={preview.url} />
        )}
        {preview?.kind === 'audio' && (
          <AudioPlayer
            src={preview.url}
            onError={() => onError(t('fs.pv.mediaFailed', { name: preview.path.split('/').pop() ?? preview.path }))}
          />
        )}
        {preview?.kind === 'office' && (
          <div className="archive-office diff">
            <OfficeBytesView kind={preview.officeKind} name={preview.name} rel={preview.name} buf={preview.buf} />
          </div>
        )}
        {preview?.kind === 'other' && <div className="dim small archive-hint">{t('fs.archive.notPreviewable')}</div>}
        {preview?.kind === 'error' && (
          <div className="dim small archive-hint error">
            {t('fs.archive.notPreviewable')} ({preview.msg})
          </div>
        )}
      </div>
    </div>
  );
}
