/** 共享访问会话：页面启动时加入会话，成功后每 10 秒心跳；满员时自动重试。
 *
 *  为什么按会话 Cookie 计数：同一浏览器刷新/多标签复用同一会话，不重复占名额；
 *  不同设备即使经 NAT / 端口转发（如 WSL portproxy）折叠成同一 IP，也能各自占位。
 *  关闭页面用 sendBeacon 通知服务端立即移除当前标签页（同浏览器其他标签页仍在线时保留会话/名额）；
 *  最后一个标签页离开或全部心跳超时（30 秒）才释放名额。
 *  访问密码：共享端设置密码后，新会话必须先在密码页输入正确密码；同一浏览器已持有有效会话
 *  时刷新免密复用；会话丢失后心跳返回 needPassword（不自动重连），回密码页重新验证。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { get, post } from '../shared/api.js';
import { shareLeaveUrl } from '../shared/tab-context.js';
import type { ShareAccess } from '../../shared/share.js';

export type ViewerState = 'checking' | 'ok' | 'full' | 'denied' | 'left' | 'kicked' | 'password';

/** 密码输入页的错误状态：密码错误（剩余尝试次数）或失败过多被锁定（剩余秒数） */
export type PasswordError =
  | { type: 'wrong'; attemptsLeft?: number }
  | { type: 'locked'; seconds: number };

/** 满员时的重试间隔：有人退出后自动进入，无需手动刷新 */
const RETRY_FULL_MS = 10_000;
/** 无法访问/服务重启中：稍快重试，恢复后自动进入 */
const RETRY_DENIED_MS = 5_000;
/** 心跳间隔（服务端 30 秒超时，留足容错） */
const HEARTBEAT_MS = 10_000;

function passwordErrorOf(r: {
  passwordError?: 'wrong';
  attemptsLeft?: number;
  lockedSeconds?: number;
}): PasswordError | null {
  if (r.lockedSeconds) return { type: 'locked', seconds: r.lockedSeconds };
  if (r.passwordError === 'wrong') return { type: 'wrong', attemptsLeft: r.attemptsLeft };
  return null;
}

export function useViewerSession(): {
  state: ViewerState;
  info: ShareAccess | null;
  /** 主动离开：释放名额、停止心跳，由 ShareGuard 切到「已退出」页 */
  leave: () => void;
  /** 重新拉取访问状态（本机在线管理操作后立即刷新列表） */
  refresh: () => void;
  /** 提交访问密码（密码保护页） */
  submitPassword: (password: string) => void;
  /** 密码页的错误/锁定提示 */
  pwdError: PasswordError | null;
} {
  const [state, setState] = useState<ViewerState>('checking');
  const [info, setInfo] = useState<ShareAccess | null>(null);
  const [pwdError, setPwdError] = useState<PasswordError | null>(null);
  const aliveRef = useRef(true);
  const timerRef = useRef<number | null>(null);
  const hbRef = useRef<number | null>(null);
  /** effect 内定义的重试/心跳动作（提交密码成功后要启动心跳） */
  const actionsRef = useRef<{ startHeartbeat?: () => void; scheduleJoin?: (ms: number) => void }>({});

  const clearTimers = useCallback(() => {
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    if (hbRef.current != null) window.clearInterval(hbRef.current);
    timerRef.current = null;
    hbRef.current = null;
  }, []);

  /** 主动离开：停止心跳后立即释放名额。**不在心跳里重新加入**——否则离开按钮等于没点。
   *  关闭标签页交给调用方尝试（浏览器只允许脚本关闭自己打开的窗口，关不掉就停在「已退出」页）。 */
  const leave = useCallback(() => {
    aliveRef.current = false;
    clearTimers();
    setState('left');
    navigator.sendBeacon(shareLeaveUrl());
  }, [clearTimers]);

  /** 重新拉取当前访问状态（本机操作踢出/拉黑后立刻更新在线列表，不等心跳） */
  const refresh = useCallback(() => {
    get
      .shareAccess()
      .then((r) => {
        if (aliveRef.current) setInfo(r);
      })
      .catch(() => {
        /* 失败静默：下一轮心跳会刷新 */
      });
  }, []);

  /** 密码页提交：带密码重新 join；成功则启动心跳进入主界面 */
  const submitPassword = useCallback(
    (password: string) => {
      post
        .shareJoin(password)
        .then((r) => {
          if (!aliveRef.current) return;
          setInfo(r);
          if (r.kicked) {
            setState('kicked');
            clearTimers();
            return;
          }
          if (r.needPassword) {
            setPwdError(passwordErrorOf(r));
            setState('password');
            return;
          }
          if (r.ok) {
            setPwdError(null);
            setState('ok');
            actionsRef.current.startHeartbeat?.();
            return;
          }
          if (r.full) {
            setState('full');
            actionsRef.current.scheduleJoin?.(RETRY_FULL_MS);
          }
        })
        .catch(() => {
          /* 网络不可达/服务重启中：留在密码页，用户可再试 */
        });
    },
    [clearTimers],
  );

  useEffect(() => {
    aliveRef.current = true;

    /** 加入成功后开始心跳；心跳返回满员说明会话被挤出（理论上不会），回到等待页 */
    const startHeartbeat = () => {
      if (hbRef.current != null) return;
      hbRef.current = window.setInterval(() => {
        post
          .shareHeartbeat()
          .then((r) => {
            if (!aliveRef.current) return;
            if (r.kicked) {
              // 被管理员踢出：停止心跳与自动重试（重新访问原地址可再次加入）
              setInfo(r);
              setState('kicked');
              clearTimers();
              return;
            }
            if (r.needPassword) {
              // 共享设了访问密码且会话已丢失：不自动重连，回密码页重新验证
              setInfo(r);
              setPwdError(null);
              setState('password');
              clearTimers();
              return;
            }
            if (r.ok) setInfo(r);
            else {
              setInfo(r);
              setState('full');
              clearTimers();
              scheduleJoin(RETRY_FULL_MS);
            }
          })
          .catch(() => {
            if (!aliveRef.current) return;
            // 服务暂时不可达（重启中/网络抖动）：停止心跳，走重新加入
            clearTimers();
            setState('denied');
            scheduleJoin(RETRY_DENIED_MS);
          });
      }, HEARTBEAT_MS);
    };

    const scheduleJoin = (ms: number) => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => void join(), ms);
    };

    const join = async () => {
      try {
        const r = await post.shareJoin();
        if (!aliveRef.current) return;
        setInfo(r);
        if (r.kicked) {
          setState('kicked');
          clearTimers();
          return;
        }
        if (r.needPassword) {
          setPwdError(passwordErrorOf(r));
          setState('password');
          return;
        }
        if (r.ok) {
          setPwdError(null);
          setState('ok');
          startHeartbeat();
        } else {
          setState('full');
          scheduleJoin(RETRY_FULL_MS);
        }
      } catch {
        if (!aliveRef.current) return;
        // IP 不在白名单 / 已被拉黑 / 服务刚重启 / 网络不可达：统一显示无法访问，并继续重试
        setState('denied');
        scheduleJoin(RETRY_DENIED_MS);
      }
    };

    actionsRef.current = { startHeartbeat, scheduleJoin };

    // 关闭页面立即释放名额（sendBeacon 在页面卸载时仍能发出）；带 tab/page 只移除当前标签页
    const beaconLeave = () => {
      navigator.sendBeacon(shareLeaveUrl());
    };
    window.addEventListener('pagehide', beaconLeave);
    void join();

    return () => {
      aliveRef.current = false;
      actionsRef.current = {};
      clearTimers();
      window.removeEventListener('pagehide', beaconLeave);
    };
  }, [clearTimers]);

  return { state, info, leave, refresh, submitPassword, pwdError };
}
