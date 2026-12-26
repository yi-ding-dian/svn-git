/** 访问会话的项目上下文：把「当前项目 + 操作范围」从进程全局改为按浏览器会话隔离。
 *
 *  为什么：共享是团队公用的。原来所有人共用一份 `process.env.SVNGIT_REPO_DIR`，
 *  一个人切项目会让别人的请求打到新项目上（页面显示与真实操作对象不一致，可写模式下
 *  甚至可能提交/更新到错误仓库）。现在每个会话（Cookie `svngit_viewer`）各存一份，
 *  本机固定用 'local' 会话。
 *
 *  `AsyncLocalStorage` 让 `repoInfo()` / `vcsOf()` 这类无参调用自动取当前请求的会话，
 *  120 个调用点无需逐个改签名。非请求上下文（启动、定时器、后台任务）取不到会话，
 *  回退到启动时的默认项目，保持原有行为。
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type http from 'node:http';
import { isLocalIp, normalizeIp, viewerIdFrom } from './share/session.js';

/** 本机（127.0.0.1 / ::1）固定使用的会话：本机不占共享名额，项目状态与所有远程会话隔离 */
export const LOCAL_VIEWER = 'local';

/** 标签页请求头：前端在 sessionStorage 生成（见 client/shared/tab-context.ts） */
const TAB_HEADER = 'x-svngit-tab';
/** 页面加载令牌请求头：每次页面加载随机（刷新即换新；仅用于共享会话的离开判定） */
const PAGE_HEADER = 'x-svngit-page';
/** 16~64 位小写十六进制（防任意构造值撑大会话 Map） */
const TAB_RE = /^[a-f0-9]{16,64}$/;
/** /api/raw 路径式 URL 里的标签页前缀：`/api/raw/tab-<id>/<rel>` */
export const RAW_TAB_PREFIX = 'tab-';

/** 校验并归一化标签页 ID */
export function normalizeTabId(value: string | null | undefined): string | null {
  const v = (value ?? '').trim();
  return TAB_RE.test(v) ? v : null;
}

/** 校验并归一化页面加载令牌（与标签页 ID 同格式） */
export function normalizePageId(value: string | null | undefined): string | null {
  const v = (value ?? '').trim();
  return TAB_RE.test(v) ? v : null;
}

function headerValue(req: http.IncomingMessage, name: string): string | null {
  const raw = req.headers[name];
  const v = Array.isArray(raw) ? raw[0] : raw;
  return typeof v === 'string' ? v : null;
}

/** 拆 `/api/raw/` 后面的相对路径：若带 `tab-<id>/` 前缀则取出 tab 与真实 rel */
export function splitRawTabPath(rawRel: string): { tab: string | null; rel: string } {
  if (!rawRel.startsWith(RAW_TAB_PREFIX)) return { tab: null, rel: rawRel };
  const slash = rawRel.indexOf('/');
  if (slash < 0) return { tab: null, rel: rawRel };
  const tab = normalizeTabId(rawRel.slice(RAW_TAB_PREFIX.length, slash));
  if (!tab) return { tab: null, rel: rawRel };
  return { tab, rel: rawRel.slice(slash + 1) };
}

/** 从请求解析标签页 ID：fetch 走请求头；img/iframe/a download 走 query 或 /api/raw 路径前缀 */
function tabIdForRequest(req: http.IncomingMessage, url: URL): string | null {
  const fromHeader = normalizeTabId(headerValue(req, TAB_HEADER));
  if (fromHeader) return fromHeader;
  const fromQuery = normalizeTabId(url.searchParams.get('tab'));
  if (fromQuery) return fromQuery;
  if (url.pathname.startsWith('/api/raw/')) {
    return splitRawTabPath(url.pathname.slice('/api/raw/'.length)).tab;
  }
  return null;
}

/** 请求携带的标签页上下文：tab = 标签页会话（项目隔离用），page = 本次页面加载令牌（共享离开判定用） */
export function tabContextFromRequest(req: http.IncomingMessage): { tab: string | null; page: string | null } {
  let url: URL;
  try {
    url = new URL(req.url ?? '/', 'http://127.0.0.1');
  } catch {
    url = new URL('/', 'http://127.0.0.1');
  }
  const tab = tabIdForRequest(req, url);
  // sendBeacon 加不了头，离开请求把 page 放 query；普通 fetch 走请求头
  const page = normalizePageId(headerValue(req, PAGE_HEADER)) ?? normalizePageId(url.searchParams.get('page'));
  return { tab, page };
}

interface ViewerRepo {
  /** 当前会话选中的仓库根 */
  root: string;
  /** 操作范围（相对仓库根的子项目；空 = 整个仓库） */
  scope: string;
  /** 强制按文件夹项目（DIR）打开：即使目录含 .git/.svn 也不识别成版本库（拖入最近项目用） */
  dir?: boolean;
}

const als = new AsyncLocalStorage<string>();
const repos = new Map<string, ViewerRepo>();
/** 上限：长时间运行后离开的浏览器会话/标签页不会无限堆积（超出删最早插入的） */
const MAX_VIEWER_REPOS = 1000;

/** 从请求解析会话 ID：本机固定 local；远程取 Cookie（未加入会话时返回 null）。
 *  同一浏览器多个标签页再按 x-svngit-tab / tab 细分成 `<viewer>#<tab>`：
 *  各自维护「当前项目 + 操作范围」互不影响；没有 tab 的请求（老页面/脚本）仍用浏览器级 key。 */
export function viewerIdForRequest(req: http.IncomingMessage): string | null {
  const ip = normalizeIp(req.socket.remoteAddress);
  const base = isLocalIp(ip) ? LOCAL_VIEWER : viewerIdFrom(req);
  if (!base) return null;
  const { tab } = tabContextFromRequest(req);
  return tab ? `${base}#${tab}` : base;
}

/** 在整个请求处理期间绑定会话（异步调用链自动继承） */
export function runWithViewer<T>(viewerId: string, fn: () => T): T {
  return als.run(viewerId, fn);
}

export function currentViewerId(): string | null {
  return als.getStore() ?? null;
}

/** 当前会话选中的项目；没选过返回 null（调用方回退启动时的默认项目） */
export function viewerRepo(viewerId: string | null): ViewerRepo | null {
  return viewerId ? (repos.get(viewerId) ?? null) : null;
}

/** 切换当前会话的项目（/api/open 调用）；其它会话不受影响 */
export function setViewerRepo(viewerId: string, root: string, scope: string, dir = false): void {
  // 删了再插：保持 Map 的插入顺序，超出上限时淘汰最早的那条
  repos.delete(viewerId);
  repos.set(viewerId, dir ? { root, scope, dir: true } : { root, scope });
  while (repos.size > MAX_VIEWER_REPOS) {
    const oldest = repos.keys().next().value;
    if (oldest == null) break;
    repos.delete(oldest);
  }
}

/** 当前会话针对某个仓库根的操作范围；不是当前会话的项目返回空串 */
export function currentScope(root: string): string {
  const st = viewerRepo(currentViewerId());
  return st && st.root === root ? st.scope : '';
}

/** 测试用：清空会话项目 */
export function resetViewerRepos(): void {
  repos.clear();
}
