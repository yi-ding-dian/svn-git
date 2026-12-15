/** 快速命令终端会话（模块级多会话 store）：支持多开，最小化只隐藏窗口（组件保持挂载、命令继续跑）。
 *
 *  每个浏览器页面各有一份（模块级 store 只在当前页面内），多人共享访问时互不影响。
 *
 *  - 「终端」/ 窗口里的「+」= 新建一个会话（每次新开）
 *  - 「最小化 −」= visible 置 false（窗口收起、命令继续），由右下角胶囊恢复
 *  - 「关闭 ✕」= 从列表移除 → 组件卸载 → 流式请求中断、命令结束 */
import { useSyncExternalStore } from 'react';
import { nextTerminalIdentity, releaseTerminalIdentity, type TerminalRunStatus } from '../shared/terminal-sessions.js';

export interface TerminalSession {
  id: number;
  /** 显示名：默认「终端n」，可重命名 */
  title: string;
  /** 创建顺序（共用编号，胶囊按它排序） */
  order: number;
  /** 打开参数：仅新建时生效 */
  dir?: string;
  command?: string;
  /** 窗口是否可见；false = 最小化到胶囊（组件保持挂载，命令继续运行） */
  visible: boolean;
  status: TerminalRunStatus;
}

let sessions: TerminalSession[] = [];
let nextId = 1;
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

function patch(id: number, p: Partial<TerminalSession>): void {
  let changed = false;
  sessions = sessions.map((s) => {
    if (s.id !== id) return s;
    changed = true;
    return { ...s, ...p };
  });
  if (changed) emit();
}

/** 新建一个快速命令终端会话并返回 id（每次调用都新开一个） */
export function openTerminal(opts?: { dir?: string; command?: string }): number {
  const id = nextId++;
  const { title, order } = nextTerminalIdentity();
  sessions = [
    ...sessions,
    { id, title, order, dir: opts?.dir, command: opts?.command, visible: true, status: 'idle' },
  ];
  emit();
  return id;
}

/** 最小化：窗口隐藏，命令继续运行（胶囊可恢复） */
export function minimizeTerminal(id: number): void {
  patch(id, { visible: false });
}

/** 从胶囊恢复显示 */
export function showTerminal(id: number): void {
  patch(id, { visible: true });
}

/** 真关闭：从列表移除 → 组件卸载（effect cleanup 中断仍在跑的命令） */
export function closeTerminal(id: number): void {
  if (!sessions.some((s) => s.id === id)) return;
  sessions = sessions.filter((s) => s.id !== id);
  releaseTerminalIdentity();
  emit();
}

export function renameTerminal(id: number, title: string): void {
  const name = title.trim();
  if (name) patch(id, { title: name });
}

/** 组件上报运行状态（驱动胶囊颜色/外框） */
export function setTerminalStatus(id: number, status: TerminalRunStatus): void {
  if (!sessions.some((s) => s.id === id)) return;
  if (sessions.find((s) => s.id === id)?.status === status) return;
  patch(id, { status });
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useTerminalSessions(): TerminalSession[] {
  return useSyncExternalStore(subscribe, () => sessions);
}
