/** 共享访问的会话与 IP 判定（共享域内部，无 HTTP 依赖）。
 *
 *  远程访问按 **浏览器会话 Cookie** 计数：同一浏览器刷新/多标签复用同一个会话，不重复占名额；
 *  页面每 10 秒心跳一次，30 秒无心跳自动剔除（强杀/断网也能释放名额）。
 *  同一浏览器的多个标签页在会话内再按标签页记录活跃情况：关闭/刷新单个标签页只移除该页，
 *  其余标签页仍在时保留会话（不释放名额、不误发离开通知），最后一个标签页离开才删会话。
 *  不按 IP 计数的原因：局域网共享常经 NAT / WSL portproxy 转发，服务端看到的来源 IP 会全部
 *  变成转发地址，多台设备被误判成同一个人（人数上限失效）。本机（127.0.0.1 / ::1）永远
 *  放行且不占名额。
 */
import type http from 'node:http';
import crypto from 'node:crypto';
import type { ShareConfig, ShareEvent } from '../../shared/share.js';

/** 会话 Cookie：一个浏览器共享一个 ID（刷新、多标签不重复占名额） */
export const VIEWER_COOKIE = 'svngit_viewer';
/** Cookie 有效期 30 天；会话本身仍以心跳续期为准，cookie 只是设备/浏览器标识 */
const VIEWER_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

/** 会话超时：超过这个时间没有心跳就视为已离开 */
const VIEWER_TTL_MS = 30_000;
/** 清理周期 */
const PRUNE_INTERVAL_MS = 10_000;

interface ViewerTab {
  /** 该标签页最后一次活动（加入/心跳/普通请求）时间 */
  lastSeen: number;
  /** 该标签页最近一次页面加载令牌：刷新后换新；旧页面迟到的 leave 据此忽略 */
  page: string | null;
}

interface Viewer {
  /** 最后心跳时间 */
  lastSeen: number;
  /** 最后一次请求的来源 IP（通知展示用；经代理时可能不准确） */
  ip: string;
  /** 仍活跃的标签页（同一浏览器多标签共享一个会话，关闭单个标签页不释放名额） */
  tabs: Map<string, ViewerTab>;
}

/** 会话 ID -> 会话 */
const viewers = new Map<string, Viewer>();

/** 记录/续期一个标签页；replacePage：加入时用新页面加载令牌覆盖，普通请求不覆盖（防旧页迟到请求写回旧令牌） */
function touchTab(v: Viewer, tabId: string, pageId: string | null, now: number, replacePage: boolean): void {
  const hit = v.tabs.get(tabId);
  if (!hit) {
    v.tabs.set(tabId, { lastSeen: now, page: pageId });
    return;
  }
  hit.lastSeen = now;
  if (pageId && (replacePage || !hit.page || hit.page === pageId)) hit.page = pageId;
}

/** 清掉超过会话超时的标签页记录（该页可能被强杀/断网，没机会发 leave） */
function pruneTabs(v: Viewer, now: number): void {
  for (const [id, t] of v.tabs) if (now - t.lastSeen > VIEWER_TTL_MS) v.tabs.delete(id);
}

/** IPv4-mapped IPv6（::ffff:192.168.1.2）统一成 IPv4，便于白名单/网段比较 */
export function normalizeIp(ip: string | undefined): string {
  const v = (ip ?? '').trim();
  return v.startsWith('::ffff:') ? v.slice('::ffff:'.length) : v;
}

export function isLocalIp(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

/** 私网段：10/8、172.16/12、192.168/16（以及 CGNAT 100.64/10，常见于容器网络） */
export function isPrivateIp(ip: string): boolean {
  if (ip.startsWith('10.')) return true;
  if (ip.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) return true;
  return false;
}

/** 单条白名单：精确 IP，或 IPv4 CIDR（如 192.168.1.0/24） */
export function ipMatchesRule(ip: string, rule: string): boolean {
  const r = rule.trim();
  if (!r) return false;
  if (!r.includes('/')) return ip === r;
  const [base = '', bitsRaw = ''] = r.split('/');
  const bits = Number(bitsRaw);
  if (!isIpv4(base) || !isIpv4(ip) || !Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
  return (ipv4ToInt(base) & mask) === (ipv4ToInt(ip) & mask);
}

function isIpv4(v: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(v) && v.split('.').every((n) => Number(n) <= 255);
}

function ipv4ToInt(v: string): number {
  return v.split('.').reduce((acc, n) => ((acc << 8) | Number(n)) >>> 0, 0) >>> 0;
}

/** 校验白名单条目的格式（保存配置时用）：单个 IPv4 或 IPv4 CIDR */
export function isValidIpRule(rule: string): boolean {
  const r = rule.trim();
  if (!r) return false;
  if (!r.includes('/')) return isIpv4(r);
  const [base = '', bitsRaw = ''] = r.split('/');
  const bits = Number(bitsRaw);
  return Boolean(base && isIpv4(base) && Number.isInteger(bits) && bits >= 0 && bits <= 32);
}

/** IP 是否命中黑名单（share.blocked，支持 IP / CIDR；任意共享模式下生效，本机不受影响） */
export function isBlockedIp(ip: string, cfg: ShareConfig): boolean {
  return (cfg.blocked ?? []).some((rule) => ipMatchesRule(ip, rule));
}

/** 远程来源是否允许访问：先看黑名单；password 模式任意来源 IP 可进入（加入时校验访问密码）；
 *  lan 自动放行私网段；custom 按白名单 */
export function ipAllowed(ip: string, cfg: ShareConfig): boolean {
  if (isBlockedIp(ip, cfg)) return false;
  if (cfg.mode === 'password') return true;
  if (cfg.mode === 'lan') return isPrivateIp(ip);
  if (cfg.mode === 'custom') return cfg.allow.some((rule) => ipMatchesRule(ip, rule));
  return false;
}

/** 从请求 Cookie 里取会话 ID；格式不符按没有处理（防止任意构造值撑大 Map） */
export function viewerIdFrom(req: http.IncomingMessage): string | null {
  const raw = req.headers.cookie ?? '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() !== VIEWER_COOKIE) continue;
    const value = part.slice(idx + 1).trim();
    return /^[a-f0-9]{32}$/.test(value) ? value : null;
  }
  return null;
}

export function newViewerId(): string {
  return crypto.randomBytes(16).toString('hex');
}

/** 下发会话 Cookie。HttpOnly：前端不需要读取；局域网是 HTTP，不能加 Secure */
export function setViewerCookie(res: http.ServerResponse, id: string): void {
  res.setHeader(
    'Set-Cookie',
    `${VIEWER_COOKIE}=${id}; Path=/; Max-Age=${VIEWER_COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax`,
  );
}

function prune(): void {
  const now = Date.now();
  for (const [id, v] of viewers) {
    if (now - v.lastSeen > VIEWER_TTL_MS) viewers.delete(id);
    else pruneTabs(v, now);
  }
  for (const [page, until] of kickedPages) {
    if (now >= until) kickedPages.delete(page);
  }
}

// 定时清理：unref 让它不阻止进程退出
setInterval(prune, PRUNE_INTERVAL_MS).unref();

export function viewerCount(): number {
  prune();
  return viewers.size;
}

/** 该浏览器会话 cookie 是否已对应一个有效在线会话（用于「有密码时刷新页面免重复输密码」） */
export function hasViewer(viewerId: string): boolean {
  prune();
  return viewers.has(viewerId);
}

/** 被踢出标签页的页面加载令牌（page）→ 过期时间：踢出后这些旧页面的心跳返回 kicked，
 *  前端停止重试并替换页面；刷新/重新访问会生成新的 page 令牌，可立刻重新加入（不设 IP 冷却）。
 *  TTL 只用于清理记录（旧页面收到 kicked 后不会再请求）。 */
const KICKED_PAGE_TTL_MS = 2 * 60_000;
const kickedPages = new Map<string, number>();

/** 踢出某个 IP 的全部在线会话（返回移除的会话数），并记录被踢标签页的 page 令牌 */
export function kickViewersByIp(ip: string): number {
  prune();
  const now = Date.now();
  let n = 0;
  for (const [id, v] of viewers) {
    if (v.ip !== ip) continue;
    for (const t of v.tabs.values()) {
      if (t.page) kickedPages.set(t.page, now + KICKED_PAGE_TTL_MS);
    }
    viewers.delete(id);
    n += 1;
  }
  return n;
}

/** 该页面令牌是否属于已被踢出的旧页面（heartbeat 时检查；刷新后的新页面不命中，立刻可重新加入） */
export function isKickedPage(page: string | null | undefined): boolean {
  if (!page) return false;
  const until = kickedPages.get(page);
  if (until === undefined) return false;
  if (Date.now() < until) return true;
  kickedPages.delete(page);
  return false;
}

/** 当前在线访问者明细（按 IP 聚合：tabs = 该 IP 所有浏览器会话的活跃标签页数，sessions = 浏览器会话数） */
export function viewerList(): { ip: string; tabs: number; sessions: number }[] {
  prune();
  const byIp = new Map<string, { ip: string; tabs: number; sessions: number }>();
  for (const v of viewers.values()) {
    const cur = byIp.get(v.ip);
    if (cur) {
      cur.tabs += v.tabs.size;
      cur.sessions += 1;
    } else {
      byIp.set(v.ip, { ip: v.ip, tabs: v.tabs.size, sessions: 1 });
    }
  }
  return [...byIp.values()];
}

/** 当前在线远程会话的来源 IP 列表（去重，保持加入顺序）：供顶栏共享徽标悬浮展示 */
export function viewerIps(): string[] {
  return viewerList().map((v) => v.ip);
}

/** 加入（或复用同一浏览器的会话）。满员返回 full；joined 表示这次是**新**会话（用于通知本机）。
 *  tabId/pageId 可选（老客户端/脚本不带时只按浏览器会话工作）：同浏览器新开标签页复用 viewer，
 *  只把该标签页加入 tabs，不重复通知本机。 */
export function joinViewer(
  viewerId: string,
  ip: string,
  cfg: ShareConfig,
  tabId?: string | null,
  pageId?: string | null,
): { ok: boolean; full: boolean; joined: boolean } {
  prune();
  const now = Date.now();
  const existing = viewers.get(viewerId);
  if (existing) {
    existing.lastSeen = now;
    existing.ip = ip;
    if (tabId) touchTab(existing, tabId, pageId ?? null, now, true);
    return { ok: true, full: false, joined: false };
  }
  if (cfg.maxViewers > 0 && viewers.size >= cfg.maxViewers) return { ok: false, full: true, joined: false };
  const v: Viewer = { lastSeen: now, ip, tabs: new Map() };
  if (tabId) touchTab(v, tabId, pageId ?? null, now, true);
  viewers.set(viewerId, v);
  return { ok: true, full: false, joined: true };
}

/** 心跳/普通请求续期：会话已因超时被剔除时返回 false，前端据此重新 join。
 *  带 tabId 时顺带续期该标签页（不覆盖已记录的页面加载令牌）。 */
export function touchViewer(
  viewerId: string | null,
  tabId?: string | null,
  pageId?: string | null,
): boolean {
  if (!viewerId) return false;
  const v = viewers.get(viewerId);
  if (!v) return false;
  const now = Date.now();
  v.lastSeen = now;
  if (tabId) touchTab(v, tabId, pageId ?? null, now, false);
  return true;
}

/** 标签页离开：返回该会话最后记录的 IP（会话真正释放时），否则 null（其它标签页仍在，仅移除当前页）。
 *  不带 tabId（老客户端）保持原语义：直接释放整个浏览器会话。 */
export function leaveViewer(
  viewerId: string | null,
  tabId?: string | null,
  pageId?: string | null,
): string | null {
  if (!viewerId) return null;
  const v = viewers.get(viewerId);
  if (!v) return null;
  const now = Date.now();
  pruneTabs(v, now);
  if (tabId) {
    const hit = v.tabs.get(tabId);
    // 页面刷新时旧文档的 leave 可能晚于新文档的 join 到达：page 已换新 → 忽略这条迟到的离开
    if (hit && pageId && hit.page && hit.page !== pageId) return null;
    v.tabs.delete(tabId);
    // 同浏览器还有其他活着的标签页：会话、名额、在线通知都保留
    if (v.tabs.size > 0) return null;
  }
  viewers.delete(viewerId);
  return v.ip;
}

/** 本机通知事件队列：远程有人加入时记录，本机前端轮询后写入「铃铛」通知 */
const events: ShareEvent[] = [];
let seq = 0;

/** 远程新会话加入：记一条事件（同浏览器刷新/心跳重连不重复通知） */
export function notifyJoin(ip: string, cfg: ShareConfig): void {
  events.push({ id: ++seq, type: 'join', ip, viewers: viewerCount(), max: cfg.maxViewers, at: Date.now() });
  if (events.length > 50) events.shift();
}

/** 远程主动离开（关闭页面/退出）：记一条事件，带上离开后的在线人数 */
export function notifyLeave(ip: string, cfg: ShareConfig): void {
  events.push({ id: ++seq, type: 'leave', ip, viewers: viewerCount(), max: cfg.maxViewers, at: Date.now() });
  if (events.length > 50) events.shift();
}

/** 本机轮询：取 since 之后的事件 + 最新游标 */
export function shareEventsSince(since: number): { events: ShareEvent[]; lastId: number } {
  return { events: events.filter((e) => e.id > since), lastId: seq };
}

/** 测试用：清空会话 */
export function resetViewers(): void {
  viewers.clear();
  kickedPages.clear();
}
