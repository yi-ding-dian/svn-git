/** 文件浏览会话与编辑草稿（localStorage）：
 *
 *  - sessions：切换项目时挂起的「刚才在看/编辑什么」（右侧悬浮胶囊），最多 10 个；
 *  - drafts：每个文件的未保存编辑内容，按「项目 + 文件」隔离，所有编辑自动保存；
 *  - active：当前预览的快照（切换项目前 capture，写入 sessions）；
 *  - pending：点胶囊后等待文件视图打开的目标（切项目重挂载时消费）。
 *
 *  只覆盖文件浏览预览（原文 / md 预览 / 编辑态）；diff、历史等视图不参与。
 */
import { getTabId } from './tab-context.js';

export interface FileSession {
  /** 文件现场（默认）还是目录书签：目录点胶囊直接进入该目录，不打开文件 */
  kind?: 'file' | 'dir';
  /** 项目根（工作副本路径） */
  root: string;
  type: 'svn' | 'git' | 'dir';
  /** 文件相对路径 */
  rel: string;
  /** 文件名（胶囊显示用） */
  name: string;
  /** 条目状态码（''=干净；'?'=未版本化；'I'=忽略 等）：恢复预览时带回去，
   *  否则未版本化文件会被当成干净文件（显示「追溯」等不该有的操作） */
  code?: string;
  mode: 'raw' | 'md' | 'html' | 'editing';
  /** 编辑/预览是否有未保存的草稿 */
  dirty?: boolean;
  /** 编辑光标所在行（1-based）；预览态用作跳转行 */
  line?: number;
  /** 预览容器的滚动位置（文本/Word 为外层 .diff；Excel 为表格内 .xlsx-scroll 的纵向滚动） */
  scrollTop?: number;
  /** 办公文档阅读位置：PDF 当前页码（1-based）；Word/Excel 用 scrollTop，Excel 另用 scrollLeft */
  page?: number;
  /** 办公文档横向滚动位置（Excel 表格内 .xlsx-scroll） */
  scrollLeft?: number;
  /** 音视频播放现场：已看到的时间（秒）与总时长（秒）——胶囊显示进度、点胶囊跳回该位置 */
  time?: number;
  duration?: number;
  /** 离开预览时是否正在播放：点胶囊恢复时按此状态继续播放或停在进度处 */
  playing?: boolean;
  /** 音量（0~1）/ 静音 / 倍速：媒体恢复时一并还原 */
  volume?: number;
  muted?: boolean;
  rate?: number;
  /** 打开即进入全屏浏览/编辑（对比视图的「全屏」复用文件预览全屏） */
  full?: boolean;
  /** 从对比视图进入：退出全屏时返回对比视图（而不是留在文件预览） */
  fromDiff?: boolean;
  /** 读工作区版本（对比视图全屏看的是工作区内容，不是 HEAD） */
  worktree?: boolean;
  /** 挂起时间（排序/淘汰最旧用） */
  ts: number;
}

/** 媒体播放现场：播放器上报的状态 / 恢复时读取的字段（进度 + 播放状态 + 音量/静音/倍速） */
export interface MediaState {
  time: number;
  duration: number;
  playing: boolean;
  volume: number;
  muted: boolean;
  rate: number;
}
export type MediaRestore = Partial<MediaState>;

const SESS_KEY = 'svngit-file-sessions';
const DRAFT_PREFIX = 'svngit-file-draft:';
const MAX_SESSIONS = 10;
/** 草稿上限：localStorage 只有几 MB，超大文件（接近 InlineEditor 的编辑上限）不存 */
const MAX_DRAFT_CHARS = 1_000_000;

let sessions: FileSession[] | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

function isSession(v: unknown): v is FileSession {
  const s = v as Partial<FileSession> | null;
  return (
    !!s &&
    typeof s.root === 'string' &&
    typeof s.rel === 'string' &&
    typeof s.name === 'string' &&
    (s.mode === 'raw' || s.mode === 'md' || s.mode === 'html' || s.mode === 'editing') &&
    typeof s.ts === 'number'
  );
}

/** 订阅会话列表（悬浮胶囊用）：add/remove 后触发重渲染 */
export function subscribeSessions(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getSessions(): FileSession[] {
  if (sessions) return sessions;
  try {
    const raw = JSON.parse(localStorage.getItem(SESS_KEY) ?? '[]') as unknown;
    sessions = Array.isArray(raw) ? raw.filter(isSession) : [];
  } catch {
    sessions = [];
  }
  return sessions;
}

/** 挂起一个会话：同项目同文件只保留最新，最多 10 个（超出淘汰最旧） */
export function addSession(s: FileSession): void {
  const rest = getSessions().filter((x) => !(x.root === s.root && x.rel === s.rel));
  sessions = [s, ...rest].slice(0, MAX_SESSIONS);
  try {
    localStorage.setItem(SESS_KEY, JSON.stringify(sessions));
  } catch {
    /* 存储满/隐私模式：本次会话内仍生效 */
  }
  emit();
}

/** 删除会话（草稿按产品约定保留，下次打开文件仍可恢复） */
export function removeSession(root: string, rel: string): void {
  const next = getSessions().filter((x) => !(x.root === root && x.rel === rel));
  if (next.length === getSessions().length) return;
  sessions = next;
  try {
    localStorage.setItem(SESS_KEY, JSON.stringify(sessions));
  } catch {
    /* 同上 */
  }
  emit();
}

/** 草稿 key：JSON 编码避免 root/rel 里的分隔符撞车 */
const draftKey = (root: string, rel: string) => `${DRAFT_PREFIX}${JSON.stringify([root, rel])}`;

export function loadFileDraft(root: string, rel: string): string | null {
  try {
    return localStorage.getItem(draftKey(root, rel));
  } catch {
    return null;
  }
}

/** 草稿增删事件：文件列表据此刷新"未保存"标记（同页面 localStorage 不触发 storage 事件，需自己发） */
export const DRAFT_CHANGED_EVENT = 'svngit-draft-changed';

export function saveFileDraft(root: string, rel: string, text: string): void {
  if (text.length > MAX_DRAFT_CHARS) return; // 超大文件不占本地存储（编辑本身也有限制）
  try {
    localStorage.setItem(draftKey(root, rel), text);
  } catch {
    /* 存储满/隐私模式：草稿静默失效 */
  }
  window.dispatchEvent(new CustomEvent(DRAFT_CHANGED_EVENT));
}

export function clearFileDraft(root: string, rel: string): void {
  try {
    localStorage.removeItem(draftKey(root, rel));
  } catch {
    /* 同上 */
  }
  window.dispatchEvent(new CustomEvent(DRAFT_CHANGED_EVENT));
}

/** 当前项目下有未保存草稿的文件（相对仓库根）。
 *  只读 localStorage 的 key（不取值）：草稿正文可能接近 1MB，列表刷新时逐条读内容没必要；
 *  key 本身就是 JSON([root, rel])，解析即可定位到文件。 */
export function listDraftRels(root: string): Set<string> {
  const out = new Set<string>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith(DRAFT_PREFIX)) continue;
      try {
        const v = JSON.parse(k.slice(DRAFT_PREFIX.length)) as unknown;
        if (Array.isArray(v) && v[0] === root && typeof v[1] === 'string') out.add(v[1]);
      } catch {
        /* 坏 key（被截断/别的程序写的）：忽略 */
      }
    }
  } catch {
    /* 隐私模式读不了：不标 */
  }
  return out;
}

/** 把当前活动快照同步回已存在的同名胶囊会话（离开预览时更新胶囊里的阅读位置/模式）。
 *  只更新已有文件会话，不新建胶囊、不改 ts（胶囊排序不变）。 */
function syncSessionFromActive(s: FileSession): void {
  const list = getSessions();
  const idx = list.findIndex((x) => (x.kind ?? 'file') === 'file' && x.root === s.root && x.rel === s.rel);
  if (idx < 0) return;
  const prev = list[idx]!;
  const next: FileSession = {
    ...prev,
    code: s.code,
    mode: s.mode,
    dirty: s.dirty,
    line: s.line,
    scrollTop: s.scrollTop,
    // active 缺省字段（如 PDF 页码上报前）保留胶囊原值，避免把已记录的位置误清空
    ...(s.page != null ? { page: s.page } : null),
    ...(s.scrollLeft != null ? { scrollLeft: s.scrollLeft } : null),
    // 媒体播放现场：进度/播放状态/音量/倍速
    ...(s.time != null ? { time: s.time } : null),
    ...(s.duration != null ? { duration: s.duration } : null),
    ...(s.playing != null ? { playing: s.playing } : null),
    ...(s.volume != null ? { volume: s.volume } : null),
    ...(s.muted != null ? { muted: s.muted } : null),
    ...(s.rate != null ? { rate: s.rate } : null),
  };
  if (
    prev.code === next.code &&
    prev.mode === next.mode &&
    prev.dirty === next.dirty &&
    prev.line === next.line &&
    prev.scrollTop === next.scrollTop &&
    prev.page === next.page &&
    prev.scrollLeft === next.scrollLeft &&
    prev.time === next.time &&
    prev.duration === next.duration &&
    prev.playing === next.playing &&
    prev.volume === next.volume &&
    prev.muted === next.muted &&
    prev.rate === next.rate
  ) {
    return;
  }
  sessions = list.slice();
  sessions[idx] = next;
  try {
    localStorage.setItem(SESS_KEY, JSON.stringify(sessions));
  } catch {
    /* 存储满/隐私模式：本次会话内仍生效 */
  }
  emit();
}

/** 当前预览快照（PreviewPane 随状态更新；切换项目前由 capture 取走） */
let active: FileSession | null = null;
export function setActiveSession(s: FileSession | null): void {
  const prev = active;
  // 离开某个文件的预览（关闭 / 切到别的文件）时，把最新阅读位置同步回已存在的「稍后看」胶囊：
  // 否则胶囊仍是创建时的旧位置，切目录后再点胶囊会回到旧位置（用户实报）
  if (prev && (!s || prev.root !== s.root || prev.rel !== s.rel)) syncSessionFromActive(prev);
  active = s;
}
/** 局部更新活动快照（滚动位置等高频变化用，不触发渲染） */
export function patchActiveSession(patch: Partial<FileSession>): void {
  if (active) active = { ...active, ...patch };
}
export function captureActiveSession(): FileSession | null {
  if (!active) return null;
  // 文件列表的浏览位置由列表自己维护（saveListPos/loadListPos），会话只记录预览现场，不再带 listDir/listScroll
  return { ...active };
}

/** 文件列表的浏览位置（按项目根 + 标签页）：每个标签页各自记住停在哪个目录，
 *  同浏览器多个标签页互不干扰（切换项目/胶囊恢复时回到上次的目录与滚动） */
export interface ListPos {
  dir: string;
  scrollTop: number;
}

const listPosKey = (root: string, tab: string) => `svngit-fs-pos:${root}#${tab}`;
const legacyListPosKey = (root: string) => `svngit-fs-pos:${root}`;

export function loadListPos(root: string): ListPos | null {
  try {
    const key = listPosKey(root, getTabId());
    let raw = localStorage.getItem(key);
    if (raw == null) {
      // 升级兼容：旧版全局 key 只交给第一个读到它的标签页继承，之后各标签页独立
      const legacy = localStorage.getItem(legacyListPosKey(root));
      if (legacy != null) {
        localStorage.setItem(key, legacy);
        localStorage.removeItem(legacyListPosKey(root));
        raw = legacy;
      }
    }
    const v = JSON.parse(raw ?? 'null') as Partial<ListPos> | null;
    return v && typeof v.dir === 'string' && typeof v.scrollTop === 'number'
      ? { dir: v.dir, scrollTop: v.scrollTop }
      : null;
  } catch {
    return null;
  }
}

export function saveListPos(root: string, pos: ListPos): void {
  try {
    localStorage.setItem(listPosKey(root, getTabId()), JSON.stringify(pos));
  } catch {
    /* 隐私模式等：本次会话内仍生效 */
  }
}

/** 点胶囊后待打开的文件：FsView 重挂载时消费（只消费一次） */
let pending: FileSession | null = null;
export function setPendingSession(s: FileSession | null): void {
  pending = s;
}
export function takePendingSession(): FileSession | null {
  const p = pending;
  pending = null;
  return p;
}

/** 同项目内恢复：不切项目、不重挂载 FsView，直接由文件视图监听事件打开 */
export const OPEN_SESSION_EVENT = 'svngit-open-session';
export function openSessionInPlace(s: FileSession): void {
  window.dispatchEvent(new CustomEvent<FileSession>(OPEN_SESSION_EVENT, { detail: s }));
}

/** 「打开所在目录」：切到该项目并进入文件所在目录、选中文件（不打开预览） */
export interface PendingDir {
  root: string;
  /** 文件所在目录（相对仓库根；根目录为空串） */
  dir: string;
  /** 要选中的文件（相对仓库根） */
  selectRel?: string;
}

let pendingDir: PendingDir | null = null;
export function setPendingDir(d: PendingDir | null): void {
  pendingDir = d;
}
export function takePendingDir(): PendingDir | null {
  const d = pendingDir;
  pendingDir = null;
  return d;
}

/** 同项目内直接打开目录（不切项目、不重挂载） */
export const OPEN_DIR_EVENT = 'svngit-open-dir';
export function openDirInPlace(d: PendingDir): void {
  window.dispatchEvent(new CustomEvent<PendingDir>(OPEN_DIR_EVENT, { detail: d }));
}
