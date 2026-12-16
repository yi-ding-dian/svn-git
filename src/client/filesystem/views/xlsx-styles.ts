/** 从 xlsx 原始字节提取单元格视觉样式与冻结窗格。
 *
 *  SheetJS 社区版只解析填充色（cell.s），读不到字体/对齐/换行/冻结窗格；
 *  这里直接解包 xlsx（JSZip）并用浏览器原生 DOMParser 解析：
 *    - xl/styles.xml：cellXfs → fonts / fills / alignment
 *    - xl/theme/theme1.xml：主题色表（字体色/填充色里 theme + tint 引用）
 *    - xl/workbook.xml + xl/_rels/workbook.xml.rels：工作表名 → 工作表 XML 路径
 *    - xl/worksheets/sheetN.xml：正则扫描 <c r="A1" s="3"> 的样式索引 + <pane> 冻结窗格
 *  解析失败（非标准文件等）返回空 Map，预览自动降级为基础表格。 */
import JSZip from 'jszip';

export interface CellStyle {
  /** 填充底色（css 颜色） */
  fill?: string;
  /** 字体颜色（css 颜色） */
  color?: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** 字号（px） */
  fontSize?: number;
  alignH?: 'left' | 'center' | 'right';
  alignV?: 'top' | 'middle' | 'bottom';
  wrap?: boolean;
}

export interface SheetStyling {
  /** 有样式的单元格：key `${绝对行},${绝对列}`（0-based），value 为共享样式对象 */
  cells: Map<string, CellStyle>;
  /** 冻结的顶部行数 / 左侧列数 */
  freezeRows: number;
  freezeCols: number;
}

const DEFAULT_THEME = [
  'FFFFFF', // lt1
  '000000', // dk1
  'E7E6E6', // lt2
  '44546A', // dk2
  '4472C4', // accent1
  'ED7D31', // accent2
  'A5A5A5', // accent3
  'FFC000', // accent4
  '5B9BD5', // accent5
  '70AD47', // accent6
  '0563C1', // hlink
  '954F72', // folHlink
];

/** rgb 属性（ARGB / RGB）→ #RRGGBB；无效返回空串 */
function normRgb(v: string): string {
  const s = v.trim().replace(/^#/, '');
  if (/^[0-9a-fA-F]{8}$/.test(s)) return `#${s.slice(2).toUpperCase()}`;
  if (/^[0-9a-fA-F]{6}$/.test(s)) return `#${s.toUpperCase()}`;
  return '';
}

/** tint 近似：正值向白混合、负值向黑混合（Excel 用 HLS 调亮度，视觉上足够接近） */
function applyTint(hex: string, tint: number): string {
  if (!tint) return hex;
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) =>
    Math.max(0, Math.min(255, Math.round(tint > 0 ? c + (255 - c) * tint : c * (1 + tint)))),
  );
  return `#${ch.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function firstByLocalName(parent: Element | Document, name: string): Element | null {
  for (const el of Array.from(parent.getElementsByTagName('*'))) {
    if (el.localName === name) return el;
  }
  return null;
}

function childByLocalName(parent: Element, name: string): Element | null {
  for (const el of Array.from(parent.children)) {
    if (el.localName === name) return el;
  }
  return null;
}

/** <color rgb=".." | theme=".." tint=".."/> → css 颜色 */
function colorOf(el: Element | null, theme: string[]): string {
  if (!el) return '';
  const tint = Number(el.getAttribute('tint') ?? '0') || 0;
  const rgb = normRgb(el.getAttribute('rgb') ?? '');
  if (rgb) return applyTint(rgb, tint);
  const themeAttr = el.getAttribute('theme');
  if (themeAttr != null) {
    const base = theme[Number(themeAttr)];
    if (base) return applyTint(`#${base}`, tint);
  }
  return '';
}

function parseTheme(xml: string): string[] {
  if (!xml) return DEFAULT_THEME;
  try {
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    const scheme = firstByLocalName(doc, 'clrScheme');
    if (!scheme) return DEFAULT_THEME;
    const order = ['lt1', 'dk1', 'lt2', 'dk2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
    return order.map((name, i) => {
      const slot = childByLocalName(scheme, name);
      if (slot) {
        const c = childByLocalName(slot, 'srgbClr') ?? childByLocalName(slot, 'sysClr');
        if (c) {
          const val = c.getAttribute('val') ?? c.getAttribute('lastClr') ?? '';
          const rgb = normRgb(val);
          if (rgb) return rgb.slice(1);
        }
      }
      return DEFAULT_THEME[i]!;
    });
  } catch {
    return DEFAULT_THEME;
  }
}

interface FontSpec {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontSize?: number;
  color?: string;
}

/** styles.xml → 按 cellXfs 索引的单元格样式数组（无样式项为 null） */
function parseStylesXml(xml: string, theme: string[]): (CellStyle | null)[] {
  if (!xml) return [];
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(xml, 'application/xml');
  } catch {
    return [];
  }

  // fonts
  const fonts: FontSpec[] = [];
  const fontsEl = firstByLocalName(doc, 'fonts');
  if (fontsEl) {
    for (const f of Array.from(fontsEl.children)) {
      if (f.localName !== 'font') continue;
      const spec: FontSpec = {};
      const flag = (name: string): boolean => {
        const e = childByLocalName(f, name);
        if (!e) return false;
        const v = e.getAttribute('val');
        if (v == null || v === '') return true;
        return v !== '0' && v !== 'false' && v !== 'none';
      };
      if (flag('b')) spec.bold = true;
      if (flag('i')) spec.italic = true;
      if (flag('u')) spec.underline = true;
      const szEl = childByLocalName(f, 'sz');
      const szPt = Number(szEl?.getAttribute('val') ?? '');
      if (Number.isFinite(szPt) && szPt > 0) {
        spec.fontSize = Math.round(szPt * (96 / 72) * 10) / 10;
      }
      const color = colorOf(childByLocalName(f, 'color'), theme);
      if (color) spec.color = color;
      fonts.push(spec);
    }
  }

  // fills
  const fills: (string | undefined)[] = [];
  const fillsEl = firstByLocalName(doc, 'fills');
  if (fillsEl) {
    for (const fill of Array.from(fillsEl.children)) {
      if (fill.localName !== 'fill') continue;
      let css: string | undefined;
      const pf = childByLocalName(fill, 'patternFill');
      if (pf && (pf.getAttribute('patternType') ?? '') === 'solid') {
        const c = colorOf(childByLocalName(pf, 'fgColor'), theme);
        if (c) css = c;
      }
      fills.push(css);
    }
  }

  // cellXfs
  const out: (CellStyle | null)[] = [];
  const xfsEl = firstByLocalName(doc, 'cellXfs');
  if (!xfsEl) return out;
  for (const xf of Array.from(xfsEl.children)) {
    if (xf.localName !== 'xf') continue;
    const st: CellStyle = {};
    const applied = (attr: string): boolean => {
      const v = xf.getAttribute(attr);
      return v == null || (v !== '0' && v !== 'false');
    };
    if (applied('applyFont')) {
      const font = fonts[Number(xf.getAttribute('fontId') ?? '0')];
      if (font) {
        if (font.bold) st.bold = true;
        if (font.italic) st.italic = true;
        if (font.underline) st.underline = true;
        if (font.fontSize) st.fontSize = font.fontSize;
        if (font.color) st.color = font.color;
      }
    }
    if (applied('applyFill')) {
      const fill = fills[Number(xf.getAttribute('fillId') ?? '0')];
      if (fill) st.fill = fill;
    }
    if (applied('applyAlignment')) {
      const al = childByLocalName(xf, 'alignment');
      if (al) {
        const h = al.getAttribute('horizontal') ?? '';
        if (h === 'left' || h === 'center' || h === 'right') st.alignH = h;
        else if (h === 'centerContinuous') st.alignH = 'center';
        else if (h === 'justify' || h === 'distributed') st.alignH = 'left';
        const v = al.getAttribute('vertical') ?? '';
        if (v === 'top' || v === 'bottom') st.alignV = v;
        else if (v === 'center' || v === 'justify' || v === 'distributed') st.alignV = 'middle';
        const wrap = al.getAttribute('wrapText') ?? '';
        if (wrap === '1' || wrap === 'true') st.wrap = true;
      }
    }
    out.push(Object.keys(st).length > 0 ? st : null);
  }
  return out;
}

function parseWorkbookSheets(wbXml: string, relsXml: string): { name: string; target: string }[] {
  if (!wbXml || !relsXml) return [];
  try {
    const relDoc = new DOMParser().parseFromString(relsXml, 'application/xml');
    const rels = new Map<string, string>();
    for (const r of Array.from(relDoc.getElementsByTagName('*'))) {
      if (r.localName !== 'Relationship') continue;
      const id = r.getAttribute('Id') ?? '';
      const target = r.getAttribute('Target') ?? '';
      if (id && target) rels.set(id, target);
    }
    const wbDoc = new DOMParser().parseFromString(wbXml, 'application/xml');
    const out: { name: string; target: string }[] = [];
    for (const s of Array.from(wbDoc.getElementsByTagName('*'))) {
      if (s.localName !== 'sheet') continue;
      const name = s.getAttribute('name') ?? '';
      const rid = s.getAttribute('r:id') ?? s.getAttribute('id') ?? '';
      const target = rels.get(rid);
      if (name && target) out.push({ name, target });
    }
    return out;
  } catch {
    return [];
  }
}

/** rels 里的 Target 相对 xl/ 目录（也可能写成 /xl/worksheets/sheet1.xml） */
function resolveSheetPath(target: string): string {
  let t = target.replace(/^\/+/, '');
  if (!t.startsWith('xl/')) t = `xl/${t}`;
  t = t.replace(/\/\.\//g, '/');
  while (/^[^/]+\/\.\.\//.test(t)) t = t.replace(/^[^/]+\/\.\.\//, '');
  t = t.replace(/(^|\/)[^/]+\/\.\.\//g, '$1');
  return t;
}

function colIndex(letters: string): number {
  let n = 0;
  for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
  return n - 1;
}

/** worksheet XML → 单元格样式索引 + 冻结窗格（正则扫描，避免解析整棵大 DOM） */
function parseSheetXml(xml: string, xfStyles: (CellStyle | null)[]): SheetStyling {
  const cells = new Map<string, CellStyle>();
  let freezeRows = 0;
  let freezeCols = 0;
  const pane = /<pane\b([^>]*?)\/?>/.exec(xml);
  if (pane) {
    const attrs = pane[1] ?? '';
    const state = /\bstate="([^"]*)"/.exec(attrs)?.[1] ?? '';
    if (state === 'frozen' || state === 'frozenSplit') {
      freezeRows = Math.max(0, Math.floor(Number(/\bySplit="([^"]*)"/.exec(attrs)?.[1] ?? '0') || 0));
      freezeCols = Math.max(0, Math.floor(Number(/\bxSplit="([^"]*)"/.exec(attrs)?.[1] ?? '0') || 0));
    }
  }
  const cellRe = /<c(?=[\s/>])([^>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = cellRe.exec(xml))) {
    const attrs = m[1] ?? '';
    const sM = /\bs="(\d+)"/.exec(attrs);
    if (!sM) continue;
    const si = Number(sM[1]);
    if (si <= 0) continue;
    const st = xfStyles[si];
    if (!st) continue;
    const refM = /\br="([A-Z]+)(\d+)"/.exec(attrs);
    if (!refM) continue;
    cells.set(`${Number(refM[2]) - 1},${colIndex(refM[1]!)}`, st);
  }
  return { cells, freezeRows, freezeCols };
}

async function readText(zip: JSZip, path: string): Promise<string> {
  const f = zip.file(path);
  return f ? f.async('string') : '';
}

/** 从 xlsx 字节提取各工作表样式（失败返回空 Map，不抛错） */
export async function extractXlsxStyles(buf: ArrayBuffer): Promise<Map<string, SheetStyling>> {
  const out = new Map<string, SheetStyling>();
  try {
    const zip = await JSZip.loadAsync(buf);
    const [stylesXml, themeXml, wbXml, relsXml] = await Promise.all([
      readText(zip, 'xl/styles.xml'),
      readText(zip, 'xl/theme/theme1.xml'),
      readText(zip, 'xl/workbook.xml'),
      readText(zip, 'xl/_rels/workbook.xml.rels'),
    ]);
    const theme = parseTheme(themeXml);
    const xfStyles = parseStylesXml(stylesXml, theme);
    if (xfStyles.length === 0) return out;
    for (const { name, target } of parseWorkbookSheets(wbXml, relsXml)) {
      const xml = await readText(zip, resolveSheetPath(target));
      if (xml) out.set(name, parseSheetXml(xml, xfStyles));
    }
  } catch {
    /* 样式解析失败：预览退回基础表格 */
  }
  return out;
}
