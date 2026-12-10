/** 「完整扫描」横幅：超大工作副本走浅扫描时，目录角标不含子目录内部变更，
 *  忽略标记也可能被跳过。本机用户可以主动触发一次完整扫描（范围=当前操作范围）。
 *
 *  扫描作为**后台任务**运行（顶栏任务面板可看进度/取消）：不再让页面同步等待，
 *  期间可以继续操作；完成/失败走统一的任务通知。服务端缓存 5 分钟，写操作后自动失效。
 *  共享只读访客只看到提示，不提供按钮——后端对远程非 GET 同样拒绝。 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { post } from '../shared/api.js';
import { startTask, hasRunningTask } from '../shared/tasks.js';
import { setStatusScanBusy } from '../shared/status-scan-busy.js';
import { launchMagicFlight } from '../animations/index.js';
import { ConfirmModal } from '../ui/prompt.js';

export function StatusIncompleteBanner(props: {
  /** 当前操作范围（相对仓库根；空 = 仓库根） */
  scope: string;
  /** 共享只读访客：不提供扫描按钮 */
  readOnly: boolean;
  /** 扫描完成后刷新当前目录（强制重新加载，命中服务端完整缓存） */
  onDone: () => void;
  /** 打开「打开项目」弹窗并定位到当前浏览目录（把子项目单独打开，状态更完整、扫描更快） */
  onPickSubproject?: () => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  /** 本次进入项目内不再提示（刷新/切目录仍显示；用户主动关掉才收起） */
  const [dismissed, setDismissed] = useState(false);
  /** 任务完成时组件可能已经卸载（切了项目）：只在还挂着时刷新目录 */
  const aliveRef = useRef(true);
  /** 「完整扫描」按钮：飞行线从这里飞向顶栏沙漏 */
  const scanBtnRef = useRef<HTMLButtonElement | null>(null);
  useEffect(
    () => () => {
      aliveRef.current = false;
    },
    [],
  );

  if (dismissed) return null;

  const start = () => {
    setConfirming(false);
    if (hasRunningTask('status-full')) {
      props.onToast(t('fs.incomplete.running'), true);
      return;
    }
    const scopeLabel = props.scope || t('fs.repoRootDir');
    // 先取按钮位置（收起横幅后 DOM 就没了），飞行线从按钮飞向顶栏沙漏
    const r = scanBtnRef.current?.getBoundingClientRect();
    setDismissed(true);
    // 扫描期间暂停其他自动轮询（远程探测等），减少同一工作副本的锁竞争
    setStatusScanBusy(true);
    startTask({
      kind: 'status-full',
      title: t('fs.incomplete.taskTitle', { scope: scopeLabel }),
      run: async (signal) => {
        try {
          const r = await post.statusFull(signal);
          if (aliveRef.current) props.onDone();
          return {
            ok: true,
            message: t('fs.incomplete.done', {
              n: r.count,
              sec: Math.max(1, Math.round(r.elapsedMs / 1000)),
            }),
            data: r,
          };
        } finally {
          setStatusScanBusy(false);
        }
      },
    });
    if (r) launchMagicFlight({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    props.onToast(t('fs.incomplete.background'));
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
          {props.readOnly ? t('fs.incomplete.remote') : t('fs.incomplete.hint')}
        </span>
        {!props.readOnly && (
          <>
            {props.onPickSubproject && (
              <button className="mini btn-accent" onClick={props.onPickSubproject}>
                {t('fs.incomplete.pickSubproject')}
              </button>
            )}
            <button ref={scanBtnRef} className="mini" onClick={() => setConfirming(true)}>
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
          onConfirm={start}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  );
}
