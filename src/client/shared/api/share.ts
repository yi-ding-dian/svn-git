/** 局域网共享（本机配置 / 加入会话）相关 API。 */
import { api, json } from './core.js';
import type { ShareAccess, ShareConfig, ShareEvent, ShareSettings } from '../../../shared/share.js';

export const getShare = {
  /** 共享配置（仅本机调用） */
  share: () => api<ShareSettings>('/api/share'),
  /** 当前访问者状态（本机/远程、只读、在线人数） */
  shareAccess: () => api<ShareAccess>('/api/share/access'),
  /** 本机：远程加入事件（共享通知） */
  shareEvents: (since: number) =>
    api<{ events: ShareEvent[]; lastId: number }>(`/api/share/events?since=${since}`),
};

export const postShare = {
  /** 保存共享配置（仅本机）。password：不传 = 保持不变；'' = 清除；非空 = 设置/修改访问密码 */
  shareSave: (config: Omit<ShareConfig, 'passwordHash'> & { password?: string }) =>
    api<{ ok: boolean; config: ShareConfig; hasPassword?: boolean }>('/api/share', json(config)),
  /** 保存后重启服务（仅本机） */
  shareRestart: () => api<{ ok: boolean }>('/api/share/restart', json({})),
  /** 加入共享会话：满员 ok=false/full=true；需密码 needPassword=true；被踢冷却 kicked=true */
  shareJoin: (password?: string, signal?: AbortSignal) =>
    api<
      {
        ok: boolean;
        full?: boolean;
        kicked?: boolean;
        needPassword?: boolean;
        passwordError?: 'wrong';
        attemptsLeft?: number;
        lockedSeconds?: number;
      } & ShareAccess
    >('/api/share/join', json(password !== undefined ? { password } : {}, signal)),
  /** 心跳：会话过期且共享设了访问密码时返回 needPassword（不自动重连）；ok=false 表示已满 */
  shareHeartbeat: () =>
    api<{ ok: boolean; full?: boolean; kicked?: boolean; needPassword?: boolean } & ShareAccess>(
      '/api/share/heartbeat',
      json({}),
    ),
  /** 踢出指定 IP 的全部在线会话（仅本机；1 分钟冷却内禁止重新加入） */
  shareKick: (ip: string) => api<{ ok: boolean; kicked?: number }>('/api/share/kick', json({ ip })),
  /** 拉黑指定 IP：立即踢出并禁止再次访问（仅本机） */
  shareBlock: (ip: string) => api<{ ok: boolean }>('/api/share/block', json({ ip })),
  /** 解除拉黑（仅本机） */
  shareUnblock: (ip: string) => api<{ ok: boolean }>('/api/share/unblock', json({ ip })),
};
