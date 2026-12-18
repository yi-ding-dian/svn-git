/** PDF 预览：pdfjs-dist legacy 按需渲染到 canvas（占位页 + 可视区渲染 + 离屏释放），
 *  连续滚动 + 适应宽度 + Ctrl+滚轮缩放 + 翻页/页码点击可编辑跳转。 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import { isImeComposing } from '../../../../shared/utils.js';
import type { TocItem } from '../../../../ui/md-toc.js';
import { pageGutter, restoreZoomAnchor, scrollHostOf, useCtrlWheelZoom } from './office-shared.js';

/** Chromium < 98（例如 Deepin 自带浏览器 93）没有 structuredClone：pdf.js v4 处理部分图片数据时会调用，
 *  缺失会让页面渲染卡住/报 drawImage 错。主线程先补一份；worker 侧由 scripts/build-web.mjs 在复制
 *  pdf.worker.min.mjs 时把 scripts/structured-clone-polyfill.js 拼在文件头。 */
function installStructuredClonePolyfill(): void {
  if (typeof globalThis.structuredClone === 'function') return;
  const clone = (v: unknown, seen: WeakMap<object, unknown>): unknown => {
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v)) return seen.get(v);
    if (v instanceof ArrayBuffer) return v.slice(0);
    if (ArrayBuffer.isView(v)) {
      if (v instanceof DataView) return new DataView(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
      const Ctor = v.constructor as new (src: ArrayBufferView) => ArrayBufferView;
      return new Ctor(v);
    }
    if (v instanceof Date) return new Date(v.getTime());
    if (v instanceof RegExp) return new RegExp(v.source, v.flags);
    if (v instanceof Map) {
      const m = new Map();
      seen.set(v, m);
      v.forEach((val, k) => m.set(clone(k, seen), clone(val, seen)));
      return m;
    }
    if (v instanceof Set) {
      const s = new Set();
      seen.set(v, s);
      v.forEach((val) => s.add(clone(val, seen)));
      return s;
    }
    if (Array.isArray(v)) {
      const a: unknown[] = [];
      seen.set(v, a);
      for (const item of v) a.push(clone(item, seen));
      return a;
    }
    // 原生宿主对象（ImageBitmap/ImageData/Blob/OffscreenCanvas/FontFace 等）不可递归克隆：保留引用
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return v;
    const out: Record<string, unknown> = {};
    seen.set(v, out);
    for (const k of Object.keys(v)) out[k] = clone((v as Record<string, unknown>)[k], seen);
    return out;
  };
  Object.defineProperty(globalThis, 'structuredClone', {
    configurable: true,
    writable: true,
    value: (v: unknown) => clone(v, new WeakMap()),
  });
}
installStructuredClonePolyfill();

/** PDF 书签节点（pdf.js PDFOutlineItem 的宽松结构） */
interface PdfOutlineNode {
  title?: string;
  dest?: unknown;
  items?: PdfOutlineNode[];
}

/** 解析 PDF 内置书签（大纲）→ 目录树（层级 + 1-based 页码 + 页内纵向比例）。
 *  书签是 PDF 的可选特性：无书签/解析失败返回 []（不显示目录按钮）。
 *  dest 可能是命名目标（string，需 getDestination 解析）或已解析的目标数组；除页码外还带页内坐标
 *  （同一页可能有多个书签，如 4)配送保障措施 / 9.2售后服务方案 / 1)全国服务网点设置 共处一页，
 *  只按页码区分会导致点 A 高亮 B、也跳不到具体位置）。 */
async function buildPdfOutline(doc: import('pdfjs-dist').PDFDocumentProxy): Promise<TocItem[]> {
  let raw: PdfOutlineNode[] | null = null;
  try {
    raw = (await doc.getOutline()) as unknown as PdfOutlineNode[] | null;
  } catch {
    return [];
  }
  if (!raw || raw.length === 0) return [];
  interface ResolvedDest {
    page: number;
    yRatio?: number;
  }
  const resolveDest = async (dest: unknown): Promise<ResolvedDest | null> => {
    try {
      let d: unknown = dest;
      if (typeof d === 'string') d = await doc.getDestination(d);
      if (!Array.isArray(d) || d.length === 0) return null;
      const first: unknown = d[0];
      let page: number;
      if (typeof first === 'number') page = first + 1;
      else if (first && typeof first === 'object' && 'num' in first && 'gen' in first) {
        page = (await doc.getPageIndex(first as unknown as { num: number; gen: number })) + 1;
      } else {
        return null;
      }
      if (page < 1 || page > doc.numPages) return null;
      // 目标页内位置：dest 形如 [ref, {name:'XYZ'}, left, top, zoom] / [ref, {name:'FitH'}, top] /
      // [ref, {name:'FitR'}, left, bottom, right, top]；PDF 坐标 y 向上，换算成距页顶比例 0..1
      const modeRaw = d[1];
      const mode =
        modeRaw && typeof modeRaw === 'object' && 'name' in modeRaw
          ? String((modeRaw as { name?: unknown }).name ?? '')
          : '';
      let top: number | undefined;
      if (mode === 'XYZ') top = typeof d[3] === 'number' ? d[3] : undefined;
      else if (mode === 'FitH' || mode === 'FitBH') top = typeof d[2] === 'number' ? d[2] : undefined;
      else if (mode === 'FitR') top = typeof d[5] === 'number' ? d[5] : undefined;
      if (top == null) return { page };
      try {
        const pg = await doc.getPage(page);
        const view = (pg.view ?? []) as number[];
        const y0 = view[1] ?? 0;
        const y1 = view[3] ?? 0;
        const h = Math.max(1, y1 - y0);
        const ratio = (y1 - top) / h;
        if (!Number.isFinite(ratio)) return { page };
        return { page, yRatio: Math.max(0, Math.min(1, ratio)) };
      } catch {
        return { page };
      }
    } catch {
      return null;
    }
  };
  const out: TocItem[] = [];
  let seq = 0;
  const walk = async (nodes: PdfOutlineNode[], depth: number): Promise<void> => {
    for (const node of nodes) {
      const title = String(node.title ?? '').trim();
      const target = node.dest != null ? await resolveDest(node.dest) : null;
      // 无目标页的书签（外链/解析不出页码）不生成条目，但仍递归其子项
      if (title && target) {
        out.push({ level: Math.min(6, depth), text: title, id: `pdf-outline-${seq++}`, page: target.page, yRatio: target.yRatio });
      }
      if (Array.isArray(node.items) && node.items.length > 0) await walk(node.items, depth + 1);
    }
  };
  await walk(raw, 1);
  return out;
}

// ---------------------------------------------------------------- PDF

export function PdfView(props: {
  buf: ArrayBuffer;
  onPage?: (info: { cur: number; total: number } | null) => void;
  /** 注册页码跳转函数（预览器底部悬浮页码点击输入跳转用；yRatio 为页内纵向比例，可选）；卸载时传 null */
  onJumpReady?: (jump: ((page: number, yRatio?: number) => void) | null) => void;
  /** PDF 内置书签目录（解析完成后上报；无书签上报空数组） */
  onOutline?: (items: TocItem[]) => void;
  /** 当前阅读页对应的书签条目 id（无匹配为 null） */
  onOutlineActive?: (id: string | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const pagesRef = useRef<HTMLDivElement | null>(null);
  const pdfRef = useRef<import('pdfjs-dist').PDFDocumentProxy | null>(null);
  const onPageRef = useRef(props.onPage);
  onPageRef.current = props.onPage;
  const onOutlineRef = useRef(props.onOutline);
  onOutlineRef.current = props.onOutline;
  const onOutlineActiveRef = useRef(props.onOutlineActive);
  onOutlineActiveRef.current = props.onOutlineActive;
  const [docVersion, setDocVersion] = useState(0);
  const [pages, setPages] = useState(0);
  const [width, setWidth] = useState(0);
  const [current, setCurrent] = useState(1);
  const [err, setErr] = useState('');
  /** 解析出的 PDF 内置书签目录（无书签 = 空数组） */
  const [outline, setOutline] = useState<TocItem[]>([]);
  const outlineRef = useRef<TocItem[]>([]);
  outlineRef.current = outline;
  /** 当前页与视口顶部在该页内的纵向比例（active 高亮按「页 + 页内位置」判定，同页多书签能区分） */
  const currentRef = useRef(1);
  const pageRatioRef = useRef(0);
  const lastActiveRef = useRef<string | null>(null);
  /** 页码输入态（点击页码进入；null = 非编辑态）；回车跳转、Esc/失焦取消 */
  const [pageInput, setPageInput] = useState<string | null>(null);
  const { zoom, zoomTip, zoomAnchorRef } = useCtrlWheelZoom(wrapRef);

  // 载入文档
  useEffect(() => {
    let cancelled = false;
    let task: import('pdfjs-dist').PDFDocumentLoadingTask | null = null;
    setOutline([]);
    onOutlineRef.current?.([]);
    void (async () => {
      try {
        // legacy 构建：现代构建用了 Iterator helpers 等新全局对象，旧 Chromium（如 Deepin 自带浏览器 93）
        // 会报 "Iterator is not defined"；legacy 版自带 polyfill，兼容旧内核
        const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as typeof import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs';
        task = pdfjs.getDocument({ data: new Uint8Array(props.buf) });
        const doc = await task.promise;
        if (cancelled) {
          void task.destroy();
          return;
        }
        pdfRef.current = doc;
        setPages(doc.numPages);
        setDocVersion((v) => v + 1);
      } catch (e) {
        if (!cancelled) setErr((e as Error).message ?? String(e));
      }
    })();
    return () => {
      cancelled = true;
      pdfRef.current = null;
      void task?.destroy();
    };
  }, [props.buf]);

  /** 计算并上报高亮目录项：按「页 + 视口顶部在该页内比例」判定（同页多个书签才能区分）；
   *  取当前位置之前（页 < cur，或页 == cur 且 yRatio <= 视口比例）中页最大、页内最靠后的条目 */
  const reportActive = useCallback((cur: number, ratio: number) => {
    let active: string | null = null;
    let bestPage = -1;
    let bestY = -1;
    for (const it of outlineRef.current) {
      const p = it.page ?? 0;
      if (p <= 0) continue;
      const y = it.yRatio ?? 0;
      if (!(p < cur || (p === cur && y <= ratio + 0.03))) continue;
      if (p > bestPage || (p === bestPage && y >= bestY)) {
        bestPage = p;
        bestY = y;
        active = it.id;
      }
    }
    if (lastActiveRef.current !== active) {
      lastActiveRef.current = active;
      onOutlineActiveRef.current?.(active);
    }
  }, []);

  // 解析 PDF 内置书签（大纲）并上报给预览器渲染目录；无书签则上报空数组
  useEffect(() => {
    const doc = pdfRef.current;
    if (!doc || docVersion === 0) return;
    let cancelled = false;
    void (async () => {
      const items = await buildPdfOutline(doc);
      if (cancelled) return;
      outlineRef.current = items;
      setOutline(items);
      onOutlineRef.current?.(items);
      reportActive(currentRef.current, pageRatioRef.current);
    })();
    return () => {
      cancelled = true;
    };
  }, [docVersion, reportActive]);

  // 容器宽度（适应宽度基准）
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 按需渲染：先铺 N 个占位页（按首页尺寸比），只在页面进入滚动容器可视区（上下预加载 600px）时
  // 串行渲染成 canvas；离开预加载区销毁 canvas 退回占位（内存里始终只有个位数页）。
  useEffect(() => {
    const doc = pdfRef.current;
    const host = pagesRef.current;
    if (!doc || !host || width <= 0 || docVersion === 0) return;
    let cancelled = false;
    let activeTask: { cancel: () => void } | null = null;
    let observer: IntersectionObserver | null = null;
    void (async () => {
      try {
        const first = await doc.getPage(1);
        if (cancelled) return;
        const baseVp = first.getViewport({ scale: 1 });
        const fitScale = Math.max(120, width - pageGutter(width) * 2) / baseVp.width;
        const scale = fitScale * zoom;
        const cssW = baseVp.width * scale;
        const cssH = baseVp.height * scale;
        // 单页画布像素上限（约 600 万像素）：大屏/高 DPR 下避免超大画布吃内存、拖慢渲染
        const MAX_CANVAS_PIXELS = 6_000_000;
        const dprCap = Math.max(0.5, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssW * cssH)));
        const dpr = Math.min(window.devicePixelRatio || 1, 2, dprCap);
        const defaultW = Math.floor(cssW);
        const defaultH = Math.floor(cssH);

        // 新占位先在离屏 fragment 里建好再一次性替换（不要先清空 host：经典滚动条环境下
        // 清空会让滚动条消失→容器变宽→ResizeObserver 再次触发 effect，形成宽度抖动死循环）
        const pageEls = new Map<number, HTMLDivElement>();
        const frag = document.createDocumentFragment();
        for (let i = 1; i <= doc.numPages; i++) {
          const pageEl = document.createElement('div');
          pageEl.className = 'pdf-page';
          pageEl.dataset.page = String(i);
          pageEl.style.width = `${defaultW}px`;
          pageEl.style.height = `${defaultH}px`;
          frag.appendChild(pageEl);
          pageEls.set(i, pageEl);
        }
        host.replaceChildren(frag);
        // 缩放后占位页尺寸变了：按缩放前记录的鼠标锚点恢复滚动位置，避免视口内容跳动
        const anchor = zoomAnchorRef.current;
        zoomAnchorRef.current = null;
        if (anchor) restoreZoomAnchor(wrapRef.current, anchor);

        const rendered = new Set<number>();
        const visible = new Set<number>();
        const queued = new Set<number>();
        const retried = new Set<number>();
        const queue: number[] = [];
        let pumping = false;

        const renderPage = async (i: number): Promise<void> => {
          if (cancelled) return;
          const pageEl = pageEls.get(i);
          if (!pageEl || rendered.has(i)) return;
          pageEl.classList.add('loading');
          try {
            const page = i === 1 ? first : await doc.getPage(i);
            if (cancelled) return;
            const vp = page.getViewport({ scale: scale * dpr });
            const cssW = Math.floor(vp.width / dpr);
            const cssH = Math.floor(vp.height / dpr);
            // 页面尺寸可能与首页不同（混排扫描页等）：按本页实际尺寸修正占位
            if (parseFloat(pageEl.style.width) !== cssW || parseFloat(pageEl.style.height) !== cssH) {
              pageEl.style.width = `${cssW}px`;
              pageEl.style.height = `${cssH}px`;
            }
            const canvas = document.createElement('canvas');
            canvas.width = Math.floor(vp.width);
            canvas.height = Math.floor(vp.height);
            canvas.style.width = `${cssW}px`;
            canvas.style.height = `${cssH}px`;
            pageEl.replaceChildren(canvas);
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              pageEl.classList.remove('loading');
              return;
            }
            // pdfjs v4 用 canvasContext（legacy 版不支持仅传 canvas）
            const task = page.render({ canvasContext: ctx, viewport: vp });
            activeTask = task;
            // 单页渲染超时保护：pdf.js 偶发卡死/被内部取消时重试一次，不让占位页永远转圈
            let timer: number | null = null;
            try {
              await Promise.race([
                task.promise,
                new Promise<never>((_, reject) => {
                  timer = window.setTimeout(() => reject(new Error('RENDER_TIMEOUT')), 15_000);
                }),
              ]);
            } catch (e) {
              const err = e as { name?: string; message?: string };
              const transient = err.name === 'RenderingCancelledException' || err.message === 'RENDER_TIMEOUT';
              try {
                task.cancel();
              } catch {
                /* ignore */
              }
              if (transient && !cancelled && visible.has(i) && !retried.has(i)) {
                retried.add(i);
                pageEl.classList.remove('loading');
                pageEl.replaceChildren();
                window.setTimeout(() => {
                  if (!cancelled && visible.has(i)) {
                    queued.delete(i);
                    schedule(i);
                  }
                }, 120);
                return;
              }
              throw e;
            } finally {
              if (timer != null) window.clearTimeout(timer);
              activeTask = null;
            }
            if (cancelled) return;
            pageEl.classList.remove('loading');
            // 渲染期间已滚出预加载区：不保留 canvas，退回占位
            if (!visible.has(i)) {
              pageEl.replaceChildren();
              return;
            }
            rendered.add(i);
          } catch (e) {
            if (cancelled) return;
            pageEl.classList.remove('loading');
            if ((e as { name?: string }).name !== 'RenderingCancelledException' && (e as Error).message !== 'RENDER_TIMEOUT') {
              setErr((e as Error).message ?? String(e));
            }
          }
        };
        async function pump(): Promise<void> {
          if (pumping) return;
          pumping = true;
          try {
            while (!cancelled && queue.length > 0) {
              const i = queue.shift()!;
              queued.delete(i);
              if (!visible.has(i)) continue;
              await renderPage(i);
            }
          } finally {
            pumping = false;
          }
        }
        function schedule(i: number): void {
          if (rendered.has(i) || queued.has(i)) return;
          queued.add(i);
          queue.push(i);
          void pump();
        }

        observer = new IntersectionObserver(
          (entries) => {
            if (cancelled) return;
            for (const ent of entries) {
              const i = Number((ent.target as HTMLElement).dataset.page);
              if (!Number.isFinite(i)) continue;
              if (ent.isIntersecting) {
                visible.add(i);
                schedule(i);
              } else {
                visible.delete(i);
                retried.delete(i);
                if (rendered.delete(i)) pageEls.get(i)?.replaceChildren();
              }
            }
          },
          { root: scrollHostOf(wrapRef.current), rootMargin: '600px 0px', threshold: 0.01 },
        );
        for (const el of pageEls.values()) observer.observe(el);
      } catch (e) {
        if (cancelled) return;
        if ((e as { name?: string }).name !== 'RenderingCancelledException') {
          setErr((e as Error).message ?? String(e));
        }
      }
    })();
    return () => {
      cancelled = true;
      observer?.disconnect();
      try {
        activeTask?.cancel();
      } catch {
        /* ignore */
      }
      // 清掉旧代残留的 loading 状态（新 effect 会重建占位页）
      host.querySelectorAll<HTMLElement>('.pdf-page.loading').forEach((el) => el.classList.remove('loading'));
    };
  }, [docVersion, width, zoom, zoomAnchorRef]);

  // 滚动时更新当前页码 + 视口页内比例，并刷新目录高亮
  useEffect(() => {
    const scroller = scrollHostOf(wrapRef.current);
    if (!scroller) return;
    const onScroll = () => {
      const host = pagesRef.current;
      if (!host) return;
      const top = scroller.getBoundingClientRect().top;
      let cur = 1;
      let curEl: HTMLElement | null = null;
      host.querySelectorAll<HTMLElement>('.pdf-page').forEach((el, idx) => {
        if (el.getBoundingClientRect().top - top <= 100) {
          cur = idx + 1;
          curEl = el;
        }
      });
      currentRef.current = cur;
      setCurrent(cur);
      const elNow = curEl as HTMLElement | null;
      if (elNow) {
        const r = elNow.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(1, (top - r.top) / Math.max(1, r.height)));
        pageRatioRef.current = ratio;
        reportActive(cur, ratio);
      }
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, [reportActive]);

  // 上报当前页/总页数（预览区底部悬浮页码指示用）
  useEffect(() => {
    onPageRef.current?.(pages > 0 ? { cur: current, total: pages } : null);
  }, [pages, current]);

  const gotoPage = (n: number, yRatio?: number): void => {
    const target = Math.min(Math.max(1, n), Math.max(1, pages));
    const scroller = scrollHostOf(wrapRef.current);
    const el = pagesRef.current?.querySelector<HTMLElement>(`.pdf-page[data-page="${target}"]`);
    if (!scroller || !el) return;
    const r = el.getBoundingClientRect();
    // yRatio：目录书签目标在页内的纵向比例（0=页顶），滚动到具体位置而不只是页顶
    const frac = yRatio != null ? Math.max(0, Math.min(1, yRatio)) : 0;
    const top = scroller.scrollTop + r.top - scroller.getBoundingClientRect().top - 8 + frac * r.height;
    scroller.scrollTo({ top, behavior: 'smooth' });
    currentRef.current = target;
    setCurrent(target);
    pageRatioRef.current = frac;
    reportActive(target, frac);
  };
  /** 对外暴露跳页能力（底部悬浮页码可点击输入 / 目录书签带页内位置）：每次渲染更新到最新 gotoPage 实现 */
  const gotoRef = useRef<(n: number, yRatio?: number) => void>(() => {});
  gotoRef.current = gotoPage;
  useEffect(() => {
    const cb = props.onJumpReady;
    if (!cb) return;
    cb((n: number, yRatio?: number) => gotoRef.current(n, yRatio));
    return () => cb(null);
  }, [props.onJumpReady]);

  /** 提交页码输入：有效数字才跳转（越界由 gotoPage 夹到 1..pages） */
  const commitPageInput = (): void => {
    if (pageInput == null) return;
    const n = Number(pageInput);
    setPageInput(null);
    if (Number.isFinite(n) && n >= 1) gotoPage(n);
  };

  return (
    <div className="pdf-view" ref={wrapRef}>
      {zoomTip && (
        <div
          className="zoom-tip"
          style={{
            left: Math.max(8, Math.min(zoomTip.x - 40, window.innerWidth - 140)),
            top: Math.max(8, zoomTip.y - 52),
          }}
        >
          {t('shell.zoomTipContent', { pct: zoomTip.pct })}
        </div>
      )}
      <div className="office-toolbar">
        <button className="mini" disabled={current <= 1} onClick={() => gotoPage(current - 1)}>
          {t('fs.office.prevPage')}
        </button>
        {pageInput !== null ? (
          <span className="small dim" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <input
              className="pdf-page-input"
              autoFocus
              inputMode="numeric"
              aria-label={t('fs.office.pageJumpTip')}
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value.replace(/[^\d]/g, ''))}
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitPageInput();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setPageInput(null);
                }
              }}
              onBlur={() => setPageInput(null)}
            />
            <span>/ {pages}</span>
          </span>
        ) : (
          <button
            type="button"
            className="small dim pdf-page-info"
            title={t('fs.office.pageJumpTip')}
            disabled={pages === 0}
            onClick={() => setPageInput(String(current))}
          >
            {t('fs.office.pageInfo', { n: current, total: pages })}
          </button>
        )}
        <button className="mini" disabled={current >= pages} onClick={() => gotoPage(current + 1)}>
          {t('fs.office.nextPage')}
        </button>
      </div>
      {err ? (
        <div className="error small">{t('fs.office.parseError', { msg: err })}</div>
      ) : (
        <>
          {pages === 0 && (
            <div className="office-loading">
              <div className="spinner" style={{ width: 24, height: 24 }} />
              <div className="dim small" style={{ marginTop: 8 }}>{t('fs.office.loading')}</div>
            </div>
          )}
          <div className="pdf-pages" ref={pagesRef} />
        </>
      )}
    </div>
  );
}
