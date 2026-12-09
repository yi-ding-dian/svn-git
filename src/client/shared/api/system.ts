/** 系统资源状态（远程访问顶栏 CPU / 内存显示）。 */
import { api } from './core.js';
import type { SystemStats } from '../../../shared/system.js';

export const getSystem = {
  /** 应用所在环境的 CPU / 内存实时快照（需已加入共享会话） */
  systemStats: () => api<SystemStats>('/api/system/stats'),
};
