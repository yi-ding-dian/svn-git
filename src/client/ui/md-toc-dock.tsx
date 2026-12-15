/** 全屏阅读的左侧目录栏（Word 导航窗格式）：常驻、可关闭、跟随当前章节。
 *
 *  与右上角浮层（MdTocPopover）共用 MdTocList，只多一层栏壳与头部。
 *  显隐偏好存 localStorage：默认开启；用户关掉后记住（跨文件、跨会话）。
 *  做成模块级 store（useSyncExternalStore）：工具栏按钮与左栏分处两处，状态必须同步。
 */
import React, { useRef, useSyncExternalStore } from 'react';
import { t } from '../../shared/i18n/index.js';
import { MdTocList, type TocItem } from './md-toc.js';
import { Tooltip } from './tooltip.js';

const KEY = 'svn-git:md-toc-dock';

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
  return (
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
  );
}
