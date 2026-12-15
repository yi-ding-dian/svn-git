/** 浮动窗口（终端多开用）：无遮罩可叠放 + 标题栏拖动移动 + 边缘/角拖拽调整大小 + 点击置顶 + 标题双击重命名。
 *
 *  与 ModalShell 的区别：没有全屏遮罩（多个终端窗口要能互相点击/叠放）、窗口位置可拖动移动；
 *  隐藏用 display:none（组件保持挂载——终端实例与连接不丢）。
 *  z-index 限制在 85~99：低于模态弹窗（.modal-mask 100），打开普通弹窗时不会挡在上面；
 *  最小化后的胶囊在更上层（见 shell/session-capsules）。 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';

/** 窗口层叠计数（85~99，不超过普通模态弹窗的 100） */
let zCounter = 84;
function nextZ(): number {
  zCounter = Math.min(99, zCounter + 1);
  return zCounter;
}

/** 新窗口初始位置的级联偏移计数（多个窗口别完全重叠） */
let cascade = 0;

export function FloatingWindow(props: {
  title: string;
  /** 标题旁的小字（路径/连接信息等） */
  subtitle?: React.ReactNode;
  /** 标题栏右侧按钮（+ / − 等），关闭按钮由窗口自己渲染 */
  titleExtra?: React.ReactNode;
  width?: number;
  height?: number;
  visible: boolean;
  onClose: () => void;
  /** 双击标题重命名（不传 = 不可改名） */
  onRename?: (title: string) => void;
  bodyStyle?: React.CSSProperties;
  foot?: React.ReactNode;
  children: React.ReactNode;
}) {
  const initW = props.width ?? 880;
  const initH = props.height ?? 560;
  const [pos, setPos] = useState(() => {
    const k = cascade++ % 8;
    return {
      left: Math.max(8, Math.round((window.innerWidth - initW) / 2) + k * 26 - 104),
      top: Math.max(8, Math.round((window.innerHeight - initH) / 2) + k * 22 - 80),
    };
  });
  const [size, setSize] = useState({ w: initW, h: initH });
  const [z, setZ] = useState(() => nextZ());
  /** 标题编辑态（双击进入；Enter/失焦保存，Esc 取消） */
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(props.title);
  useEffect(() => {
    if (!editing) setDraft(props.title);
  }, [props.title, editing]);

  const commitEdit = (): void => {
    const name = draft.trim();
    if (name && name !== props.title) props.onRename?.(name);
    setEditing(false);
  };

  // ---- 标题栏拖动移动窗口 ----
  const dragRef = useRef<{ sx: number; sy: number; left: number; top: number } | null>(null);
  const onHeadDown = (e: React.PointerEvent<HTMLHeadingElement>): void => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, select, a, textarea')) return;
    dragRef.current = { sx: e.clientX, sy: e.clientY, left: pos.left, top: pos.top };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onHeadMove = (e: React.PointerEvent<HTMLHeadingElement>): void => {
    const d = dragRef.current;
    if (!d) return;
    // 至少保留 140px 标题栏在视口内，避免窗口被拖丢
    setPos({
      left: Math.min(Math.max(d.left + e.clientX - d.sx, -(size.w - 140)), window.innerWidth - 140),
      top: Math.min(Math.max(d.top + e.clientY - d.sy, 0), window.innerHeight - 36),
    });
  };
  const onHeadUp = (e: React.PointerEvent<HTMLHeadingElement>): void => {
    if (!dragRef.current) return;
    dragRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  // ---- 右边 / 下边 / 右下角 拖拽调整大小 ----
  const resizeRef = useRef<{ dir: 'e' | 's' | 'se'; sx: number; sy: number; w: number; h: number } | null>(null);
  const startResize = (e: React.PointerEvent<HTMLDivElement>, dir: 'e' | 's' | 'se'): void => {
    if (e.button !== 0) return;
    e.stopPropagation();
    resizeRef.current = { dir, sx: e.clientX, sy: e.clientY, w: size.w, h: size.h };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const moveResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    const r = resizeRef.current;
    if (!r) return;
    const maxW = Math.round(window.innerWidth * 0.96);
    const maxH = Math.round(window.innerHeight * 0.92);
    let w = r.w;
    let h = r.h;
    if (r.dir === 'e' || r.dir === 'se') w = Math.min(maxW, Math.max(380, r.w + e.clientX - r.sx));
    if (r.dir === 's' || r.dir === 'se') h = Math.min(maxH, Math.max(260, r.h + e.clientY - r.sy));
    setSize({ w, h });
  };
  const endResize = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!resizeRef.current) return;
    resizeRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
  };

  return (
    <div
      className="modal floating-window"
      style={{
        position: 'fixed',
        left: pos.left,
        top: pos.top,
        width: size.w,
        height: size.h,
        maxWidth: 'none',
        maxHeight: 'none',
        zIndex: z,
        display: props.visible ? undefined : 'none',
      }}
      onPointerDownCapture={() => setZ(nextZ())}
    >
      <h3
        className="fw-head"
        onPointerDown={onHeadDown}
        onPointerMove={onHeadMove}
        onPointerUp={onHeadUp}
        onPointerCancel={onHeadUp}
      >
        {editing ? (
          <input
            className="fw-title-input"
            autoFocus
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitEdit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitEdit();
              else if (e.key === 'Escape') {
                setDraft(props.title);
                setEditing(false);
              }
            }}
            onPointerDown={(e) => e.stopPropagation()}
          />
        ) : (
          <span
            className={`fw-title${props.onRename ? ' fw-title-editable' : ''}`}
            title={props.onRename ? t('term.renameHint') : undefined}
            onDoubleClick={() => {
              if (!props.onRename) return;
              setDraft(props.title);
              setEditing(true);
            }}
          >
            {props.title}
          </span>
        )}
        {props.subtitle ? <span className="fw-sub dim small">{props.subtitle}</span> : null}
        <span className="fw-actions">
          {props.titleExtra}
          <button className="fw-btn fw-close" aria-label={t('common.close')} title={t('common.close')} onClick={props.onClose}>
            ✕
          </button>
        </span>
      </h3>
      <div className="body" style={props.bodyStyle}>
        {props.children}
      </div>
      {props.foot ? <div className="foot">{props.foot}</div> : null}
      <div
        className="fw-resize fw-resize-e"
        onPointerDown={(e) => startResize(e, 'e')}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
      />
      <div
        className="fw-resize fw-resize-s"
        onPointerDown={(e) => startResize(e, 's')}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
      />
      <div
        className="fw-resize fw-resize-se"
        onPointerDown={(e) => startResize(e, 'se')}
        onPointerMove={moveResize}
        onPointerUp={endResize}
        onPointerCancel={endResize}
      />
    </div>
  );
}
