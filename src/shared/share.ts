/** 共享访问配置与状态（server / client 共用类型）。
 *
 *  局域网共享的安全模型：
 *   - 本机（127.0.0.1 / ::1）：永远全权限，不占访问名额
 *   - 远程：先通过 IP 白名单（custom）或私网段（lan），再加入会话；远程一律只读
 *   - 人数按 IP 计：同一 IP 刷新/多标签复用同一个会话
 */

export type ShareMode = 'local' | 'lan' | 'custom';

export interface ShareConfig {
  /** local = 仅本机；lan = 局域网（自动放行私网段）；custom = 仅 allow 列表 */
  mode: ShareMode;
  /** 允许访问的 IP 或 CIDR 网段（仅 custom 模式使用） */
  allow: string[];
  /** 禁止访问的 IP 或 CIDR 网段（任意模式下生效，优先级最高；本机不受影响） */
  blocked?: string[];
  /** 远程同时访问人数上限；0 = 不限。默认 1 */
  maxViewers: number;
  /** 远程是否只读。当前产品只支持只读，保留字段便于以后扩展 */
  readOnly: boolean;
  /** 是否允许远程执行终端命令（默认 false）。
   *  ⚠ 高风险：终端是**不带护栏的任意命令**（shell 执行），打开等于把本机控制权交给白名单内的访问者。
   *  仅在「可写」模式下生效（只读模式仍拒绝）。 */
  allowRemoteTerminal: boolean;
}

export const DEFAULT_SHARE: ShareConfig = {
  mode: 'local',
  allow: [],
  blocked: [],
  // 本机不占名额；默认只允许 1 个远程访问者（按 IP 计）
  maxViewers: 1,
  readOnly: true,
  allowRemoteTerminal: false,
};

/** 本机通知事件：远程有人加入/离开时产生，本机前端轮询后写入「铃铛」通知 */
export interface ShareEvent {
  id: number;
  type: 'join' | 'leave';
  ip: string;
  viewers: number;
  max: number;
  at: number;
}

/** 当前访问者看到的共享状态（GET /api/share/access） */
export interface ShareAccess {
  /** 是否本机访问（本机永远全权限、不占名额） */
  local: boolean;
  /** 远程只读（本机恒 false） */
  readOnly: boolean;
  /** 是否允许远程执行终端命令（远程据此显示/隐藏终端入口；本机恒可用） */
  allowRemoteTerminal: boolean;
  /** 当前远程在线人数（不含本机） */
  viewers: number;
  /** 当前在线远程会话的来源 IP（去重；顶栏共享徽标悬浮显示） */
  viewerIps?: string[];
  /** 当前在线访问者明细（按 IP 聚合）：标签页数 / 会话数（本机管理面板用） */
  viewerList?: { ip: string; tabs: number; sessions: number }[];
  /** 已拉黑 IP / CIDR（仅本机返回；管理面板展示与解除） */
  blocked?: string[];
  /** 人数上限；0 = 不限 */
  max: number;
  mode: ShareMode;
}

/** 共享配置弹窗数据（GET /api/share，仅本机） */
export interface ShareSettings extends ShareAccess {
  config: ShareConfig;
  /** 本机可用的局域网访问地址（http://ip:port） */
  addresses: string[];
  /** 当前监听端口 */
  port: number;
}
