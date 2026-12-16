/** 办公文档预览（PDF / Word .docx / Excel .xlsx）：纯前端解析渲染，只读。
 *
 *  - PDF：pdfjs-dist 逐页渲染到 canvas，连续滚动 + 适应宽度/缩放/翻页
 *  - DOCX：docx-preview 按 Word 页面渲染（分页白纸、字体/表格/图片/页眉页脚）
 *  - XLSX：SheetJS 解析 + 自绘只读表格（工作表标签、合并单元格、列宽、数字右对齐）
 *
 *  文件通过 /api/download?path= 取原始字节（同源 fetch，远程共享只读也能下载）；
 *  三个解析库都动态 import——只有打开办公文件时才加载解析代码。 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../../shared/i18n/index.js';
import type { OfficeFileKind } from '../../shared/utils.js';
import { copyRichText } from '../../shared/clipboard.js';
import { ContextMenu, type CtxMenuItem } from '../../ui/context-menu.js';
import type { TocItem } from '../../ui/md-toc.js';
import { extractDocxOutline, type DocxHeading } from './docx-outline.js';
import { extractXlsxStyles, type CellStyle, type SheetStyling } from './xlsx-styles.js';

/** 预览上限：超过就提示下载后用外部程序打开（防止大文件把浏览器标签页拖死） */
const MAX_BYTES = 80 * 1024 * 1024;
/** Excel 渲染上限：只画前 N 行/列（文件本身仍可下载） */
const XLSX_MAX_ROWS = 2000;
const XLSX_MAX_COLS = 200;
/** 表格固定结构尺寸（与 style.css 的 .xlsx-table 保持一致） */
const XLSX_ROW_NUM_WIDTH = 44;
const XLSX_COL_HEAD_HEIGHT = 22;
const XLSX_DEFAULT_ROW_HEIGHT = 21;

function fmtSize(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

/** 页面左右留白（随容器宽度伸缩 24–80px）：页面不顶到预览区边缘，阅读更舒服 */
function pageGutter(width: number): number {
  return Math.min(80, Math.max(24, Math.round(width * 0.05)));
}

export function OfficeView(props: {
  rel: string;
  name: string;
  kind: OfficeFileKind;
  /** Word 文档渲染完成后的标题目录（锚点 id 已挂到段落上，供预览器左侧目录栏用） */
  onDocxOutline?: (items: TocItem[]) => void;
  /** 当前页/总页数（预览区底部悬浮页码指示用）；null = 不显示（如 Excel 无分页） */
  onPage?: (info: { cur: number; total: number } | null) => void;
}) {
  const [buf, setBuf] = useState<ArrayBuffer | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const downloadUrl = `/api/download?path=${encodeURIComponent(props.rel)}`;

  useEffect(() => {
    let cancelled = false;
    const ac = new AbortController();
    setBuf(null);
    setErr('');
    setLoading(true);
    void fetch(downloadUrl, { signal: ac.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`${t('fs.pv.readFailed')} (HTTP ${res.status})`);
        const len = Number(res.headers.get('content-length') ?? '0');
        if (len > MAX_BYTES) throw new Error(t('fs.office.tooLarge', { size: fmtSize(len) }));
        const ab = await res.arrayBuffer();
        if (cancelled) return;
        if (ab.byteLength > MAX_BYTES) throw new Error(t('fs.office.tooLarge', { size: fmtSize(ab.byteLength) }));
        setBuf(ab);
      })
      .catch((e: Error) => {
        if (cancelled || e.name === 'AbortError') return;
        setErr(e.message ?? String(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [downloadUrl]);

  if (loading) {
    return (
      <div className="office-loading">
        <div className="spinner" style={{ width: 24, height: 24 }} />
        <div className="dim small" style={{ marginTop: 8 }}>{t('fs.office.loading')}</div>
      </div>
    );
  }
  if (err || !buf) {
    return (
      <div className="office-error">
        <div className="error small" style={{ wordBreak: 'break-all' }}>
          {err || t('fs.office.parseError', { msg: '' })}
        </div>
        <a className="mini office-download" href={downloadUrl}>
          {t('fs.office.download')}
        </a>
      </div>
    );
  }
  if (props.kind === 'pdf') return <PdfView buf={buf} onPage={props.onPage} />;
  if (props.kind === 'docx') return <DocxView buf={buf} onOutline={props.onDocxOutline} onPage={props.onPage} />;
  return <XlsxView buf={buf} />;
}

/** .diff 滚动容器（预览面板的正文滚动层）：PDF 翻页/当前页计算都用它 */
function scrollHostOf(el: HTMLElement | null): HTMLElement | null {
  return (el?.closest('.diff') as HTMLElement | null) ?? el;
}

/** Ctrl + 滚轮（含触摸板捏合）缩放办公文档预览；缩放时给出 2 秒的百分比浮层提示。
 *  拦截冒泡，避免触发应用全局的 Ctrl+滚轮「内容字号缩放」；普通滚轮不拦截（照常滚动页面）。 */
function useCtrlWheelZoom(ref: React.RefObject<HTMLElement | null>): {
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

// ---------------------------------------------------------------- PDF

function PdfView(props: { buf: ArrayBuffer; onPage?: (info: { cur: number; total: number } | null) => void }) {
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

// ---------------------------------------------------------------- DOCX

/** docx-preview 的段落样式类名后缀：样式 id 小写、空格/点变 -、&→and */
function docxStyleClass(styleId: string): string {
  return styleId.replace(/[ .]+/g, '-').replace(/[&]+/g, 'and').toLowerCase();
}

/** 把解析出的标题映射到渲染后的 DOM 段落：按 docx_<styleId> 类名 + 文本匹配，
 *  给段落设置锚点 id（docx-h-<i>）并返回目录条目（供左侧目录栏用）。 */
function attachOutlineIds(host: HTMLElement, headings: DocxHeading[]): TocItem[] {
  if (headings.length === 0) return [];
  const ps = Array.from(
    host.querySelectorAll<HTMLElement>(
      'section.docx p, section.docx h1, section.docx h2, section.docx h3, section.docx h4, section.docx h5, section.docx h6',
    ),
  );
  const used = new Array<boolean>(headings.length).fill(false);
  const items: TocItem[] = [];
  for (const p of ps) {
    const cls = Array.from(p.classList).find((c) => c.startsWith('docx_'));
    const sid = cls ? cls.slice('docx_'.length) : '';
    const text = (p.textContent ?? '').trim();
    if (!text) continue;
    let idx = -1;
    // 1) 类名 + 文本精确匹配；2) 仅按文本顺序兜底（类名对不上时）
    for (let i = 0; i < headings.length; i++) {
      if (used[i]) continue;
      if (docxStyleClass(headings[i]!.styleId) === sid && headings[i]!.text === text) {
        idx = i;
        break;
      }
    }
    if (idx < 0) {
      for (let i = 0; i < headings.length; i++) {
        if (used[i]) continue;
        if (headings[i]!.text === text) {
          idx = i;
          break;
        }
      }
    }
    if (idx < 0) continue;
    used[idx] = true;
    const id = `docx-h-${idx}`;
    p.id = id;
    items.push({ level: headings[idx]!.level, text: headings[idx]!.text, id });
  }
  return items;
}

function DocxView(props: {
  buf: ArrayBuffer;
  onOutline?: (items: TocItem[]) => void;
  onPage?: (info: { cur: number; total: number } | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onOutlineRef = useRef(props.onOutline);
  onOutlineRef.current = props.onOutline;
  const onPageRef = useRef(props.onPage);
  onPageRef.current = props.onPage;
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(true);
  const [pageWidth, setPageWidth] = useState(0);
  const [width, setWidth] = useState(0);
  const { zoom, zoomTip } = useCtrlWheelZoom(wrapRef);
  /** 缩放提示浮层位置：贴页面（白纸）右边缘内侧，随页面位置而非窗口右缘 */
  const [tipPos, setTipPos] = useState<{ left: number; top: number } | null>(null);
  useEffect(() => {
    if (zoomTip == null) {
      setTipPos(null);
      return;
    }
    const raf = requestAnimationFrame(() => {
      const wrap = wrapRef.current;
      const sc = scrollHostOf(wrap);
      const sec = hostRef.current?.querySelector<HTMLElement>('section.docx');
      const rightEdge = sec?.getBoundingClientRect().right ?? wrap?.getBoundingClientRect().right ?? window.innerWidth;
      const viewTop = sc?.getBoundingClientRect().top ?? 0;
      setTipPos({
        left: Math.min(window.innerWidth - 8, Math.max(40, rightEdge - 16)),
        top: Math.max(8, viewTop + 16),
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [zoomTip]);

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

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    let cancelled = false;
    setBusy(true);
    setErr('');
    setPageWidth(0);
    void (async () => {
      try {
        const { renderAsync } = await import('docx-preview');
        if (cancelled) return;
        const outlinePromise = extractDocxOutline(props.buf).catch(() => [] as DocxHeading[]);
        await renderAsync(props.buf, el, undefined, {
          className: 'docx',
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          ignoreLastRenderedPageBreak: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          useBase64URL: true,
        });
        if (cancelled) return;
        // 文档缺页边距（sectPr 没有 pgMar，很多工具生成的 docx 都这样）时 docx-preview 不给
        // section 设 padding，内容会顶到纸边；套用中文 Word 默认页边距（上下 2.54cm=72pt、
        // 左右 3.17cm≈90pt），和 Word 里看到的一页纸一致。文档自带 pgMar 时保留原值。
        for (const sec of Array.from(el.querySelectorAll<HTMLElement>('section.docx'))) {
          if (!sec.style.paddingLeft) {
            sec.style.paddingTop = '72pt';
            sec.style.paddingBottom = '72pt';
            sec.style.paddingLeft = '90pt';
            sec.style.paddingRight = '90pt';
          }
        }
        const outline = await outlinePromise;
        if (cancelled) return;
        const sec = el.querySelector<HTMLElement>('section.docx');
        setPageWidth(sec?.offsetWidth || 0);
        // 标题目录：解析结果映射到渲染后的段落（挂锚点 id），上报给预览器左侧目录栏
        onOutlineRef.current?.(attachOutlineIds(el, outline));
      } catch (e) {
        if (!cancelled) setErr((e as Error).message ?? String(e));
      } finally {
        if (!cancelled) setBusy(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.buf]);

  // 页面按容器宽度自适应（和 PDF 的「适应宽度」一致：不留大块左侧空白）+ 用户缩放
  useEffect(() => {
    const el = hostRef.current;
    if (!el || pageWidth <= 0 || width <= 0) return;
    const fit = Math.max(0.2, (width - pageGutter(width) * 2) / pageWidth);
    const scale = Math.max(0.2, Math.min(5, fit * zoom));
    el.querySelectorAll<HTMLElement>('section.docx').forEach((sec) => {
      sec.style.zoom = String(scale);
    });
  }, [pageWidth, width, zoom, busy]);

  // 当前页/总页数：docx-preview 不会像 Word 那样重排分页——无分页标记的长文档只生成一个连续
  // section（长卷）。按纸张宽度的 A4 比例做「虚拟分页」：内容总高 / 纸高 = 页数，
  // 滚动时按滚动位置算当前页（滚到底归最后一页）。
  useEffect(() => {
    if (busy || err) return;
    const el = hostRef.current;
    if (!el) return;
    const sc = el.closest('.diff') as HTMLElement | null;
    const compute = (): void => {
      const secs = Array.from(el.querySelectorAll<HTMLElement>('section.docx'));
      if (secs.length === 0) {
        onPageRef.current?.(null);
        return;
      }
      if (sc && sc.clientHeight === 0) return; // 视图隐藏时不判
      // 纸张宽（当前视觉宽）→ A4 页面高（297/210）；zoom 同时缩放宽与高，比例不变
      const pageH = secs[0]!.getBoundingClientRect().width * (297 / 210);
      if (pageH <= 0) return;
      const first = secs[0]!.getBoundingClientRect();
      const last = secs[secs.length - 1]!.getBoundingClientRect();
      const contentH = Math.max(pageH, last.bottom - first.top);
      const total = Math.max(1, Math.ceil(contentH / pageH));
      const st = sc ? sc.scrollTop : 0;
      let cur = Math.min(total, Math.max(1, Math.floor(st / pageH) + 1));
      if (sc && sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 8) cur = total;
      onPageRef.current?.({ cur, total });
    };
    let raf = 0;
    const onScroll = (): void => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        compute();
      });
    };
    compute();
    if (!sc) return;
    sc.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      if (raf) cancelAnimationFrame(raf);
      sc.removeEventListener('scroll', onScroll);
    };
  }, [busy, err, pageWidth, width, zoom]);

  return (
    <div className="office-docx" ref={wrapRef}>
      {zoomTip != null && tipPos && (
        <div className="office-zoom-tip" style={{ left: tipPos.left, top: tipPos.top, transform: 'translateX(-100%)' }}>
          {zoomTip}%
        </div>
      )}
      {busy && (
        <div className="office-loading">
          <div className="spinner" style={{ width: 24, height: 24 }} />
          <div className="dim small" style={{ marginTop: 8 }}>{t('fs.office.loading')}</div>
        </div>
      )}
      {err ? (
        <div className="error small" style={{ margin: 12, wordBreak: 'break-all' }}>
          {t('fs.office.parseError', { msg: err })}
        </div>
      ) : null}
      {/* 交给 docx-preview 写 DOM 的容器：React 不往里放 children */}
      <div ref={hostRef} />
    </div>
  );
}

// ---------------------------------------------------------------- XLSX

type Align = 'l' | 'r' | 'c';

/** 0-based 列号 → Excel 列标（0→A，26→AA） */
function colLetter(index: number): string {
  let s = '';
  let n = index;
  while (n >= 0) {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

interface SheetData {
  name: string;
  rows: string[][];
  aligns: Align[][];
  merges: Map<string, { rs: number; cs: number }>;
  covered: Set<string>;
  colW: number[];
  rowH: number[];
  rawRows: number;
  rawCols: number;
  truncated: boolean;
  /** 数据区起始绝对坐标（列标/行号显示真实 Excel 坐标） */
  startRow: number;
  startCol: number;
  /** 单元格样式：key `${绝对行},${绝对列}` */
  styles: Map<string, CellStyle>;
  freezeRows: number;
  freezeCols: number;
}

function buildSheet(
  XLSX: typeof import('xlsx'),
  ws: import('xlsx').WorkSheet,
  name: string,
  styling?: SheetStyling,
): SheetData {
  const range = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null;
  if (!range) {
    return {
      name,
      rows: [],
      aligns: [],
      merges: new Map(),
      covered: new Set(),
      colW: [],
      rowH: [],
      rawRows: 0,
      rawCols: 0,
      truncated: false,
      startRow: 0,
      startCol: 0,
      styles: new Map(),
      freezeRows: 0,
      freezeCols: 0,
    };
  }
  const rawRows = range.e.r - range.s.r + 1;
  const rawCols = range.e.c - range.s.c + 1;
  const maxR = Math.min(range.e.r, range.s.r + XLSX_MAX_ROWS - 1);
  const maxC = Math.min(range.e.c, range.s.c + XLSX_MAX_COLS - 1);
  const rows: string[][] = [];
  const aligns: Align[][] = [];
  for (let r = range.s.r; r <= maxR; r++) {
    const row: string[] = [];
    const al: Align[] = [];
    for (let c = range.s.c; c <= maxC; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })] as { w?: string; v?: unknown; t?: string } | undefined;
      row.push(cell ? (cell.w ?? (cell.v == null ? '' : String(cell.v))) : '');
      al.push(cell?.t === 'n' && typeof cell.v === 'number' ? 'r' : cell?.t === 'b' ? 'c' : 'l');
    }
    rows.push(row);
    aligns.push(al);
  }
  const merges = new Map<string, { rs: number; cs: number }>();
  const covered = new Set<string>();
  for (const m of ws['!merges'] ?? []) {
    const r0 = Math.max(m.s.r, range.s.r);
    const c0 = Math.max(m.s.c, range.s.c);
    const r1 = Math.min(m.e.r, maxR);
    const c1 = Math.min(m.e.c, maxC);
    if (r1 < r0 || c1 < c0) continue;
    const rs = r1 - r0 + 1;
    const cs = c1 - c0 + 1;
    if (rs === 1 && cs === 1) continue;
    merges.set(`${r0 - range.s.r},${c0 - range.s.c}`, { rs, cs });
    for (let r = r0; r <= r1; r++) {
      for (let c = c0; c <= c1; c++) {
        if (r === r0 && c === c0) continue;
        covered.add(`${r - range.s.r},${c - range.s.c}`);
      }
    }
  }
  const colW: number[] = [];
  for (let c = range.s.c; c <= maxC; c++) {
    const info = ws['!cols']?.[c] as { wpx?: number; wch?: number } | undefined;
    const px = info?.wpx ?? (info?.wch ? info.wch * 7 + 5 : 0);
    colW.push(Math.min(520, Math.max(48, Math.round(px || 96))));
  }
  const rowH: number[] = [];
  for (let r = range.s.r; r <= maxR; r++) {
    const info = ws['!rows']?.[r] as { hpx?: number; h?: number } | undefined;
    rowH.push(info?.hpx ? Math.min(300, Math.max(18, Math.round(info.hpx))) : 0);
  }
  return {
    name,
    rows,
    aligns,
    merges,
    covered,
    colW,
    rowH,
    rawRows,
    rawCols,
    truncated: rawRows > XLSX_MAX_ROWS || rawCols > XLSX_MAX_COLS,
    startRow: range.s.r,
    startCol: range.s.c,
    styles: styling?.cells ?? new Map(),
    freezeRows: Math.min(styling?.freezeRows ?? 0, rows.length),
    freezeCols: Math.min(styling?.freezeCols ?? 0, colW.length),
  };
}

/** 单元格矩形选区（索引相对 rows/colW：0-based 显示网格，不含 startRow/startCol 偏移） */
interface CellRange {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

function normalizeRange(a: { r: number; c: number }, b: { r: number; c: number }): CellRange {
  return { r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c), r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c) };
}

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** 选区 → TSV（Tab 分列、换行分行；合并区域被覆盖的格子留空），贴进 WPS/Excel 直接还原成表 */
function rangeToTsv(sh: SheetData, range: CellRange): string {
  const lines: string[] = [];
  for (let r = range.r1; r <= range.r2; r++) {
    const cols: string[] = [];
    for (let c = range.c1; c <= range.c2; c++) {
      cols.push(sh.covered.has(`${r},${c}`) ? '' : (sh.rows[r]?.[c] ?? ''));
    }
    lines.push(cols.join('\t'));
  }
  return lines.join('\n');
}

/** 选区 → HTML 表格（保留合并单元格/加粗/底色/字色/对齐，粘贴到富文本处还原外观） */
function rangeToHtml(sh: SheetData, range: CellRange): string {
  const out: string[] = ['<table border="1" cellspacing="0" cellpadding="2" style="border-collapse:collapse">'];
  const skip = new Set<string>();
  for (let r = range.r1; r <= range.r2; r++) {
    out.push('<tr>');
    for (let c = range.c1; c <= range.c2; c++) {
      const key = `${r},${c}`;
      if (skip.has(key)) continue;
      const mg = sh.merges.get(key);
      let rs = 1;
      let cs = 1;
      if (mg) {
        rs = Math.min(mg.rs, range.r2 - r + 1);
        cs = Math.min(mg.cs, range.c2 - c + 1);
        for (let rr = r; rr < r + rs; rr++) {
          for (let cc = c; cc < c + cs; cc++) {
            if (rr !== r || cc !== c) skip.add(`${rr},${cc}`);
          }
        }
      }
      const text = sh.covered.has(key) ? '' : (sh.rows[r]?.[c] ?? '');
      const st = sh.styles.get(`${r + sh.startRow},${c + sh.startCol}`);
      const css: string[] = [];
      if (st?.bold) css.push('font-weight:bold');
      if (st?.fill) css.push(`background-color:${st.fill}`);
      if (st?.color) css.push(`color:${st.color}`);
      if (st?.alignH) css.push(`text-align:${st.alignH}`);
      let attrs = '';
      if (rs > 1) attrs += ` rowspan="${rs}"`;
      if (cs > 1) attrs += ` colspan="${cs}"`;
      if (css.length) attrs += ` style="${css.join(';')}"`;
      out.push(`<td${attrs}>${escHtml(text)}</td>`);
    }
    out.push('</tr>');
  }
  out.push('</table>');
  return out.join('');
}

function XlsxView(props: { buf: ArrayBuffer }) {
  const [book, setBook] = useState<{ names: string[]; sheets: SheetData[] } | null>(null);
  const [err, setErr] = useState('');
  const [active, setActive] = useState(0);
  /** 单元格选区（单击选中/拖动矩形；Ctrl+C 或右键菜单复制） */
  const [sel, setSel] = useState<CellRange | null>(null);
  /** 右键菜单位置（null = 不显示） */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const selAnchorRef = useRef<{ r: number; c: number } | null>(null);
  const draggingRef = useRef(false);
  /** 被截断单元格的悬停全文浮层（鼠标可移入浮层选中复制） */
  const [cellTip, setCellTip] = useState<{ text: string; left: number; cellTop: number; cellBottom: number } | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const tipTimerRef = useRef<number | null>(null);

  const clearTipTimer = (): void => {
    if (tipTimerRef.current != null) {
      window.clearTimeout(tipTimerRef.current);
      tipTimerRef.current = null;
    }
  };
  const hideTipNow = (): void => {
    clearTipTimer();
    setCellTip(null);
  };
  /** 延时收起：留出鼠标从单元格移到浮层（可选中复制）的时间 */
  const hideTipLater = (): void => {
    clearTipTimer();
    tipTimerRef.current = window.setTimeout(() => {
      tipTimerRef.current = null;
      setCellTip(null);
    }, 150);
  };
  useEffect(() => () => {
    if (tipTimerRef.current != null) window.clearTimeout(tipTimerRef.current);
  }, []);
  // 拖动选择矩形区域：按住单元格拖动，鼠标经过哪个单元格就把选区终点更新到它
  useEffect(() => {
    const onMove = (e: MouseEvent): void => {
      if (!draggingRef.current) return;
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const td = el?.closest<HTMLElement>('.xlsx-td');
      if (!td || !selAnchorRef.current) return;
      const r = Number(td.dataset.r);
      const c = Number(td.dataset.c);
      if (!Number.isFinite(r) || !Number.isFinite(c)) return;
      setSel(normalizeRange(selAnchorRef.current, { r, c }));
    };
    const onUp = (): void => {
      draggingRef.current = false;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);
  // 浮层初始位置贴单元格下方左对齐；放不下时翻到单元格上方 / 视口内
  useLayoutEffect(() => {
    const el = tipRef.current;
    if (!cellTip || !el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = cellTip.left;
    if (left + w > vw - 8) left = Math.max(8, vw - 8 - w);
    let top = cellTip.cellBottom + 4;
    if (top + h > vh - 8) top = Math.max(8, cellTip.cellTop - h - 4);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [cellTip]);
  /** 事件委托：悬停到被截断（文字超出列宽）的单元格才显示全文浮层 */
  const onGridMouseOver = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (draggingRef.current) return;
    const td = (e.target as HTMLElement).closest<HTMLElement>('.xlsx-td');
    clearTipTimer();
    if (!td) {
      hideTipLater();
      return;
    }
    const text = td.textContent ?? '';
    if (!text || td.scrollWidth <= td.clientWidth + 1) {
      hideTipLater();
      return;
    }
    const r = td.getBoundingClientRect();
    setCellTip({ text, left: r.left, cellTop: r.top, cellBottom: r.bottom });
  };

  useEffect(() => {
    let cancelled = false;
    setBook(null);
    setErr('');
    setActive(0);
    setSel(null);
    setMenu(null);
    selAnchorRef.current = null;
    void (async () => {
      try {
        const [XLSX, styling] = await Promise.all([import('xlsx'), extractXlsxStyles(props.buf)]);
        const wb = XLSX.read(new Uint8Array(props.buf), { type: 'array', cellDates: true });
        const sheets = wb.SheetNames.map((name) => buildSheet(XLSX, wb.Sheets[name]!, name, styling.get(name)));
        if (!cancelled) setBook({ names: wb.SheetNames, sheets });
      } catch (e) {
        if (!cancelled) setErr((e as Error).message ?? String(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [props.buf]);

  if (err) {
    return (
      <div className="error small" style={{ margin: 12, wordBreak: 'break-all' }}>
        {t('fs.office.parseError', { msg: err })}
      </div>
    );
  }
  if (!book) {
    return (
      <div className="office-loading">
        <div className="spinner" style={{ width: 24, height: 24 }} />
        <div className="dim small" style={{ marginTop: 8 }}>{t('fs.office.loading')}</div>
      </div>
    );
  }
  const sh = book.sheets[active];
  if (!sh) return <div className="dim small">{t('fs.office.emptySheet')}</div>;
  const tableWidth = XLSX_ROW_NUM_WIDTH + sh.colW.reduce((a, b) => a + b, 0);
  // 冻结窗格：冻结行的 top 偏移（列标行之后逐行累加）、冻结列的 left 偏移（行号列之后逐列累加）
  const frozenRowTop = new Map<number, number>();
  {
    let y = XLSX_COL_HEAD_HEIGHT;
    for (let ri = 0; ri < sh.freezeRows && ri < sh.rows.length; ri++) {
      frozenRowTop.set(ri, y);
      y += sh.rowH[ri] || XLSX_DEFAULT_ROW_HEIGHT;
    }
  }
  const frozenColLeft = new Map<number, number>();
  {
    let x = XLSX_ROW_NUM_WIDTH;
    for (let ci = 0; ci < sh.freezeCols && ci < sh.colW.length; ci++) {
      frozenColLeft.set(ci, x);
      x += sh.colW[ci] ?? 96;
    }
  }
  const copyRange = async (range: CellRange): Promise<void> => {
    await copyRichText(rangeToTsv(sh, range), rangeToHtml(sh, range));
  };
  const selectWholeSheet = (): void => {
    selAnchorRef.current = { r: 0, c: 0 };
    setSel({ r1: 0, c1: 0, r2: sh.rows.length - 1, c2: sh.colW.length - 1 });
  };
  /** 单击选中单元格 / 按住拖动选矩形 / Shift+单击从锚点扩展 */
  const onGridMouseDown = (e: React.MouseEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const td = (e.target as HTMLElement).closest<HTMLElement>('.xlsx-td');
    if (!td) return;
    const r = Number(td.dataset.r);
    const c = Number(td.dataset.c);
    if (!Number.isFinite(r) || !Number.isFinite(c)) return;
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    hideTipNow();
    setMenu(null);
    e.currentTarget.focus({ preventScroll: true });
    if (e.shiftKey && selAnchorRef.current) {
      setSel(normalizeRange(selAnchorRef.current, { r, c }));
    } else {
      selAnchorRef.current = { r, c };
      setSel({ r1: r, c1: c, r2: r, c2: c });
    }
    draggingRef.current = true;
  };
  /** 右键菜单：点中的单元格不在选区内时把选区移到它（类似 Excel/WPS） */
  const onGridContextMenu = (e: React.MouseEvent<HTMLDivElement>): void => {
    e.preventDefault();
    hideTipNow();
    const td = (e.target as HTMLElement).closest<HTMLElement>('.xlsx-td');
    if (td) {
      const r = Number(td.dataset.r);
      const c = Number(td.dataset.c);
      if (Number.isFinite(r) && Number.isFinite(c)) {
        const inside = !!sel && r >= sel.r1 && r <= sel.r2 && c >= sel.c1 && c <= sel.c2;
        if (!inside) {
          selAnchorRef.current = { r, c };
          setSel({ r1: r, c1: c, r2: r, c2: c });
        }
      }
    }
    setMenu({ x: e.clientX, y: e.clientY });
  };
  // 表格内快捷键：Ctrl+C 复制选区、Ctrl+A 全选表格（拦截全局 Ctrl+A 选正文）、Esc 取消选区
  const onGridKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyC') {
      // 浮层里选中了文字（原生文本选区）：走浏览器默认复制，不抢
      const textSelection = window.getSelection();
      if (!sel || (textSelection && textSelection.toString().length > 0)) return;
      e.preventDefault();
      e.stopPropagation();
      void copyRange(sel);
      return;
    }
    if (mod && e.code === 'KeyA') {
      e.preventDefault();
      e.stopPropagation();
      selectWholeSheet();
      return;
    }
    if (e.key === 'Escape') {
      e.stopPropagation();
      setSel(null);
      selAnchorRef.current = null;
    }
  };
  const menuItems: CtxMenuItem[] = [];
  if (sel) {
    menuItems.push({
      label: t('fs.office.copySelection'),
      action: () => {
        void copyRange(sel);
      },
    });
  }
  menuItems.push({
    label: t('fs.office.copySheet'),
    action: () => {
      void copyRange({ r1: 0, c1: 0, r2: sh.rows.length - 1, c2: sh.colW.length - 1 });
    },
  });
  menuItems.push({
    label: t('fs.office.selectAll'),
    action: selectWholeSheet,
  });
  return (
    <>
      <div className="office-xlsx">
        <div className="xlsx-meta small">
          {sh.name} · {t('fs.office.sheetInfo', { rows: sh.rawRows, cols: sh.rawCols })}
          {sh.truncated ? ` · ${t('fs.office.truncated', { rows: XLSX_MAX_ROWS, cols: XLSX_MAX_COLS })}` : ''}
        </div>
        {sh.rows.length === 0 ? (
          <div className="dim small">{t('fs.office.emptySheet')}</div>
        ) : (
          <div
            className="xlsx-scroll"
            tabIndex={0}
            onMouseOver={onGridMouseOver}
            onMouseLeave={hideTipLater}
            onMouseDown={onGridMouseDown}
            onContextMenu={onGridContextMenu}
            onKeyDown={onGridKeyDown}
            onScroll={hideTipNow}
          >
          <table className="xlsx-table" style={{ width: tableWidth || undefined }}>
            <colgroup>
              <col style={{ width: XLSX_ROW_NUM_WIDTH }} />
              {sh.colW.map((w, i) => (
                <col key={i} style={{ width: w }} />
              ))}
            </colgroup>
            <thead>
              <tr>
                <th className="xlsx-corner" />
                {sh.colW.map((_, ci) => {
                  const frozenLeft = frozenColLeft.get(ci);
                  return (
                    <th
                      key={ci}
                      className="xlsx-colhead"
                      style={frozenLeft != null ? { left: frozenLeft, zIndex: 6 } : undefined}
                    >
                      {colLetter(sh.startCol + ci)}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {sh.rows.map((row, ri) => {
                const rowFrozenTop = frozenRowTop.get(ri);
                return (
                  <tr key={ri} style={sh.rowH[ri] ? { height: sh.rowH[ri] } : undefined}>
                    <th
                      className="xlsx-rownum"
                      style={rowFrozenTop != null ? { top: rowFrozenTop, zIndex: 5 } : undefined}
                    >
                      {ri + sh.startRow + 1}
                    </th>
                    {row.map((text, ci) => {
                      const key = `${ri},${ci}`;
                      if (sh.covered.has(key)) return null;
                      const mg = sh.merges.get(key);
                      const cellStyle = sh.styles.get(`${ri + sh.startRow},${ci + sh.startCol}`);
                      const colFrozenLeft = frozenColLeft.get(ci);
                      const style: React.CSSProperties = {};
                      if (cellStyle?.fill) style.backgroundColor = cellStyle.fill;
                      if (cellStyle?.color) style.color = cellStyle.color;
                      if (cellStyle?.bold) style.fontWeight = 600;
                      if (cellStyle?.italic) style.fontStyle = 'italic';
                      if (cellStyle?.underline) style.textDecoration = 'underline';
                      if (cellStyle?.fontSize) style.fontSize = cellStyle.fontSize;
                      if (cellStyle?.alignH) style.textAlign = cellStyle.alignH;
                      if (cellStyle?.alignV) style.verticalAlign = cellStyle.alignV;
                      if (cellStyle?.wrap) {
                        style.whiteSpace = 'normal';
                        style.wordBreak = 'break-word';
                      }
                      if (rowFrozenTop != null || colFrozenLeft != null) {
                        style.position = 'sticky';
                        if (rowFrozenTop != null) style.top = rowFrozenTop;
                        if (colFrozenLeft != null) style.left = colFrozenLeft;
                        style.zIndex = rowFrozenTop != null && colFrozenLeft != null ? 6 : 2;
                      }
                      if (sel && ri >= sel.r1 && ri <= sel.r2 && ci >= sel.c1 && ci <= sel.c2) {
                        const shadows: string[] = ['inset 0 0 0 999px rgba(31, 122, 63, .10)'];
                        if (ri === sel.r1) shadows.push('inset 0 2px 0 0 #1f7a3f');
                        if (ri === sel.r2) shadows.push('inset 0 -2px 0 0 #1f7a3f');
                        if (ci === sel.c1) shadows.push('inset 2px 0 0 0 #1f7a3f');
                        if (ci === sel.c2) shadows.push('inset -2px 0 0 0 #1f7a3f');
                        style.boxShadow = shadows.join(', ');
                      }
                      return (
                        <td
                          key={ci}
                          data-r={ri}
                          data-c={ci}
                          rowSpan={mg?.rs}
                          colSpan={mg?.cs}
                          className={`xlsx-td align-${sh.aligns[ri]![ci]}`}
                          style={Object.keys(style).length > 0 ? style : undefined}
                        >
                          {text}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>
        )}
        <div className="xlsx-sheet-tabs">
          {book.names.map((n, i) => (
            <button
              key={n}
              className={`xlsx-sheet-tab${i === active ? ' active' : ''}`}
              onClick={() => {
                hideTipNow();
                setMenu(null);
                setSel(null);
                selAnchorRef.current = null;
                setActive(i);
              }}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      {cellTip
        ? createPortal(
            <div
              ref={tipRef}
              className="xlsx-cell-tip"
              style={{ left: cellTip.left, top: cellTip.cellBottom + 4 }}
              onMouseEnter={clearTipTimer}
              onMouseLeave={hideTipLater}
            >
              {cellTip.text}
            </div>,
            document.body,
          )
        : null}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          items={menuItems}
          onClose={() => setMenu(null)}
          mask
          compact
        />
      )}
    </>
  );
}
