/** HTML 站内预览可行性检测（纯函数、无 DOM 依赖，便于单测）。
 *
 * 浏览模式用 sandbox iframe 加载 /api/raw/<tab>/<rel> 来预览 HTML：
 * - 相对路径的静态资源（./app.js、style.css、图片）能正常解析；
 * - 但引用了「构建工具 / 开发服务器」入口的 HTML（典型：Vite 的
 *   `<script type="module" src="/src/main.tsx">`、`/@vite/client`，或 ts/tsx/jsx 源码、
 *   内联 module 里的根路径 / 裸模块名 import），在站内 iframe 里无法加载，
 *   页面只剩空壳（如空的 #root），用户看到的就是一片空白。
 *
 * 这里只识别这类明确无法在浏览器里直接跑的入口；普通静态 HTML 一律返回 null，避免误报。
 */

export type HtmlPreviewIssueKind =
  | 'uncompiled-script'
  | 'root-relative-script'
  | 'root-relative-import'
  | 'bare-import';

export interface HtmlPreviewIssue {
  kind: HtmlPreviewIssueKind;
  /** 出问题的脚本地址 / 模块名，用于提示文案 */
  detail: string;
}

/** 浏览器无法直接执行的源码扩展名（对应 /api/raw 也不会以 JS MIME 下发） */
const UNCOMPILED_EXT_RE = /\.(?:ts|tsx|jsx|vue|svelte)(?:[?#].*)?$/i;
/** 带协议或协议相对的外链（http:、https:、data:、blob:、//cdn...） */
const REMOTE_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
/** 站内 raw 资源路径前缀：这类根路径在预览里是有效的，不算问题 */
const RAW_PREFIX = '/api/raw/';

function stripHtmlComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, '');
}

function stripQueryHash(url: string): string {
  const i = url.search(/[?#]/);
  return i === -1 ? url : url.slice(0, i);
}

/** 读取开始标签上的属性值（支持双引号、单引号、无引号） */
function getAttr(attrs: string, name: string): string | undefined {
  const re = new RegExp(
    `(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>` + '`' + `]+))`,
    'i',
  );
  const m = attrs.match(re);
  if (!m) return undefined;
  return m[1] ?? m[2] ?? m[3] ?? '';
}

function isRootRelative(url: string): boolean {
  return url.startsWith('/') && !url.startsWith('//');
}

/** 根路径脚本：只有并非指向 /api/raw 且像开发/构建入口时才判定不可预览 */
function looksLikeDevRoot(path: string): boolean {
  if (path.startsWith(RAW_PREFIX)) return false;
  return (
    path.startsWith('/src/') ||
    path.startsWith('/@vite/') ||
    path.startsWith('/@fs/') ||
    path.startsWith('/@id/') ||
    path.startsWith('/node_modules/')
  );
}

function checkImportSpecifier(
  spec: string,
  hasImportMap: boolean,
): HtmlPreviewIssue | null {
  const clean = stripQueryHash(spec.trim());
  if (!clean) return null;
  if (REMOTE_RE.test(clean)) return null;
  if (isRootRelative(clean)) {
    if (clean.startsWith(RAW_PREFIX)) return null;
    return { kind: 'root-relative-import', detail: spec };
  }
  if (UNCOMPILED_EXT_RE.test(clean)) {
    return { kind: 'uncompiled-script', detail: spec };
  }
  if (clean.startsWith('.') || clean.startsWith('#')) return null;
  // 裸模块名（react、vue、@scope/pkg…）：浏览器原生 ESM 无法解析；有 importmap 时放行
  if (!hasImportMap) return { kind: 'bare-import', detail: spec };
  return null;
}

/** 从内联 module 脚本里找静态/副作用/动态 import 的模块名 */
function findModuleImports(code: string): string[] {
  const out: string[] = [];
  const re =
    /\b(?:import|export)\s+(?:[^'"`;]*?\bfrom\s+)?['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const spec = m[1] ?? m[2];
    if (spec) out.push(spec);
  }
  return out;
}

/** 检测 HTML 是否使用了无法在站内 iframe 预览中运行的脚本入口；可预览则返回 null */
export function detectHtmlPreviewIssue(html: string): HtmlPreviewIssue | null {
  if (!html) return null;
  const src = stripHtmlComments(html);
  const hasImportMap = /<script\b[^>]*\btype\s*=\s*['"]?importmap\b/i.test(src);

  const openRe = /<script\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(src))) {
    const attrs = m[1] ?? '';
    const bodyStart = m.index + m[0].length;
    const closeIdx = src.toLowerCase().indexOf('</script', bodyStart);
    const body = src.slice(bodyStart, closeIdx === -1 ? src.length : closeIdx);
    if (closeIdx !== -1) openRe.lastIndex = closeIdx;

    const type = (getAttr(attrs, 'type') ?? '').trim().toLowerCase();
    const scriptSrc = (getAttr(attrs, 'src') ?? '').trim();
    const isModule = type === 'module';

    if (scriptSrc) {
      const clean = stripQueryHash(scriptSrc);
      if (REMOTE_RE.test(scriptSrc)) continue;
      if (UNCOMPILED_EXT_RE.test(clean)) {
        return { kind: 'uncompiled-script', detail: scriptSrc };
      }
      if (isRootRelative(scriptSrc)) {
        // module 脚本的根路径解析到应用根而非工作区文件，必坏；
        // 普通脚本只在明显是开发/构建入口时判定，避免误报静态页面
        if (isModule || looksLikeDevRoot(clean)) {
          if (!scriptSrc.startsWith(RAW_PREFIX)) {
            return { kind: 'root-relative-script', detail: scriptSrc };
          }
        }
        continue;
      }
      // 非相对、非根路径的 module src（如 src="react"）属于裸模块名
      if (isModule && !scriptSrc.startsWith('.') && !scriptSrc.startsWith('#')) {
        if (!hasImportMap) return { kind: 'bare-import', detail: scriptSrc };
      }
      continue;
    }

    if (!isModule) continue;
    for (const spec of findModuleImports(body)) {
      const issue = checkImportSpecifier(spec, hasImportMap);
      if (issue) return issue;
    }
  }
  return null;
}
