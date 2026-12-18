/** 全屏阅读的左侧目录栏（Word 导航窗格式）：常驻、可关闭、跟随当前章节、可拖动调整宽度。
 *
 *  与右上角浮层（MdTocPopover）共用 MdTocList，只多一层栏壳与头部。
 *  显隐偏好存 localStorage：默认开启；用户关掉后记住（跨文件、跨会话）。
 *  宽度也可拖动调整（右缘分隔条，双击恢复默认），存 localStorage（跨文件、跨会话）。
 *  做成模块级 store（useSyncExternalStore）：工具栏按钮与左栏分处两处，状态必须同步。
 */
import React, { useRef, useSyncExternalStore, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { MdTocList, type TocItem } from './md-toc.js';
import { Tooltip } from './tooltip.js';
import { ResizeCursor, useResizeCursor } from './use-resize-cursor.js';

const KEY = 'svn-git:md-toc-dock';
const WIDTH_KEY = 'svn-git:md-toc-dock-width';
const WIDTH_MIN = 180;
const WIDTH_MAX = 600;

/** 拖动后的宽度（px）：夹在 180 ~ min(600, 窗口 45%)，防止把正文挤没 */
function clampDockWidth(w: number): number {
  const max = Math.min(WIDTH_MAX, Math.round(window.innerWidth * 0.45));
  return Math.min(max, Math.max(WIDTH_MIN, Math.round(w)));
}

/** 读取持久化宽度；无/非法返回 null（沿用 CSS 默认自适应宽度 clamp(200px, 16vw, 300px)） */
function readDockWidth(): number | null {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n >= WIDTH_MIN && n <= WIDTH_MAX ? n : null;
  } catch {
    return null;
  }
}

/** 默认开：只有明确存过 '0' 才关 */
function read(): boolean {
  try {
    return localStorage.getItem(KEY) !== '0';
  } catch {
    return true; // 隐私模式 / 禁用存储：本次会话内仍可开关，只是不记得
  }
}

let open = read();
const subs = new Set<() => void>();

export function setMdTocDock(value: boolean): void {
  if (open === value) return;
  open = value;
  try {
    localStorage.setItem(KEY, value ? '1' : '0');
  } catch {
    /* 写不进去不影响本次会话 */
  }
  for (const fn of subs) fn();
}

export function useMdTocDock(): boolean {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => open,
  );
}

/** 左栏：头部（目录 (n) + 收起）+ 目录树。滚动容器是栏本身，头部 sticky 吸顶。 */
export function MdTocDock(props: {
  items: TocItem[];
  activeId?: string | null;
  onJump: (id: string) => void;
  onClose: () => void;
  /** 外层样式：全屏阅读时传入 md 阅读主题变量，让目录栏跟随文档主题（「跟随界面」时为 undefined） */
  style?: React.CSSProperties;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  /** 用户拖动的宽度；null = 用 CSS 默认自适应宽度 */
  const [width, setWidth] = useState<number | null>(readDockWidth);
  const { ghostRef, start: startResizeCursor, move: moveResizeCursor, stop: stopResizeCursor } = useResizeCursor();
  /** 拖动右缘分隔条：实时调宽（拖动中隐藏系统光标、显示左右调整图标，与侧栏同款手感） */
  const onResizeDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = boxRef.current ? boxRef.current.getBoundingClientRect().width : (width ?? 260);
    setWidth(clampDockWidth(startW));
    startResizeCursor(e.clientX, e.clientY);
    const onMove = (ev: MouseEvent): void => {
      moveResizeCursor(ev.clientX, ev.clientY);
      setWidth(clampDockWidth(startW + (ev.clientX - startX)));
    };
    const onUp = (ev: MouseEvent): void => {
      stopResizeCursor();
      const w = clampDockWidth(startW + (ev.clientX - startX));
      setWidth(w);
      try {
        localStorage.setItem(WIDTH_KEY, String(w));
      } catch {
        /* 隐私模式等：本次会话内仍生效 */
      }
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };
  /** 双击分隔条：恢复默认自适应宽度（清掉持久化值） */
  const resetWidth = () => {
    setWidth(null);
    try {
      localStorage.removeItem(WIDTH_KEY);
    } catch {
      /* ignore */
    }
  };
  return (
    <div className="pv-toc-dock-shell" style={width != null ? { width } : undefined}>
      <div className="pv-toc-dock" ref={boxRef} style={props.style}>
        <div className="pv-toc-dock-head">
          <span className="small dim">
            {/* 目录 ({n}) */}
            {t('fs.pv.tocCount', { n: props.items.length })}
          </span>
          <Tooltip content={t('fs.pv.tocDockHide')}>
            <button className="pv-toc-dock-close" onClick={props.onClose} aria-label={t('fs.pv.tocDockHide')}>
              ×
            </button>
          </Tooltip>
        </div>
        <MdTocList
          boxRef={boxRef}
          items={props.items}
          activeId={props.activeId}
          follow
          className="md-toc-dock-list"
          onJump={props.onJump}
        />
      </div>
      <ResizeCursor ghostRef={ghostRef} />
      {/* 右缘分隔条：左右拖调整宽度（双击恢复默认），与主侧边栏同款交互 */}
      <span
        className="toc-dock-resize"
        onMouseDown={onResizeDown}
        onDoubleClick={resetWidth}
        title={t('fs.pv.tocDockResize')}
      />
    </div>
  );
}
