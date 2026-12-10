/** 顶栏：应用所在环境的 CPU / 内存实时状态。
 *
 *  本机：简洁版「CPU 23% · 内存 69%」，悬停看完整详情；
 *  远程：额外显示 CPU 短型号与内存用量，方便判断共享环境是否吃紧。
 *  数据来自共享轮询 store（3 秒一次），与 CPU 高负载横幅共用，不会重复请求。
 */
import React, { useRef, useState } from 'react';
import { useShareStatus } from '../../share/share-context.js';
import { useSystemStats } from '../../shared/system-stats-store.js';
import { Tooltip } from '../../ui/tooltip.js';
import { t } from '../../../shared/i18n/index.js';
import { ProcessPopover } from './process-popover.js';

/** 超过这个百分比标红 */
const HIGH_PERCENT = 80;

function formatGb(bytes: number): string {
  const gb = bytes / 1024 / 1024 / 1024;
  return `${gb >= 10 ? gb.toFixed(1) : gb.toFixed(2)} GB`;
}

/** 实时速率：紧凑写法（1.2M/s / 320K/s），给两行小字用；悬停明细同口径 */
function formatRate(bytesPerSec: number): string {
  const v = Math.max(0, bytesPerSec);
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(1)}G/s`;
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1)}M/s`;
  if (v >= 1024) return `${Math.round(v / 1024)}K/s`;
  return `${Math.round(v)}B/s`;
}

/** 累计流量：KB / MB / GB */
function formatBytes(bytes: number): string {
  const mb = bytes / 1024 / 1024;
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** 顶栏只放短型号：Intel 取 i7-10700 / AMD 取 Ryzen 7 5800X，其余去掉 (R)(TM)/频率 */
function shortCpuModel(model: string): string {
  const intel = model.match(/\bi[3579]-\d{4,5}[A-Z]{0,2}\b/i);
  if (intel) return intel[0];
  const ryzen = model.match(/\bRyzen\s+\d\s+\d{4}[A-Z]{0,2}\b/i);
  if (ryzen) return ryzen[0];
  return model
    .replace(/\((R|TM)\)/gi, '')
    .replace(/\s+CPU\s+@.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function SystemStats() {
  const share = useShareStatus();
  const stats = useSystemStats();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [popover, setPopover] = useState<{ x: number; y: number } | null>(null);

  if (!stats) return null;

  const local = share?.local ?? true;
  const cpuHigh = stats.cpu >= HIGH_PERCENT;
  const memHigh = stats.memory.percent >= HIGH_PERCENT;
  const model = shortCpuModel(stats.cpuModel ?? '');
  /** 悬浮提示：按类别分行（型号/核数、负载、内存、口径、网络、网卡、操作提示） */
  const tipLines: string[] = [
    [
      stats.cpuModel ? t('shell.sysStats.tipModel', { model: stats.cpuModel }) : '',
      t('shell.sysStats.tipCpu', { cores: stats.cores }),
    ]
      .filter(Boolean)
      .join(' · '),
  ];
  if (stats.loadSupported) {
    tipLines.push(
      t('shell.sysStats.tipLoad', {
        a: stats.load[0].toFixed(2),
        b: stats.load[1].toFixed(2),
        c: stats.load[2].toFixed(2),
      }),
    );
  }
  tipLines.push(
    t('shell.sysStats.tipMem', {
      used: formatGb(stats.memory.used),
      total: formatGb(stats.memory.total),
    }),
  );
  tipLines.push(stats.wsl ? t('shell.sysStats.noteWsl') : t('shell.sysStats.noteHost'));
  if (stats.network) {
    tipLines.push(
      t('shell.sysStats.netTipRate', {
        rx: formatRate(stats.network.rx),
        tx: formatRate(stats.network.tx),
      }),
    );
    tipLines.push(
      t('shell.sysStats.netTipTotal', {
        rx: formatBytes(stats.network.rxTotal),
        tx: formatBytes(stats.network.txTotal),
      }),
    );
    for (const n of stats.network.interfaces) {
      tipLines.push(
        t('shell.sysStats.netTipIface', {
          name: n.name,
          rx: formatRate(n.rx),
          tx: formatRate(n.tx),
        }),
      );
    }
  }
  tipLines.push(t('shell.processes.openTip'));
  const tip = tipLines.filter(Boolean).join('\n');

  /** 点击展开进程排行（再点一次收起）；浮层贴着胶囊左下角 */
  const toggleProcesses = () => {
    if (popover) {
      setPopover(null);
      return;
    }
    const r = anchorRef.current?.getBoundingClientRect();
    if (r) setPopover({ x: r.right, y: r.bottom + 6 });
  };

  return (
    <>
      <Tooltip content={tip}>
        <button
          ref={anchorRef}
          type="button"
          className="sys-stats sys-stats-clickable"
          aria-label={t('shell.processes.openTip')}
          onClick={toggleProcesses}
        >
          {!local && model && (
            <>
              <span>{model}</span>
              <span className="sys-stats-sep">·</span>
            </>
          )}
          <span style={cpuHigh ? { color: 'var(--err)' } : undefined}>
            {t('shell.sysStats.cpu', { p: Math.round(stats.cpu) })}
          </span>
          <span className="sys-stats-sep">·</span>
          <span style={memHigh ? { color: 'var(--err)' } : undefined}>
            {local
              ? t('shell.sysStats.mem', { p: Math.round(stats.memory.percent) })
              : t('shell.sysStats.memWithSize', {
                  p: Math.round(stats.memory.percent),
                  used: formatGb(stats.memory.used),
                  total: formatGb(stats.memory.total),
                })}
          </span>
        </button>
      </Tooltip>
      {popover && <ProcessPopover x={popover.x} y={popover.y} onClose={() => setPopover(null)} />}
    </>
  );
}
