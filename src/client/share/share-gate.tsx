/** 共享访问门禁：远程页面先加入会话，成功后才挂载主界面。
 *
 *  - checking：什么都不渲染（避免主界面发起会被 403 的请求）
 *  - full：人数已满，显示等待页并自动重试
 *  - denied：IP 不在白名单 / 服务重启中，显示无法访问并自动重试
 *  - left：访问者主动离开（名额已释放），显示结束页；刷新或点按钮可重新进入
 *  - ok：注入访问状态，挂载主界面
 */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import type { ShareAccess } from '../../shared/share.js';
import { ShareProvider, ShareSessionProvider } from './share-context.js';
import { useViewerSession, type PasswordError, type ViewerState } from './use-viewer-session.js';

function GateFrame(props: {
  icon: string;
  title: string;
  message: string;
  note?: string;
  extra?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="share-gate">
      <div className="share-gate-card">
        <div className="share-gate-icon" aria-hidden>{props.icon}</div>
        <h2 className="share-gate-title">{props.title}</h2>
        <p className="share-gate-msg">{props.message}</p>
        {props.note && <p className="dim small">{props.note}</p>}
        {props.extra && <p className="dim small">{props.extra}</p>}
        {props.action && <div style={{ marginTop: 14 }}>{props.action}</div>}
      </div>
    </div>
  );
}

/** 被踢出后的页面：先尝试关闭当前标签页（浏览器通常只允许关闭脚本自己打开的窗口，多数会被忽略）；
 *  关不掉时留在无按钮的提示页——不自动重试，重新访问原地址（刷新/重开）才会生成新页面令牌并可立刻加入 */
function KickedGate() {
  React.useEffect(() => {
    try {
      window.close();
    } catch {
      /* 浏览器拒绝关闭：留在当前提示页 */
    }
  }, []);
  return (
    <GateFrame
      icon="⛔"
      title={t('share.kickedTitle')}
      message={t('share.kickedMsg')}
      note={t('share.kickedHint')}
    />
  );
}

/** 访问密码输入页：共享端设了访问密码时，新会话先输入密码才能进入；
 *  错误/锁定提示来自服务端（本 IP 连续 3 次失败锁 1 分钟、再错递增），锁定时按钮禁用并倒计时 */
function PasswordGate(props: { onSubmit: (pw: string) => void; err: PasswordError | null }) {
  const [pw, setPw] = React.useState('');
  const [lockLeft, setLockLeft] = React.useState(0);
  React.useEffect(() => {
    if (props.err?.type !== 'locked') {
      setLockLeft(0);
      return;
    }
    setLockLeft(props.err.seconds);
    const timer = window.setInterval(() => setLockLeft((v) => Math.max(0, v - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [props.err]);
  const locked = lockLeft > 0;
  return (
    <GateFrame
      icon="🔒"
      title={t('share.pwdTitle')}
      message={t('share.pwdMsg')}
      action={
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!pw || locked) return;
            props.onSubmit(pw);
          }}
          style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'center', minWidth: 260 }}
        >
          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            value={pw}
            disabled={locked}
            placeholder={t('share.pwdPlaceholder')}
            onChange={(e) => setPw(e.target.value)}
            style={{ width: 240 }}
          />
          <button className="primary" type="submit" disabled={!pw || locked}>
            {t('share.pwdSubmit')}
          </button>
          {props.err && (
            <div className="error small" style={{ textAlign: 'center' }}>
              {props.err.type === 'locked'
                ? t('share.pwdLocked', { sec: lockLeft || props.err.seconds })
                : t('share.pwdWrong', { n: props.err.attemptsLeft ?? 0 })}
            </div>
          )}
        </form>
      }
    />
  );
}

export function ShareGate(props: {
  state: ViewerState;
  info: ShareAccess | null;
  onSubmitPassword?: (pw: string) => void;
  pwdError?: PasswordError | null;
}) {
  if (props.state === 'full') {
    const info = props.info;
    const online = info
      ? info.max > 0
        ? t('share.online', { n: info.viewers, max: info.max })
        : t('share.unlimited')
      : undefined;
    return (
      <GateFrame
        icon="👥"
        title={t('share.fullTitle')}
        message={t('share.fullMsg')}
        note={t('share.fullRetry')}
        extra={online}
      />
    );
  }
  if (props.state === 'left') {
    return (
      <GateFrame
        icon="👋"
        title={t('share.leftTitle')}
        message={t('share.leftMsg')}
        note={t('share.leftHint')}
        action={
          <button className="primary" onClick={() => window.location.reload()}>
            {t('share.leftReenter')}
          </button>
        }
      />
    );
  }
  if (props.state === 'kicked') {
    return <KickedGate />;
  }
  if (props.state === 'password') {
    return <PasswordGate onSubmit={props.onSubmitPassword ?? (() => {})} err={props.pwdError ?? null} />;
  }
  if (props.state === 'denied') {
    return (
      <GateFrame
        icon="⛔"
        title={t('share.deniedTitle')}
        message={t('share.deniedMsg')}
        note={t('share.deniedRetry')}
      />
    );
  }
  // checking：静默等待，不挂载主界面
  return <div className="share-gate" />;
}

/** 挂载点：先过共享门禁，成功后把访问状态注入整棵树 */
export function ShareGuard(props: { children: React.ReactNode }) {
  const { state, info, leave, refresh, submitPassword, pwdError } = useViewerSession();
  if (state === 'ok' && info) {
    return (
      <ShareSessionProvider value={{ leave, refresh }}>
        <ShareProvider value={info}>{props.children}</ShareProvider>
      </ShareSessionProvider>
    );
  }
  return <ShareGate state={state} info={info} onSubmitPassword={submitPassword} pwdError={pwdError} />;
}
