/** 办公文档预览共用：页面留白、预览滚动容器查找、Ctrl+滚轮缩放提示。 */
import React, { useEffect, useRef, useState } from 'react';

/** 页面左右留白（随容器宽度伸缩 24–80px）：页面不顶到预览区边缘，阅读更舒服 */
export function pageGutter(width: number): number {
  return Math.min(80, Math.max(24, Math.round(width * 0.05)));
}

/** .diff 滚动容器（预览面板的正文滚动层）：PDF 翻页/当前页计算都用它 */
export function scrollHostOf(el: HTMLElement | null): HTMLElement | null {
  return (el?.closest('.diff') as HTMLElement | null) ?? el;
}

/** 缩放提示：百分比 + 触发时的鼠标位置（与 md 内容缩放提示一样跟随鼠标显示） */
export interface ZoomTip {
  pct: number;
  x: number;
  y: number;
}

/** 缩放锚点：鼠标在滚动容器可视区内的偏移 + 该点在文档内容中的比例（scrollTop/scrollHeight 口径）。
 *  文档缩放会改变内容高度，若不补偿滚动位置，视口内容会整体跳动（页面"跑动"）。 */
export interface ZoomAnchor {
  x: number;
  y: number;
  ratioX: number;
  ratioY: number;
}

/** 记录缩放前鼠标下的内容锚点 */
export function captureZoomAnchor(el: HTMLElement | null, clientX: number, clientY: number): ZoomAnchor | null {
  const sc = scrollHostOf(el);
  if (!sc) return null;
  const r = sc.getBoundingClientRect();
  const x = Math.max(0, Math.min(sc.clientWidth, clientX - r.left));
  const y = Math.max(0, Math.min(sc.clientHeight, clientY - r.top));
  const sw = sc.scrollWidth || 1;
  const sh = sc.scrollHeight || 1;
  return { x, y, ratioX: (sc.scrollLeft + x) / sw, ratioY: (sc.scrollTop + y) / sh };
}

/** 缩放重排完成后恢复滚动位置：让鼠标下的文档内容点仍在原处（按新尺寸同比例换算） */
export function restoreZoomAnchor(el: HTMLElement | null, anchor: ZoomAnchor | null): void {
  if (!anchor) return;
  const sc = scrollHostOf(el);
  if (!sc) return;
  const sw = sc.scrollWidth || 1;
  const sh = sc.scrollHeight || 1;
  const maxLeft = Math.max(0, sc.scrollWidth - sc.clientWidth);
  const maxTop = Math.max(0, sc.scrollHeight - sc.clientHeight);
  sc.scrollLeft = Math.max(0, Math.min(maxLeft, anchor.ratioX * sw - anchor.x));
  sc.scrollTop = Math.max(0, Math.min(maxTop, anchor.ratioY * sh - anchor.y));
}

/** Ctrl + 滚轮（含触摸板捏合）缩放办公文档预览；缩放时给出与 md 内容缩放一致的百分比浮层提示（0.9 秒，跟随鼠标）。
 *  拦截冒泡，避免触发应用全局的 Ctrl+滚轮「内容字号缩放」；普通滚轮不拦截（照常滚动页面）。
 *  实际缩放时记录 zoomAnchorRef（调用方在重排完成后用 restoreZoomAnchor 恢复位置，避免页面跳动）。 */
export function useCtrlWheelZoom(ref: React.RefObject<HTMLElement | null>): {
  zoom: number;
  /** 缩放时浮现的比例提示（0.9 秒后自动隐藏；null = 不显示） */
  zoomTip: ZoomTip | null;
  /** 待恢复的滚动锚点（视图在缩放重排后取走并恢复，然后置 null） */
  zoomAnchorRef: React.MutableRefObject<ZoomAnchor | null>;
} {
  const [zoom, setZoom] = useState(1);
  const [zoomTip, setZoomTip] = useState<ZoomTip | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const tipTimerRef = useRef<number | null>(null);
  const zoomAnchorRef = useRef<ZoomAnchor | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;
      const next = Math.min(3, Math.max(0.5, +(zoomRef.current + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)));
      if (next !== zoomRef.current) zoomAnchorRef.current = captureZoomAnchor(el, e.clientX, e.clientY);
      setZoom(next);
      setZoomTip({ pct: Math.round(next * 100), x: e.clientX, y: e.clientY });
      if (tipTimerRef.current != null) window.clearTimeout(tipTimerRef.current);
      tipTimerRef.current = window.setTimeout(() => {
        tipTimerRef.current = null;
        setZoomTip(null);
      }, 900);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      if (tipTimerRef.current != null) {
        window.clearTimeout(tipTimerRef.current);
        tipTimerRef.current = null;
      }
    };
  }, [ref]);
  return { zoom, zoomTip, zoomAnchorRef };
}
