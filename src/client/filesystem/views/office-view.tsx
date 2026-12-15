/** 办公文档预览（PDF / Word .docx / Excel .xlsx）：纯前端解析渲染，只读。
 *
 *  - PDF：pdfjs-dist 逐页渲染到 canvas，连续滚动 + 适应宽度/缩放/翻页
 *  - DOCX：docx-preview 按 Word 页面渲染（分页白纸、字体/表格/图片/页眉页脚）
 *  - XLSX：SheetJS 解析 + 自绘只读表格（工作表标签、合并单元格、列宽、数字右对齐）
 *
 *  文件通过 /api/download?path= 取原始字节（同源 fetch，远程共享只读也能下载）；
 *  三个解析库都动态 import——只有打开办公文件时才加载解析代码。 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../../shared/i18n/index.js';
import type { OfficeFileKind } from '../../shared/utils.js';
import type { TocItem } from '../../ui/md-toc.js';
import { extractDocxOutline, type DocxHeading } from './docx-outline.js';

/** 预览上限：超过就提示下载后用外部程序打开（防止大文件把浏览器标签页拖死） */
const MAX_BYTES = 80 * 1024 * 1024;
/** Excel 渲染上限：只画前 N 行/列（文件本身仍可下载） */
const XLSX_MAX_ROWS = 2000;
const XLSX_MAX_COLS = 200;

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

/** Ctrl + 滚轮（含触摸板捏合）缩放办公文档预览。
 *  拦截冒泡，避免触发应用全局的 Ctrl+滚轮「内容字号缩放」；普通滚轮不拦截（照常滚动页面）。 */
function useCtrlWheelZoom(
  ref: React.RefObject<HTMLElement | null>,
  setZoom: React.Dispatch<React.SetStateAction<number>>,
): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaY === 0) return;
      setZoom((z) => Math.min(3, Math.max(0.5, +(z + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref, setZoom]);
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
  const [zoom, setZoom] = useState(1);
  const [current, setCurrent] = useState(1);
  const [rendering, setRendering] = useState<{ done: number; total: number } | null>(null);
  const [err, setErr] = useState('');
  useCtrlWheelZoom(wrapRef, setZoom);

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
      <div className="office-toolbar">
        <button className="mini" disabled={current <= 1} onClick={() => gotoPage(current - 1)}>
          {t('fs.office.prevPage')}
        </button>
        <span className="small dim">{t('fs.office.pageInfo', { n: current, total: pages })}</span>
        <button className="mini" disabled={current >= pages} onClick={() => gotoPage(current + 1)}>
          {t('fs.office.nextPage')}
        </button>
        <span className="grow" />
        <span className="small dim" style={{ minWidth: 40, textAlign: 'center' }} title={t('fs.office.wheelZoom')}>
          {Math.round(zoom * 100)}%
        </span>
        <button className={`mini${zoom === 1 ? ' primary' : ''}`} onClick={() => setZoom(1)}>
          {t('fs.office.fitWidth')}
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
  const [zoom, setZoom] = useState(1);
  useCtrlWheelZoom(wrapRef, setZoom);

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
      {!busy && !err && pageWidth > 0 && (
        <div className="office-toolbar">
          <span className="grow" />
          <span className="small dim" style={{ minWidth: 40, textAlign: 'center' }} title={t('fs.office.wheelZoom')}>
            {Math.round(zoom * 100)}%
          </span>
          <button className={`mini${zoom === 1 ? ' primary' : ''}`} onClick={() => setZoom(1)}>
            {t('fs.office.fitWidth')}
          </button>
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
}

function buildSheet(XLSX: typeof import('xlsx'), ws: import('xlsx').WorkSheet, name: string): SheetData {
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
  };
}

function XlsxView(props: { buf: ArrayBuffer }) {
  const [book, setBook] = useState<{ names: string[]; sheets: SheetData[] } | null>(null);
  const [err, setErr] = useState('');
  const [active, setActive] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setBook(null);
    setErr('');
    setActive(0);
    void (async () => {
      try {
        const XLSX = await import('xlsx');
        const wb = XLSX.read(new Uint8Array(props.buf), { type: 'array', cellDates: true });
        const sheets = wb.SheetNames.map((name) => buildSheet(XLSX, wb.Sheets[name]!, name));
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
  const tableWidth = sh.colW.reduce((a, b) => a + b, 0);
  return (
    <div className="office-xlsx">
      {book.names.length > 1 && (
        <div className="office-toolbar xlsx-tabs">
          {book.names.map((n, i) => (
            <button key={n} className={`mini${i === active ? ' primary' : ''}`} onClick={() => setActive(i)}>
              {n}
            </button>
          ))}
        </div>
      )}
      <div className="small dim" style={{ marginBottom: 6 }}>
        {t('fs.office.sheetInfo', { rows: sh.rawRows, cols: sh.rawCols })}
        {sh.truncated ? ` · ${t('fs.office.truncated', { rows: XLSX_MAX_ROWS, cols: XLSX_MAX_COLS })}` : ''}
      </div>
      {sh.rows.length === 0 ? (
        <div className="dim small">{t('fs.office.emptySheet')}</div>
      ) : (
        <table className="xlsx-table" style={{ width: tableWidth || undefined }}>
          <colgroup>
            {sh.colW.map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
          <tbody>
            {sh.rows.map((row, ri) => (
              <tr key={ri} style={sh.rowH[ri] ? { height: sh.rowH[ri] } : undefined}>
                {row.map((text, ci) => {
                  const key = `${ri},${ci}`;
                  if (sh.covered.has(key)) return null;
                  const mg = sh.merges.get(key);
                  return (
                    <td
                      key={ci}
                      rowSpan={mg?.rs}
                      colSpan={mg?.cs}
                      className={`xlsx-td align-${sh.aligns[ri]![ci]}`}
                      title={text.length > 30 ? text : undefined}
                    >
                      {text}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
