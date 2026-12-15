/** SSH 终端会话（模块级多会话 store）：支持多开，最小化只隐藏窗口（组件保持挂载、SSH 连接不断）。
 *
 *  每个浏览器页面各有一份（模块级 store 只在当前页面内），多人共享访问时互不影响；
 *  每个会话各自一条 WebSocket + 服务端独立 ssh2 连接。
 *
 *  - 「右键 SSH 终端」/ 窗口里的「+」= 新建一个会话（每次新开）
 *  - 「最小化 −」= visible 置 false（窗口收起、连接保持），由右下角胶囊恢复
 *  - 「关闭 ✕」= 从列表移除 → 组件卸载 → WebSocket 关闭、SSH 断开 */
import { useSyncExternalStore } from 'react';
import { nextTerminalIdentity, releaseTerminalIdentity, type TerminalRunStatus } from '../shared/terminal-sessions.js';

export interface SshSession {
  id: number;
  /** 显示名：默认「终端n」，可重命名 */
  title: string;
  /** 创建顺序（共用编号，胶囊按它排序） */
  order: number;
  /** 打开参数：仅新建时生效（新建时自动 cd 到的目录 / 预输入命令） */
  dir?: string;
  command?: string;
  /** 窗口是否可见；false = 最小化到胶囊（组件保持挂载，SSH 连接不断） */
  visible: boolean;
  status: TerminalRunStatus;
}

let sessions: SshSession[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function patch(id: number, p: Partial<SshSession>): void {
  let changed = false;
  sessions = sessions.map((s) => {
    if (s.id !== id) return s;
    changed = true;
    return { ...s, ...p };
  });
  if (changed) emit();
}

/** 新建一个 SSH 终端会话并返回 id（每次调用都新开一个） */
export function openSshSession(opts?: { dir?: string; command?: string }): number {
  const id = nextId++;
  const { title, order } = nextTerminalIdentity();
  sessions = [
    ...sessions,
    { id, title, order, dir: opts?.dir, command: opts?.command, visible: true, status: 'idle' },
  ];
  emit();
  return id;
}

/** 最小化：窗口隐藏，SSH 连接不断（胶囊可恢复） */
export function minimizeSshSession(id: number): void {
  patch(id, { visible: false });
}

/** 从胶囊恢复显示 */
export function showSshSession(id: number): void {
  patch(id, { visible: true });
}

/** 真关闭：从列表移除 → 组件卸载 → WebSocket/SSH 断开 */
export function closeSshSession(id: number): void {
  if (!sessions.some((s) => s.id === id)) return;
  sessions = sessions.filter((s) => s.id !== id);
  releaseTerminalIdentity();
  emit();
}

export function renameSshSession(id: number, title: string): void {
  const name = title.trim();
  if (name) patch(id, { title: name });
}

/** 组件上报运行状态（驱动胶囊颜色/外框） */
export function setSshSessionStatus(id: number, status: TerminalRunStatus): void {
  if (!sessions.some((s) => s.id === id)) return; // 会话已关闭：忽略
  if (sessions.find((s) => s.id === id)?.status === status) return;
  patch(id, { status });
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useSshSessions(): SshSession[] {
  return useSyncExternalStore(subscribe, () => sessions);
}

/** 本页内存记住的 SSH 登录凭据：连接成功一次后，同页面新建的 SSH 终端自动登录，不再输密码。
 *  **只放内存**：刷新/关闭页面即清；不写 localStorage、不落盘、不进日志。
 *  断开/关闭终端不清（除非刷新页面）；自动登录失败时清掉，回到登录表单。 */
let rememberedCredentials: { username: string; password: string } | null = null;

export function getRememberedSshCredentials(): { username: string; password: string } | null {
  return rememberedCredentials;
}

export function rememberSshCredentials(username: string, password: string): void {
  rememberedCredentials = { username, password };
}

export function clearRememberedSshCredentials(): void {
  rememberedCredentials = null;
}
