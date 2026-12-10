/** 完整扫描进行中的全局标志：扫描期间暂停其他自动轮询（远程探测等），减少同一工作副本的锁竞争。 */
import { useSyncExternalStore } from 'react';

let busy = false;
const listeners = new Set<() => void>();

export function setStatusScanBusy(value: boolean): void {
  if (busy === value) return;
  busy = value;
  for (const l of listeners) l();
}

/** 同步读取（给定时器/worker 用，避免依赖 React 渲染时机） */
export function isStatusScanBusy(): boolean {
  return busy;
}

export function useStatusScanBusy(): boolean {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => busy,
  );
}
