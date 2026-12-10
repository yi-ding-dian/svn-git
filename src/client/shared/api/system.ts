/** 系统资源状态（远程访问顶栏 CPU / 内存显示）。 */
import { api } from './core.js';
import type { SystemStats } from '../../../shared/system.js';
import type { ProcessSnapshot } from '../../../shared/process-stats.js';

export const getSystem = {
  /** 应用所在环境的 CPU / 内存实时快照（需已加入共享会话） */
  systemStats: () => api<SystemStats>('/api/system/stats'),
  /** 应用所在环境的进程排行（只读；浮层打开期间轮询） */
  systemProcesses: () => api<ProcessSnapshot>('/api/system/processes'),
};
