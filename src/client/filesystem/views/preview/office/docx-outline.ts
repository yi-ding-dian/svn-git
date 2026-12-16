/** 从 docx 原始字节提取标题目录（Word 样式标题 Heading 1~6 / 段落大纲级别）。
 *
 *  解析 word/document.xml + word/styles.xml（JSZip 解压 + 浏览器原生 DOMParser）。
 *  条目顺序 = 文档正文段落顺序；同时记下段落样式 id，渲染后可按 docx-preview 的
 *  `docx_<styleId>` 类名在 DOM 里找到对应段落挂锚点 id（见 office-view 的 attachOutlineIds）。 */
import JSZip from 'jszip';

export interface DocxHeading {
  text: string;
  /** 1-6 */
  level: number;
  /** 段落 pStyle 的 styleId（Word 里可能叫 Heading1，也可能是中文版数字 "2"） */
  styleId: string;
}

function attrW(el: Element, name: string): string {
  return el.getAttribute(`w:${name}`) ?? el.getAttribute(name) ?? '';
}

function firstChild(el: Element, localName: string): Element | null {
  return Array.from(el.children).find((c) => c.localName === localName) ?? null;
}

/** 样式名/样式 id/大纲级别 → 标题级别（1-6）；非标题返回 0 */
function headingLevelOfStyleName(name: string): number {
  const m = /^(?:heading|标题)\s*([1-9])$/i.exec(name.trim());
  if (!m) return 0;
  const n = Number(m[1]);
  return n >= 1 && n <= 6 ? n : 0;
}

/** 解析 styles.xml：styleId → 标题级别（1-6，0=非标题）。处理 basedOn 继承链。 */
function parseStyles(xml: string): Map<string, number> {
  const out = new Map<string, number>();
  if (!xml) return out;
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(xml, 'application/xml');
  } catch {
    return out;
  }
  const raw = new Map<string, { name: string; basedOn: string; outline: number }>();
  for (const st of Array.from(doc.getElementsByTagName('*'))) {
    if (st.localName !== 'style') continue;
    const id = attrW(st, 'styleId');
    if (!id) continue;
    let name = '';
    const nm = firstChild(st, 'name');
    if (nm) name = attrW(nm, 'val');
    let basedOn = '';
    const bo = firstChild(st, 'basedOn');
    if (bo) basedOn = attrW(bo, 'val');
    let outline = -1;
    const pPr = firstChild(st, 'pPr');
    if (pPr) {
      const ol = firstChild(pPr, 'outlineLvl');
      if (ol) {
        const n = Number(attrW(ol, 'val'));
        if (Number.isInteger(n) && n >= 0 && n <= 5) outline = n + 1;
      }
    }
    raw.set(id, { name, basedOn, outline });
  }
  const resolve = (id: string, depth = 0): number => {
    if (out.has(id)) return out.get(id)!;
    const r = raw.get(id);
    if (!r || depth > 5) return 0;
    let level = headingLevelOfStyleName(r.name);
    if (!level && r.outline > 0) level = r.outline;
    if (!level) {
      const m = /^Heading([1-6])$/i.exec(id);
      if (m) level = Number(m[1]);
    }
    if (!level && r.basedOn) level = resolve(r.basedOn, depth + 1);
    out.set(id, level);
    return level;
  };
  for (const id of raw.keys()) resolve(id);
  return out;
}

/** 解析 document.xml 正文顶层段落 → 标题列表（按文档顺序） */
function parseDocHeadings(xml: string, styles: Map<string, number>): DocxHeading[] {
  if (!xml) return [];
  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(xml, 'application/xml');
  } catch {
    return [];
  }
  // body 元素（带命名空间前缀时 localName 仍是 body）
  const body = Array.from(doc.getElementsByTagName('*')).find((e) => e.localName === 'body');
  if (!body) return [];
  const out: DocxHeading[] = [];
  for (const p of Array.from(body.children)) {
    if (p.localName !== 'p') continue;
    const pPr = firstChild(p, 'pPr');
    let styleId = '';
    let level = 0;
    if (pPr) {
      const ps = firstChild(pPr, 'pStyle');
      if (ps) {
        styleId = attrW(ps, 'val');
        level = styles.get(styleId) ?? 0;
        if (!level) {
          const m = /^Heading([1-6])$/i.exec(styleId);
          if (m) level = Number(m[1]);
        }
      }
      const ol = firstChild(pPr, 'outlineLvl');
      if (!level && ol) {
        const n = Number(attrW(ol, 'val'));
        if (Number.isInteger(n) && n >= 0 && n <= 5) level = n + 1;
      }
    }
    if (!level) continue;
    // 段落文本：所有 w:t（含 run 内嵌套）按顺序拼接
    const text = Array.from(p.getElementsByTagName('*'))
      .filter((e) => e.localName === 't')
      .map((e) => e.textContent ?? '')
      .join('')
      .trim();
    if (!text) continue;
    out.push({ text, level, styleId });
  }
  return out;
}

/** 从 docx 字节提取标题目录（无标题/解析失败返回空数组，不抛错） */
export async function extractDocxOutline(buf: ArrayBuffer): Promise<DocxHeading[]> {
  try {
    const zip = await JSZip.loadAsync(buf);
    const docFile = zip.file('word/document.xml');
    if (!docFile) return [];
    const stylesFile = zip.file('word/styles.xml');
    const [docXml, stylesXml] = await Promise.all([
      docFile.async('string'),
      stylesFile ? stylesFile.async('string') : Promise.resolve(''),
    ]);
    return parseDocHeadings(docXml, parseStyles(stylesXml));
  } catch {
    return [];
  }
}
