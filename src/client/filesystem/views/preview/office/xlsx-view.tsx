/** Excel .xlsx 预览：SheetJS 解析 + 自绘只读表格（列标行号、样式还原、冻结窗格、
 *  被截断单元格悬停全文、选区复制/右键菜单、底部工作表标签）。 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../../../../shared/i18n/index.js';
import { copyRichText } from '../../../../shared/clipboard.js';
import { ContextMenu, type CtxMenuItem } from '../../../../ui/context-menu.js';
import { extractXlsxStyles, type CellStyle, type SheetStyling } from './xlsx-styles.js';

/** Excel 渲染上限：只画前 N 行/列（文件本身仍可下载） */
const XLSX_MAX_ROWS = 2000;
const XLSX_MAX_COLS = 200;
/** 表格固定结构尺寸（与 style.css 的 .xlsx-table 保持一致） */
const XLSX_ROW_NUM_WIDTH = 44;
const XLSX_COL_HEAD_HEIGHT = 22;
const XLSX_DEFAULT_ROW_HEIGHT = 21;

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

export function XlsxView(props: {
  buf: ArrayBuffer;
  /** 预览内搜索（查询词 / 当前匹配序号 / 命中数回报） */
  searchQuery?: string;
  searchActive?: number;
  onSearchHits?: (count: number) => void;
}) {
  const [book, setBook] = useState<{ names: string[]; sheets: SheetData[] } | null>(null);
  const [err, setErr] = useState('');
  const [active, setActive] = useState(0);
  const { searchQuery, searchActive, onSearchHits } = props;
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
  /** 表格滚动区（搜索定位当前命中单元格 / 滚动在它内部进行） */
  const scrollRef = useRef<HTMLDivElement | null>(null);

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

  // 预览内搜索：按单元格匹配并加高亮类（不改表格子节点，避免和 React 渲染打架），
  // 当前命中单元格在 .xlsx-scroll 内横纵居中滚动；命中数按单元格计
  useEffect(() => {
    const sc = scrollRef.current;
    if (!sc) {
      onSearchHits?.(0);
      return;
    }
    sc.querySelectorAll<HTMLElement>('.xlsx-td.xlsx-search-hit').forEach((td) => {
      td.classList.remove('xlsx-search-hit', 'xlsx-search-active');
    });
    const q = (searchQuery ?? '').trim().toLowerCase();
    if (!q) {
      onSearchHits?.(0);
      return;
    }
    const hits: HTMLElement[] = [];
    sc.querySelectorAll<HTMLElement>('.xlsx-td').forEach((td) => {
      if ((td.textContent ?? '').toLowerCase().includes(q)) hits.push(td);
    });
    if (hits.length > 0) {
      const activeIdx = (((searchActive ?? 0) % hits.length) + hits.length) % hits.length;
      hits.forEach((td, i) => {
        td.classList.add('xlsx-search-hit');
        if (i === activeIdx) td.classList.add('xlsx-search-active');
      });
      hits[activeIdx]!.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' });
    }
    onSearchHits?.(hits.length);
  }, [book, active, searchQuery, searchActive, onSearchHits]);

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
            ref={scrollRef}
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
