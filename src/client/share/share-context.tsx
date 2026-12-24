/** 共享访问状态（远程只读/在线人数）：由 ShareGuard 注入，顶栏等组件读取。
 *
 *  另有 ShareSessionContext：把「主动离开」动作传给深层组件（顶栏的离开按钮），
 *  与只读状态分开，避免把函数混进 ShareAccess 这种纯数据结构。 */
import React, { createContext, useContext } from 'react';
import type { ShareAccess } from '../../shared/share.js';

const ShareContext = createContext<ShareAccess | null>(null);

export function ShareProvider(props: { value: ShareAccess; children: React.ReactNode }) {
  return <ShareContext.Provider value={props.value}>{props.children}</ShareContext.Provider>;
}

/** 当前访问状态；未经过共享门禁（理论上不会）时返回 null */
export function useShareStatus(): ShareAccess | null {
  return useContext(ShareContext);
}

/** 共享会话动作：远程主动离开（释放名额、停止心跳、进入「已退出」页）；refresh 重新拉取访问状态 */
export interface ShareSession {
  leave: () => void;
  /** 重新拉取当前共享访问状态（本机在线管理操作后立即可见新列表，不等 10 秒心跳） */
  refresh: () => void;
}

const SessionContext = createContext<ShareSession | null>(null);

export function ShareSessionProvider(props: { value: ShareSession; children: React.ReactNode }) {
  return <SessionContext.Provider value={props.value}>{props.children}</SessionContext.Provider>;
}

/** 共享会话动作；本机/未加入时返回 null */
export function useShareSession(): ShareSession | null {
  return useContext(SessionContext);
}
