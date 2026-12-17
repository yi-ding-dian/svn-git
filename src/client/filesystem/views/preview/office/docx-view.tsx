/** Word .docx 预览：docx-preview 按 Word 页面渲染（分页白纸、字体/表格/图片/页眉页脚）
 *  + 标题目录映射 + 缩放。 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import type { TocItem } from '../../../../ui/md-toc.js';
import { extractDocxOutline, type DocxHeading } from './docx-outline.js';
import { pageGutter, scrollHostOf, useCtrlWheelZoom } from './office-shared.js';
import { SEARCH_MARK_CLASS, clearSearchMarks, markSearchHits } from '../dom-search.js';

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

export function DocxView(props: {
  buf: ArrayBuffer;
  onOutline?: (items: TocItem[]) => void;
  onPage?: (info: { cur: number; total: number } | null) => void;
  /** 预览内搜索（查询词 / 当前匹配序号 / 命中数回报） */
  searchQuery?: string;
  searchActive?: number;
  onSearchHits?: (count: number) => void;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const { searchQuery, searchActive, onSearchHits } = props;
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

  // 预览内搜索：在 docx-preview 渲染好的 DOM 里给命中词包 <mark>，并把当前项滚到视口中间
  // （顺手在渲染完成/缩放变化后重套；文档 DOM 由 docx-preview 直接写，不受 React 协调影响）
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    clearSearchMarks(host);
    const q = (searchQuery ?? '').trim();
    if (!q) {
      onSearchHits?.(0);
      return;
    }
    const hits = markSearchHits(host, q, searchActive ?? 0);
    onSearchHits?.(hits);
    host
      .querySelector<HTMLElement>(`mark.${SEARCH_MARK_CLASS}.active`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [searchQuery, searchActive, onSearchHits, busy, zoom, width]);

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
