/** 图片查看器：缩放/平移/旋转、适应窗口与 1:1、缩略图条、灯箱、左右切换、复制图片、另存为。
 *
 *  - 左右切换按钮和缩略图条通过 nav（上层传入的当前目录图片列表 + 当前下标）渲染，
 *    切换由上层 onSelect 更新预览目标；键盘 ←/→ 由 PreviewPane 统一监听（图片模式下切图）
 *  - 主视图以图像原始像素为基准：fit 模式按视口实时算 fitScale（上限 1，不放大）；
 *    1:1 = scale 1；滚轮以光标位置为锚点缩放；旋转基于中心（pan 归零）
 *  - 单击图片（未拖动）打开灯箱放大查看；灯箱内 Esc 在捕获阶段拦截，只关灯箱不关整个预览
 *  - 图片加载失败由 onError 顶部提示，这里同步给出占位，不一直转圈 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../../../shared/i18n/index.js';

export interface ImageNavItem {
  name: string;
  rel: string;
  size: number;
  mtime: string;
}

export interface ImageNav {
  items: ImageNavItem[];
  index: number;
  onSelect: (item: ImageNavItem) => void;
}

const MIN_SCALE = 0.05;
const MAX_SCALE = 16;

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

export function ImageView(props: {
  rel: string;
  name: string;
  /** 预览视图是否激活（灯箱 Esc 监听只用激活时生效） */
  active: boolean;
  nav?: ImageNav;
  /** Ctrl/⌘ + 鼠标左键单击图片：返回列表（与键盘 Ctrl+← 一致） */
  onClose?: () => void;
  onError: (msg: string) => void;
  onToast?: (msg: string, err?: boolean) => void;
}) {
  const src = `/api/file?path=${encodeURIComponent(props.rel)}`;
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [imgErr, setImgErr] = useState(false);
  /** 适应窗口（true）或自定义缩放（false，zoom 为相对原始像素的比例） */
  const [fit, setFit] = useState(true);
  const [zoom, setZoom] = useState(1);
  /** 顺时针旋转角度：0 / 90 / 180 / 270 */
  const [rotation, setRotation] = useState(0);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [dragging, setDragging] = useState(false);
  const [lightbox, setLightbox] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const thumbsRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef({ active: false, moved: false, startX: 0, startY: 0, panX: 0, panY: 0 });

  // 切换图片：重置缩放/平移/旋转（灯箱保持打开时直接显示新图）
  useEffect(() => {
    setNatural(null);
    setImgErr(false);
    setFit(true);
    setZoom(1);
    setRotation(0);
    setPan({ x: 0, y: 0 });
    dragRef.current.active = false;
    setDragging(false);
  }, [props.rel]);

  // 视口尺寸（fit 计算基准）
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = (): void => setStageSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const rotated = rotation % 180 !== 0;
  const dispW = natural ? (rotated ? natural.h : natural.w) : 1;
  const dispH = natural ? (rotated ? natural.w : natural.h) : 1;
  const availW = Math.max(1, stageSize.w - 32);
  const availH = Math.max(1, stageSize.h - 32);
  const fitScale = natural ? Math.min(1, availW / dispW, availH / dispH) : 1;
  const scale = fit ? fitScale : zoom;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  // 滚轮缩放（以光标为锚点）：native 监听才能 preventDefault，并阻止冒泡触发全局 Ctrl+滚轮字号缩放
  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      if (!natural) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const next = clamp(scaleRef.current * factor, MIN_SCALE, MAX_SCALE);
      const rect = el.getBoundingClientRect();
      const cx = e.clientX - rect.left - rect.width / 2;
      const cy = e.clientY - rect.top - rect.height / 2;
      const ratio = next / scaleRef.current;
      setPan((p) => ({ x: cx - (cx - p.x) * ratio, y: cy - (cy - p.y) * ratio }));
      setFit(false);
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [natural]);

  // 灯箱打开时：Esc 只关灯箱（捕获阶段拦截，避免 PreviewPane 的 Esc 把整个预览也关掉）
  useEffect(() => {
    if (!lightbox || !props.active) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setLightbox(false);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [lightbox, props.active]);

  // 切换图片后把当前缩略图滚进缩略图条可视区
  useEffect(() => {
    const box = thumbsRef.current;
    const el = box?.querySelector<HTMLElement>('.img-thumb.active');
    if (!box || !el) return;
    const left = el.offsetLeft - box.clientWidth / 2 + el.offsetWidth / 2;
    box.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
  }, [props.nav?.index, props.nav?.items.length, props.rel]);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    dragRef.current = { active: true, moved: false, startX: e.clientX, startY: e.clientY, panX: pan.x, panY: pan.y };
    e.currentTarget.setPointerCapture(e.pointerId);
    window.getSelection()?.removeAllRanges();
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d.active) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) > 3) {
      d.moved = true;
      setDragging(true);
    }
    if (d.moved) setPan({ x: d.panX + dx, y: d.panY + dy });
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>): void => {
    const d = dragRef.current;
    if (!d.active) return;
    d.active = false;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    setDragging(false);
    if (!d.moved && natural) {
      if (e.ctrlKey || e.metaKey) props.onClose?.(); // Ctrl+左键返回列表
      else setLightbox(true); // 单击图片 → 灯箱放大
    }
  };

  const rotate = (delta: number): void => {
    setRotation((r) => (r + delta + 360) % 360);
    setPan({ x: 0, y: 0 });
  };
  const resetView = (): void => setPan({ x: 0, y: 0 });

  /** 复制图片到剪贴板：剪贴板图片只收 PNG，非 PNG 先经 canvas 转码 */
  const copyImage = async (): Promise<void> => {
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw new Error('unsupported');
      const res = await fetch(src);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      let png: Blob;
      if (blob.type === 'image/png') {
        png = blob;
      } else {
        const url = URL.createObjectURL(blob);
        try {
          const img = new Image();
          await new Promise<void>((resolve, reject) => {
            img.onload = () => resolve();
            img.onerror = () => reject(new Error('decode'));
            img.src = url;
          });
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('canvas');
          ctx.drawImage(img, 0, 0);
          png = await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/png');
          });
        } finally {
          URL.revokeObjectURL(url);
        }
      }
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
      props.onToast?.(t('fs.img.copied'));
    } catch {
      props.onToast?.(t('fs.img.copyFailed'), true);
    }
  };
  const saveAs = (): void => {
    const a = document.createElement('a');
    a.href = `/api/download?path=${encodeURIComponent(props.rel)}`;
    a.download = props.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const nav = props.nav;
  const showNav = Boolean(nav && nav.items.length > 1);
  const prevItem = nav && nav.index > 0 ? nav.items[nav.index - 1] : undefined;
  const nextItem = nav && nav.index < nav.items.length - 1 ? nav.items[nav.index + 1] : undefined;
  const selectPrev = (e: React.MouseEvent): void => {
    e.stopPropagation();
    if (prevItem) nav!.onSelect(prevItem);
  };
  const selectNext = (e: React.MouseEvent): void => {
    e.stopPropagation();
    if (nextItem) nav!.onSelect(nextItem);
  };

  return (
    <div className="img-view">
      <div
        className={`img-stage${dragging ? ' dragging' : ''}`}
        ref={stageRef}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <img
          className="img-stage-image"
          src={src}
          alt={props.name}
          draggable={false}
          style={
            natural
              ? {
                  width: natural.w,
                  height: natural.h,
                  transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px)) rotate(${rotation}deg) scale(${scale})`,
                }
              : { visibility: 'hidden' }
          }
          onLoad={(e) => {
            const el = e.currentTarget;
            setNatural({ w: el.naturalWidth || 1, h: el.naturalHeight || 1 });
          }}
          onError={() => {
            setImgErr(true);
            props.onError(t('fs.pv.imgFailed', { name: props.name }));
          }}
        />
        {!natural && !imgErr && (
          <div className="img-loading">
            <div className="spinner" style={{ width: 24, height: 24 }} />
          </div>
        )}
        {imgErr && !natural && (
          <div className="img-error dim small">{t('fs.pv.imgFailed', { name: props.name })}</div>
        )}
        {showNav && (
          <>
            <button
              className="img-nav img-nav-prev"
              disabled={!prevItem}
              title={t('fs.img.prev')}
              aria-label={t('fs.img.prev')}
              onClick={selectPrev}
            >
              ‹
            </button>
            <button
              className="img-nav img-nav-next"
              disabled={!nextItem}
              title={t('fs.img.next')}
              aria-label={t('fs.img.next')}
              onClick={selectNext}
            >
              ›
            </button>
          </>
        )}
        <div className="img-toolbar">
          {showNav && nav && (
            <span className="img-count">
              {nav.index + 1} / {nav.items.length}
            </span>
          )}
          <span className="img-zoom-pct">{Math.round(scale * 100)}%</span>
          <button
            className={`mini${fit ? ' primary' : ''}`}
            onClick={() => {
              setFit(true);
              resetView();
            }}
          >
            {t('fs.img.fit')}
          </button>
          <button
            className={`mini${!fit && zoom === 1 ? ' primary' : ''}`}
            onClick={() => {
              setFit(false);
              setZoom(1);
              resetView();
            }}
          >
            {t('fs.img.actual')}
          </button>
          <button className="mini" onClick={() => rotate(-90)} title={t('fs.img.rotateLeft')}>
            ↺ {t('fs.img.rotateLeft')}
          </button>
          <button className="mini" onClick={() => rotate(90)} title={t('fs.img.rotateRight')}>
            ↻ {t('fs.img.rotateRight')}
          </button>
          <button className="mini" onClick={() => void copyImage()}>
            {t('fs.img.copy')}
          </button>
          <button className="mini" onClick={saveAs}>
            {t('fs.img.save')}
          </button>
        </div>
      </div>
      {showNav && nav && (
        <div className="img-thumbs" ref={thumbsRef}>
          {nav.items.map((it, i) => (
            <button
              key={it.rel}
              className={`img-thumb${i === nav.index ? ' active' : ''}`}
              title={it.name}
              onClick={() => nav.onSelect(it)}
            >
              <img
                src={`/api/file?path=${encodeURIComponent(it.rel)}&v=${encodeURIComponent(`${it.size}-${it.mtime}`)}`}
                alt=""
                loading="lazy"
                decoding="async"
                draggable={false}
              />
            </button>
          ))}
        </div>
      )}
      {lightbox && (
        <div className="img-lightbox" onClick={() => setLightbox(false)}>
          <img src={src} alt={props.name} draggable={false} onClick={(e) => e.stopPropagation()} />
          {showNav && nav && (
            <>
              <button
                className="img-nav img-nav-prev"
                disabled={!prevItem}
                title={t('fs.img.prev')}
                aria-label={t('fs.img.prev')}
                onClick={selectPrev}
              >
                ‹
              </button>
              <button
                className="img-nav img-nav-next"
                disabled={!nextItem}
                title={t('fs.img.next')}
                aria-label={t('fs.img.next')}
                onClick={selectNext}
              >
                ›
              </button>
              <span className="img-lightbox-count">
                {nav.index + 1} / {nav.items.length}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
