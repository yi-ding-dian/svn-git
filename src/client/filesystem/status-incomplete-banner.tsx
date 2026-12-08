/** 「完整扫描」横幅：超大工作副本走浅扫描时，目录角标不含子目录内部变更，
 *  忽略标记也可能被跳过。本机用户可以主动触发一次完整扫描（范围=当前操作范围）：
 *  同步执行（确认框已提示可能短暂无响应），服务端缓存 5 分钟，写操作后自动失效。
 *  共享只读访客只看到提示，不提供按钮——后端对远程非 GET 同样拒绝。 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { post } from '../shared/api.js';
import { ConfirmModal } from '../ui/prompt.js';

export function StatusIncompleteBanner(props: {
  /** 当前操作范围（相对仓库根；空 = 仓库根） */
  scope: string;
  /** 共享只读访客：不提供扫描按钮 */
  readOnly: boolean;
  /** 扫描完成后刷新当前目录（强制重新加载，命中服务端完整缓存） */
  onDone: () => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [sec, setSec] = useState(0);
  /** 本次进入项目内不再提示（刷新/切目录仍显示；用户主动关掉才收起） */
  const [dismissed, setDismissed] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    },
    [],
  );

  if (dismissed) return null;

  const start = async () => {
    setConfirming(false);
    setScanning(true);
    setSec(0);
    timerRef.current = window.setInterval(() => setSec((s) => s + 1), 1000);
    try {
      const r = await post.statusFull();
      props.onToast(t('fs.incomplete.done', { n: r.count, sec: Math.max(1, Math.round(r.elapsedMs / 1000)) }));
      props.onDone();
    } catch (e) {
      props.onToast(t('fs.incomplete.failed', { msg: (e as Error).message }), true);
    } finally {
      setScanning(false);
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    }
  };

  return (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 10px',
          margin: '6px 0',
          borderRadius: 8,
          background: 'rgba(224,178,92,.15)',
          border: '1px solid rgba(224,178,92,.4)',
          fontSize: 12,
          flexShrink: 0,
        }}
      >
        <span style={{ flex: 1, minWidth: 0 }}>
          {props.readOnly
            ? t('fs.incomplete.remote')
            : scanning
              ? t('fs.incomplete.scanning', { sec })
              : t('fs.incomplete.hint')}
        </span>
        {!props.readOnly && !scanning && (
          <>
            <button className="mini" onClick={() => setConfirming(true)}>
              {t('fs.incomplete.scan')}
            </button>
            <button className="mini" onClick={() => setDismissed(true)} title={t('fs.incomplete.dismiss')}>
              ×
            </button>
          </>
        )}
      </div>
      {confirming && (
        <ConfirmModal
          title={t('fs.incomplete.confirmTitle')}
          message={t('fs.incomplete.confirmBody', { scope: props.scope || t('fs.repoRootDir') })}
          confirmLabel={t('fs.incomplete.confirmGo')}
          onConfirm={() => void start()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
