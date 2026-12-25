/** 标签页会话标识（sessionStorage）：同一浏览器多标签页各自独立，刷新保留、关标签页清除。
 *
 *  服务端「当前项目 + 操作范围」原先按浏览器会话（Cookie viewer）存，同一浏览器的多个标签页
 *  共享一份——一个页面切项目，另一个页面的请求也会落到新项目上。这里给每个标签页一个 ID：
 *  - fetch 自动带 `x-svngit-tab` 请求头（installTabFetch 在入口装一次）；
 *  - <img>/<iframe>/<a download> 等浏览器直发的请求加不了头，由调用方用 withTabParam / rawTabPath
 *    把 tab 放进 URL（服务端对 query 与 /api/raw/tab-<id>/<rel> 路径前缀同样识别）。
 */
const TAB_KEY = 'svngit-tab-id';
/** 标签页/页面请求头名：fetch 包装（installTabFetch）与不走 fetch 的 XHR 共用 */
export const TAB_HEADER = 'x-svngit-tab';
/** 页面加载令牌请求头：每次页面加载随机（刷新即换新；只给共享会话的离开判定用） */
export const PAGE_HEADER = 'x-svngit-page';
/** 与服务端校验保持一致：16~64 位小写十六进制（防任意构造值撑大服务端会话 Map） */
const TAB_RE = /^[a-f0-9]{16,64}$/;

let cached: string | null = null;
let pageId: string | null = null;

function randomHex(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 取当前标签页的会话 ID（首次生成并写入 sessionStorage） */
export function getTabId(): string {
  if (cached) return cached;
  try {
    const saved = sessionStorage.getItem(TAB_KEY);
    if (saved && TAB_RE.test(saved)) {
      cached = saved;
      return saved;
    }
    const next = randomHex();
    sessionStorage.setItem(TAB_KEY, next);
    cached = next;
    return next;
  } catch {
    // 隐私模式/存储禁用：仍保证本页内一致（仅刷新后变化）
    cached = randomHex();
    return cached;
  }
}

/** 本次页面加载的令牌（不落 sessionStorage：刷新换新，用来让服务端忽略旧页面迟到的离开通知） */
export function getPageId(): string {
  if (!pageId) pageId = randomHex();
  return pageId;
}

/** 给同源 /api GET URL 追加 `tab` 参数（img/iframe/a download 等无法加请求头的场景用） */
export function withTabParam(url: string): string {
  if (!url.startsWith('/api/')) return url;
  return `${url}${url.includes('?') ? '&' : '?'}tab=${getTabId()}`;
}

/** 共享会话离开（sendBeacon 加不了请求头）：tab 与 page 都放 query */
export function shareLeaveUrl(): string {
  return `/api/share/leave?tab=${getTabId()}&page=${getPageId()}`;
}

/** HTML 预览 iframe 的 /api/raw 路径：tab 作为第一段路径，HTML 里的相对 css/js/图片
 *  按同目录解析时会自然继承 `tab-<id>/` 前缀（query 不会传给子资源请求） */
export function rawTabPath(rel: string): string {
  const encoded = rel.split('/').map(encodeURIComponent).join('/');
  return `/api/raw/tab-${getTabId()}/${encoded}`;
}

/** 包一层全局 fetch：同源 /api 请求自动带标签页请求头（各业务分组与直接 fetch 都覆盖） */
export function installTabFetch(): void {
  if (typeof window === 'undefined') return;
  const original: typeof fetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let isApi = false;
    try {
      const u = new URL(rawUrl, location.href);
      isApi = u.origin === location.origin && u.pathname.startsWith('/api/');
    } catch {
      isApi = false;
    }
    if (!isApi) return original(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (!headers.has(TAB_HEADER)) headers.set(TAB_HEADER, getTabId());
    if (!headers.has(PAGE_HEADER)) headers.set(PAGE_HEADER, getPageId());
    return original(input, { ...(init ?? {}), headers });
  }) as typeof fetch;
}
