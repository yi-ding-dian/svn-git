/** 顶栏共享徽标（本机视角）：点击打开「在线访问者」管理面板。
 *
 *  面板功能（仅本机可见、后端接口也仅本机可调）：
 *   - 在线访问者（按 IP 聚合标签页数）：可「踢出」（断开该 IP 全部会话，1 分钟冷却内禁止重连）
 *     或「拉黑」（二次确认；立即踢出并写入黑名单，可在下方已拉黑列表解除）
 *   - 已拉黑 IP 列表：可「解除」
 *   - 操作成功后调用 ShareSession.refresh() 立即刷新在线列表，不等 10 秒心跳
 *  远程访客视角不走本组件（app-header 用只读 Tooltip 展示说明 + IP 列表，无管理操作）
 */
import React, { useState } from 'react';
import { post } from '../shared/api.js';
import { Tooltip } from '../ui/tooltip.js';
import { ConfirmModal } from '../ui/prompt.js';
import { IconKick, IconBlock, IconUnlock } from '../ui/icons.js';
import { useShareSession } from './share-context.js';
import { hostBadgeLabel, modeShortLabel, scopeNote } from './share-labels.js';
import { t } from '../../shared/i18n/index.js';
import type { ShareAccess } from '../../shared/share.js';

export function ShareOnlineBadge(props: { share: ShareAccess; onToast: (m: string, err?: boolean) => void }) {
  const session = useShareSession();
  const [panel, setPanel] = useState<{ top: number; right: number } | null>(null);
  /** 拉黑二次确认的 IP（null = 不弹确认） */
  const [confirmIp, setConfirmIp] = useState<string | null>(null);
  /** 正在执行的操作（防连点；值 = 操作+IP） */
  const [busy, setBusy] = useState<string | null>(null);

  const openPanel = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setPanel({ top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right) });
  };

  const act = async (ip: string, kind: 'kick' | 'block' | 'unblock') => {
    if (busy) return;
    setBusy(`${kind}:${ip}`);
    try {
      if (kind === 'kick') await post.shareKick(ip);
      else if (kind === 'block') await post.shareBlock(ip);
      else await post.shareUnblock(ip);
      props.onToast(
        t(kind === 'kick' ? 'share.kickedOk' : kind === 'block' ? 'share.blockedOk' : 'share.unblockedOk', { ip }),
      );
      session?.refresh(); // 立即刷新在线列表（不等 10 秒心跳）
    } catch (e) {
      props.onToast(t('share.opFail', { msg: (e as Error).message }), true);
    } finally {
      setBusy(null);
    }
  };

  const viewers =
    props.share.viewerList ?? (props.share.viewerIps ?? []).map((ip) => ({ ip, tabs: 0, sessions: 1 }));
  const blocked = props.share.blocked ?? [];
  const onlineText =
    props.share.max > 0 ? t('share.online', { n: props.share.viewers, max: props.share.max }) : t('share.unlimited');
  /** 远程权限（本机访问时 share.readOnly 恒 false，要看配置值 remoteReadOnly） */
  const remoteReadOnly = props.share.remoteReadOnly ?? props.share.readOnly;

  return (
    <>
      <button
        type="button"
        className="share-badge share-badge-btn"
        onClick={(e) => (panel ? setPanel(null) : openPanel(e))}
        aria-expanded={panel !== null}
      >
        {hostBadgeLabel(props.share.mode)}
        {props.share.max > 0 ? ` · ${onlineText}` : ''}
      </button>
      {panel && (
        <>
          <div
            className="share-panel-mask"
            onClick={() => setPanel(null)}
            onContextMenu={(e) => {
              e.preventDefault();
              setPanel(null);
            }}
          />
          <div
            className="share-panel"
            style={{ top: panel.top, right: panel.right }}
            role="dialog"
            aria-label={t('share.onlinePanelTitle')}
          >
            <div className="share-panel-head">
              <span className="share-panel-title">
                {t('share.onlinePanelTitle')} · {modeShortLabel(props.share.mode)}
              </span>
              <span className="grow" />
              <span className="dim small">{onlineText}</span>
            </div>
            <div className="share-panel-note dim small">{scopeNote(props.share.mode)}</div>
            <div className="share-panel-note dim small">
              {remoteReadOnly ? t('share.permNoteReadOnly') : t('share.permNoteReadWrite')}
            </div>
            <div className="share-panel-section-title dim small">{t('share.onlineIps')}</div>
            {viewers.length === 0 ? (
              <div className="share-panel-empty dim small">{t('share.noOnlineIps')}</div>
            ) : (
              <div className="share-panel-list">
                {viewers.map((v) => (
                  <div key={v.ip} className="share-viewer-row">
                    <span className="share-viewer-dot" />
                    <span className="mono share-viewer-ip">{v.ip}</span>
                    {v.tabs > 0 && <span className="dim small nowrap">{t('share.tabsCount', { n: v.tabs })}</span>}
                    <span className="grow" />
                    <Tooltip content={t('share.kickTip')}>
                      <button
                        className="mini share-act-btn"
                        disabled={busy !== null}
                        onClick={() => void act(v.ip, 'kick')}
                      >
                        <IconKick size={12} /> {t('share.kick')}
                      </button>
                    </Tooltip>
                    <Tooltip content={t('share.blockTip')}>
                      <button
                        className="mini share-act-btn danger"
                        disabled={busy !== null}
                        onClick={() => setConfirmIp(v.ip)}
                      >
                        <IconBlock size={12} /> {t('share.block')}
                      </button>
                    </Tooltip>
                  </div>
                ))}
              </div>
            )}
            {blocked.length > 0 && (
              <>
                <div className="share-panel-section-title share-blocked-title dim small">{t('share.blockedTitle')}</div>
                <div className="share-panel-list">
                  {blocked.map((ip) => (
                    <div key={ip} className="share-viewer-row">
                      <span className="share-viewer-dot blocked" />
                      <span className="mono share-viewer-ip">{ip}</span>
                      <span className="grow" />
                      <Tooltip content={t('share.unblockTip')}>
                        <button
                          className="mini share-act-btn"
                          disabled={busy !== null}
                          onClick={() => void act(ip, 'unblock')}
                        >
                          <IconUnlock size={12} /> {t('share.unblock')}
                        </button>
                      </Tooltip>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </>
      )}
      {confirmIp && (
        <ConfirmModal
          title={t('share.blockConfirmTitle')}
          message={t('share.blockConfirmMsg', { ip: confirmIp })}
          danger
          confirmLabel={t('share.block')}
          zIndex={320}
          onConfirm={() => {
            const ip = confirmIp;
            setConfirmIp(null);
            void act(ip, 'block');
          }}
          onCancel={() => setConfirmIp(null)}
        />
      )}
    </>
  );
}
