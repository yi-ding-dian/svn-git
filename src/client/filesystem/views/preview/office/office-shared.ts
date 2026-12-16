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

/** Ctrl + 滚轮（含触摸板捏合）缩放办公文档预览；缩放时给出 2 秒的百分比浮层提示。
 *  拦截冒泡，避免触发应用全局的 Ctrl+滚轮「内容字号缩放」；普通滚轮不拦截（照常滚动页面）。 */
export function useCtrlWheelZoom(ref: React.RefObject<HTMLElement | null>): {
  zoom: number;
  /** 缩放时浮现的比例提示（2 秒后自动隐藏；null = 不显示） */
  zoomTip: number | null;
} {
  const [zoom, setZoom] = useState(1);
  const [zoomTip, setZoomTip] = useState<number | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const tipTimerRef = useRef<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;
      const next = Math.min(3, Math.max(0.5, +(zoomRef.current + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)));
      setZoom(next);
      setZoomTip(Math.round(next * 100));
      if (tipTimerRef.current != null) window.clearTimeout(tipTimerRef.current);
      tipTimerRef.current = window.setTimeout(() => {
        tipTimerRef.current = null;
        setZoomTip(null);
      }, 2000);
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
  return { zoom, zoomTip };
}
