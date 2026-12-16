/** PDF 预览：pdfjs-dist legacy 逐页渲染到 canvas，连续滚动 + 适应宽度 + Ctrl+滚轮缩放 + 翻页/页码。 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import { pageGutter, scrollHostOf, useCtrlWheelZoom } from './office-shared.js';

// ---------------------------------------------------------------- PDF

export function PdfView(props: { buf: ArrayBuffer; onPage?: (info: { cur: number; total: number } | null) => void }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const pagesRef = useRef<HTMLDivElement | null>(null);
  const pdfRef = useRef<import('pdfjs-dist').PDFDocumentProxy | null>(null);
  const onPageRef = useRef(props.onPage);
  onPageRef.current = props.onPage;
  const [docVersion, setDocVersion] = useState(0);
  const [pages, setPages] = useState(0);
  const [width, setWidth] = useState(0);
  const [current, setCurrent] = useState(1);
  const [rendering, setRendering] = useState<{ done: number; total: number } | null>(null);
  const [err, setErr] = useState('');
  const { zoom, zoomTip } = useCtrlWheelZoom(wrapRef);
  /** 缩放提示浮层位置：贴当前页面的右边缘（页面右上角内侧，随页面位置而非窗口右缘） */
  const [tipPos, setTipPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (zoomTip == null) {
      setTipPos(null);
      return;
    }
    const raf = requestAnimationFrame(() => {
      const wrap = wrapRef.current;
      const sc = scrollHostOf(wrap);
      const page = pagesRef.current?.querySelector<HTMLElement>('.pdf-page');
      const rightEdge = page?.getBoundingClientRect().right ?? wrap?.getBoundingClientRect().right ?? window.innerWidth;
      const viewTop = sc?.getBoundingClientRect().top ?? 0;
      setTipPos({
        left: Math.min(window.innerWidth - 8, Math.max(40, rightEdge - 16)),
        top: Math.max(8, viewTop + 16),
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [zoomTip]);

  // 载入文档
  useEffect(() => {
    let cancelled = false;
    let task: import('pdfjs-dist').PDFDocumentLoadingTask | null = null;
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

  // 渲染所有页到 canvas（文档/缩放/容器宽度变化时重渲染）
  useEffect(() => {
    const doc = pdfRef.current;
    const host = pagesRef.current;
    if (!doc || !host || width <= 0 || docVersion === 0) return;
    let cancelled = false;
    let activeTask: { cancel: () => void } | null = null;
    void (async () => {
      try {
        setRendering({ done: 0, total: doc.numPages });
        const first = await doc.getPage(1);
        const baseWidth = first.getViewport({ scale: 1 }).width;
        const fitScale = Math.max(120, width - pageGutter(width) * 2) / baseWidth;
        const scale = fitScale * zoom;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        host.innerHTML = '';
        for (let i = 1; i <= doc.numPages; i++) {
          if (cancelled) return;
          const page = i === 1 ? first : await doc.getPage(i);
          const vp = page.getViewport({ scale: scale * dpr });
          const pageEl = document.createElement('div');
          pageEl.className = 'pdf-page';
          pageEl.dataset.page = String(i);
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(vp.width);
          canvas.height = Math.floor(vp.height);
          canvas.style.width = `${Math.floor(vp.width / dpr)}px`;
          canvas.style.height = `${Math.floor(vp.height / dpr)}px`;
          pageEl.appendChild(canvas);
          host.appendChild(pageEl);
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;
          // pdfjs v4 用 canvasContext（legacy 版不支持仅传 canvas）
          const task = page.render({ canvasContext: ctx, viewport: vp });
          activeTask = task;
          await task.promise;
          activeTask = null;
          setRendering({ done: i, total: doc.numPages });
        }
        if (!cancelled) setRendering(null);
      } catch (e) {
        if (cancelled) return;
        if ((e as { name?: string }).name !== 'RenderingCancelledException') {
          setErr((e as Error).message ?? String(e));
        }
        setRendering(null);
      }
    })();
    return () => {
      cancelled = true;
      try {
        activeTask?.cancel();
      } catch {
        /* ignore */
      }
    };
  }, [docVersion, width, zoom]);

  // 滚动时更新当前页码
  useEffect(() => {
    const scroller = scrollHostOf(wrapRef.current);
    if (!scroller) return;
    const onScroll = () => {
      const host = pagesRef.current;
      if (!host) return;
      const top = scroller.getBoundingClientRect().top;
      let cur = 1;
      host.querySelectorAll<HTMLElement>('.pdf-page').forEach((el, idx) => {
        if (el.getBoundingClientRect().top - top <= 100) cur = idx + 1;
      });
      setCurrent(cur);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, []);

  // 上报当前页/总页数（预览区底部悬浮页码指示用）
  useEffect(() => {
    onPageRef.current?.(pages > 0 ? { cur: current, total: pages } : null);
  }, [pages, current]);

  const gotoPage = (n: number): void => {
    const target = Math.min(Math.max(1, n), Math.max(1, pages));
    const scroller = scrollHostOf(wrapRef.current);
    const el = pagesRef.current?.querySelector<HTMLElement>(`.pdf-page[data-page="${target}"]`);
    if (!scroller || !el) return;
    const top = scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top - 8;
    scroller.scrollTo({ top, behavior: 'smooth' });
    setCurrent(target);
  };

  return (
    <div className="pdf-view" ref={wrapRef}>
      {zoomTip != null && tipPos && (
        <div className="office-zoom-tip" style={{ left: tipPos.left, top: tipPos.top, transform: 'translateX(-100%)' }}>
          {zoomTip}%
        </div>
      )}
      <div className="office-toolbar">
        <button className="mini" disabled={current <= 1} onClick={() => gotoPage(current - 1)}>
          {t('fs.office.prevPage')}
        </button>
        <span className="small dim">{t('fs.office.pageInfo', { n: current, total: pages })}</span>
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
          {rendering && rendering.done < rendering.total && (
            <div className="dim small" style={{ marginBottom: 6 }}>
              {t('fs.office.rendering', { done: rendering.done, total: rendering.total })}
            </div>
          )}
          <div className="pdf-pages" ref={pagesRef} />
        </>
      )}
    </div>
  );
}
