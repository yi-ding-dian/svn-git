/** SSH 终端会话状态（模块级）：最小化只隐藏窗口，组件保持挂载，SSH 连接不断。
 *
 *  与快速终端相同：关闭（×/断开）才卸载并结束 ssh2 连接；
 *  最小化后可在顶栏任务面板恢复。
 */
import { useSyncExternalStore } from 'react';

export interface SshSessionState {
  active: boolean;
  visible: boolean;
  /** 打开参数：仅在新建实例时生效 */
  dir?: string;
  command?: string;
  instance: number;
}

let state: SshSessionState = { active: false, visible: false, instance: 0 };
const listeners = new Set<() => void>();

function set(next: Partial<SshSessionState>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

/** 打开：已有实例（含最小化）只恢复显示；后台会话不会被新命令顶掉 */
export function openSshSession(opts?: { dir?: string; command?: string }): void {
  if (state.active) {
    set({ visible: true });
    return;
  }
  set({
    active: true,
    visible: true,
    dir: opts?.dir,
    command: opts?.command,
    instance: state.instance + 1,
  });
}

export function minimizeSshSession(): void {
  if (state.active) set({ visible: false });
}

export function showSshSession(): void {
  if (state.active) set({ visible: true });
}

/** 真关闭：组件卸载，WebSocket/SSH 连接随之结束 */
export function closeSshSession(): void {
  set({ active: false, visible: false, dir: undefined, command: undefined });
}

export function useSshSession(): SshSessionState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}
