/** 终端会话状态（模块级）：让终端窗口"最小化不卸载"。
 *
 *  终端组件卸载会用 effect cleanup 中断正在跑的命令；因此：
 *  - 「最小化」只把 visible 置 false（组件保持挂载，fetch/子进程继续）
 *  - 「打开终端」在没有实例时新建（instance+1），已有实例时只恢复显示
 *  - 「关闭 ×」才 active=false，组件卸载并中断命令
 *
 *  每个浏览器页面各有一份（模块级 store 只在当前页面内），多人共享时互不影响。 */
import { useSyncExternalStore } from 'react';

export interface TerminalSessionState {
  /** 有活动终端实例（组件常驻挂载） */
  active: boolean;
  /** 窗口是否可见；false = 最小化到后台，命令继续运行 */
  visible: boolean;
  /** 打开参数：仅在新建实例时生效 */
  dir?: string;
  command?: string;
  /** 实例序号：新建时 +1，TerminalModal 以它为 key 重置内部状态 */
  instance: number;
}

let state: TerminalSessionState = { active: false, visible: false, instance: 0 };
const listeners = new Set<() => void>();

function set(next: Partial<TerminalSessionState>): void {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

/** 打开终端：无实例时新建；已有实例（含最小化）只恢复显示。
 *  **后台有命令在跑时忽略新的 dir/command**——不能为了执行新脚本顶掉正在跑的命令；
 *  用户可在恢复后的终端里手动执行。 */
export function openTerminal(opts?: { dir?: string; command?: string }): void {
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

/** 最小化：保持挂载与运行（由终端组件负责注册后台任务/飞行线） */
export function minimizeTerminal(): void {
  if (state.active) set({ visible: false });
}

/** 从任务面板恢复终端窗口 */
export function showTerminal(): void {
  if (state.active) set({ visible: true });
}

/** 真关闭：组件卸载（effect cleanup 会中断仍在跑的命令） */
export function closeTerminal(): void {
  set({ active: false, visible: false, dir: undefined, command: undefined });
}

export function useTerminalSession(): TerminalSessionState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}
