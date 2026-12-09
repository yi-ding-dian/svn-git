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

interface ViewerRepo {
  /** 当前会话选中的仓库根 */
  root: string;
  /** 操作范围（相对仓库根的子项目；空 = 整个仓库） */
  scope: string;
}

const als = new AsyncLocalStorage<string>();
const repos = new Map<string, ViewerRepo>();
/** 上限：长时间运行后离开的浏览器会话不会无限堆积（超出删最早插入的） */
const MAX_VIEWER_REPOS = 200;

/** 从请求解析会话 ID：本机固定 local；远程取 Cookie（未加入会话时返回 null） */
export function viewerIdForRequest(req: http.IncomingMessage): string | null {
  const ip = normalizeIp(req.socket.remoteAddress);
  if (isLocalIp(ip)) return LOCAL_VIEWER;
  return viewerIdFrom(req);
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
export function setViewerRepo(viewerId: string, root: string, scope: string): void {
  // 删了再插：保持 Map 的插入顺序，超出上限时淘汰最早的那条
  repos.delete(viewerId);
  repos.set(viewerId, { root, scope });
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
