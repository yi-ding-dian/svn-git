/** 顶栏进程排行浮层：应用所在环境的 CPU Top 20（只读，不提供结束进程）。
 *
 *  浮层打开期间每 2 秒轮询，关闭立即停止——服务端采样是按需触发的，
 *  没人看的时候不做任何 /proc 遍历。定位沿用 task-popover 的 fixed 贴边方式。
 */
import React, { useEffect, useState } from 'react';
import { get } from '../../shared/api.js';
import { t } from '../../../shared/i18n/index.js';
import type { ProcessSnapshot, ProcessStat } from '../../../shared/process-stats.js';
import { formatDuration } from '../../ui/task-progress-detail.js';

const POLL_MS = 2000;
/** 单个进程 CPU 达到这个水平（单核百分比）标红 */
const HIGH_CPU = 80;

function formatMemory(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`;
  if (mb >= 10) return `${Math.round(mb)} MB`;
  return `${mb.toFixed(1)} MB`;
}

/** 行 tooltip：完整命令行 + 用户 + 工作目录（列表里显示的是裁切版） */
function rowTip(p: ProcessStat): string {
  return [
    p.command,
    p.user ? t('shell.processes.user', { user: p.user }) : '',
    p.cwd ? t('shell.processes.cwd', { cwd: p.cwd }) : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function ProcessPopover(props: { x: number; y: number; onClose: () => void }) {
  const [snapshot, setSnapshot] = useState<ProcessSnapshot | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    const poll = () => {
      get
        .systemProcesses()
        .then((s) => {
          if (!alive) return;
          setSnapshot(s);
          setFailed(false);
        })
        .catch(() => {
          if (alive) setFailed(true);
        });
    };
    poll();
    const timer = window.setInterval(poll, POLL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const body = () => {
    if (failed && !snapshot) {
      return <div className="dim small" style={{ padding: 6 }}>{t('shell.processes.failed')}</div>;
    }
    if (!snapshot) {
      return <div className="dim small" style={{ padding: 6 }}>{t('shell.processes.loading')}</div>;
    }
    if (!snapshot.supported) {
      return <div className="dim small" style={{ padding: 6 }}>{t('shell.processes.unsupported')}</div>;
    }
    if (snapshot.processes.length === 0) {
      return <div className="dim small" style={{ padding: 6 }}>{t('shell.processes.empty')}</div>;
    }
    return (
      <>
        <div className="row dim small" style={{ padding: '0 6px 4px', gap: 8 }}>
          <span className="grow">{t('shell.processes.colProcess')}</span>
          <span style={{ minWidth: 52, textAlign: 'right' }} title={t('shell.processes.cpuTip')}>
            {t('shell.processes.colCpu')}
          </span>
          <span style={{ minWidth: 62, textAlign: 'right' }}>{t('shell.processes.colMemory')}</span>
          <span style={{ minWidth: 52, textAlign: 'right' }}>{t('shell.processes.colElapsed')}</span>
        </div>
        {snapshot.processes.map((p) => (
          <div key={p.pid} title={rowTip(p)} style={{ padding: '5px 6px', borderRadius: 6 }}>
            <div className="row" style={{ gap: 8 }}>
              <span
                style={{
                  flex: 1,
                  minWidth: 0,
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                  whiteSpace: 'nowrap',
                }}
              >
                {p.name}
                <span className="dim small" style={{ marginLeft: 6 }}>
                  PID {p.pid}
                </span>
                {p.fromTerminal && (
                  <span
                    style={{
                      marginLeft: 6,
                      padding: '0 6px',
                      borderRadius: 999,
                      border: '1px solid var(--accent)',
                      color: 'var(--accent)',
                      fontSize: 10,
                    }}
                  >
                    {t('shell.processes.fromTerminal')}
                  </span>
                )}
              </span>
              <span
                title={t('shell.processes.cpuValue', {
                  p: p.cpu.toFixed(1),
                  cores: (p.cpu / 100).toFixed(1),
                  total: (p.cpu / snapshot.cores).toFixed(1),
                })}
                style={{
                  minWidth: 52,
                  textAlign: 'right',
                  fontVariantNumeric: 'tabular-nums',
                  color: p.cpu >= HIGH_CPU ? 'var(--err)' : undefined,
                }}
              >
                {p.cpu.toFixed(1)}%
              </span>
              <span className="dim" style={{ minWidth: 62, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {formatMemory(p.memory)}
              </span>
              <span className="dim" style={{ minWidth: 52, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {formatDuration(p.elapsed * 1000)}
              </span>
            </div>
            <div
              className="dim small"
              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              {p.command}
            </div>
          </div>
        ))}
      </>
    );
  };

  return (
    <>
      {/* 透明遮罩：点击面板外任意位置关闭 */}
      <div style={{ position: 'fixed', inset: 0, zIndex: 299 }} onClick={props.onClose} />
      <div
        className="ctx-menu"
        style={{
          position: 'fixed',
          right: Math.max(8, window.innerWidth - props.x),
          top: props.y,
          width: 480,
          maxWidth: 'calc(100vw - 16px)',
          maxHeight: '65vh',
          overflow: 'auto',
          padding: 8,
        }}
      >
        <div className="row" style={{ gap: 8, padding: '2px 6px 6px' }}>
          <strong>{t('shell.processes.title')}</strong>
          <span className="grow" />
          <span className="dim small">{t('shell.processes.note')}</span>
        </div>
        {body()}
      </div>
    </>
  );
}
