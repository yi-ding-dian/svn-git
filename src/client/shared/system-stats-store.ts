/** 系统资源轮询共享 store：远程顶栏胶囊与 CPU 高负载横幅共用一份数据。
 *
 *  首次订阅才启动请求（未进入主界面 / 共享门禁等待页不发请求），最后一个订阅者离开后停止；
 *  页面隐藏时跳过轮询，切回来立即补一次。请求失败保留上一份数据，下一轮再试。
 */
import { useEffect, useState } from 'react';
import { get } from './api.js';
import type { SystemStats } from '../../shared/system.js';

const POLL_MS = 3000;

let current: SystemStats | null = null;
let timer: number | null = null;
let visibilityHandler: (() => void) | null = null;
let listenerCount = 0;
const listeners = new Set<(s: SystemStats | null) => void>();

function emit(): void {
  for (const fn of listeners) fn(current);
}

function poll(): void {
  if (document.hidden) return;
  get
    .systemStats()
    .then((s) => {
      current = s;
      emit();
    })
    .catch(() => {
      /* 服务重启 / 会话过期：保留上一份数据，下一轮再试 */
    });
}

function start(): void {
  if (timer != null) return;
  poll();
  timer = window.setInterval(poll, POLL_MS);
  visibilityHandler = () => {
    if (!document.hidden) poll();
  };
  document.addEventListener('visibilitychange', visibilityHandler);
}

function stop(): void {
  if (timer != null) window.clearInterval(timer);
  timer = null;
  if (visibilityHandler) document.removeEventListener('visibilitychange', visibilityHandler);
  visibilityHandler = null;
}

/** 订阅系统资源快照；组件卸载自动退订 */
export function useSystemStats(): SystemStats | null {
  const [stats, setStats] = useState<SystemStats | null>(current);
  useEffect(() => {
    listenerCount += 1;
    const update = (s: SystemStats | null) => setStats(s);
    listeners.add(update);
    start();
    setStats(current);
    return () => {
      listeners.delete(update);
      listenerCount -= 1;
      if (listenerCount === 0) stop();
    };
  }, []);
  return stats;
}
