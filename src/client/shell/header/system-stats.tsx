/** 顶栏：应用所在环境的 CPU / 内存实时状态。
 *
 *  本机：简洁版「CPU 23% · 内存 69%」，悬停看完整详情；
 *  远程：额外显示 CPU 短型号与内存用量，方便判断共享环境是否吃紧。
 *  数据来自共享轮询 store（3 秒一次），与 CPU 高负载横幅共用，不会重复请求。
 */
import React from 'react';
import { useShareStatus } from '../../share/share-context.js';
import { useSystemStats } from '../../shared/system-stats-store.js';
import { Tooltip } from '../../ui/tooltip.js';
import { t } from '../../../shared/i18n/index.js';

/** 超过这个百分比标红 */
const HIGH_PERCENT = 80;

function formatGb(bytes: number): string {
  const gb = bytes / 1024 / 1024 / 1024;
  return `${gb >= 10 ? gb.toFixed(1) : gb.toFixed(2)} GB`;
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

  if (!stats) return null;

  const local = share?.local ?? true;
  const cpuHigh = stats.cpu >= HIGH_PERCENT;
  const memHigh = stats.memory.percent >= HIGH_PERCENT;
  const model = shortCpuModel(stats.cpuModel ?? '');
  const tip = [
    stats.cpuModel ? t('shell.sysStats.tipModel', { model: stats.cpuModel }) : '',
    t('shell.sysStats.tipCpu', { cores: stats.cores }),
    stats.loadSupported
      ? t('shell.sysStats.tipLoad', {
          a: stats.load[0].toFixed(2),
          b: stats.load[1].toFixed(2),
          c: stats.load[2].toFixed(2),
        })
      : '',
    t('shell.sysStats.tipMem', {
      used: formatGb(stats.memory.used),
      total: formatGb(stats.memory.total),
    }),
    stats.wsl ? t('shell.sysStats.noteWsl') : t('shell.sysStats.noteHost'),
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <Tooltip content={tip}>
      <span className="sys-stats">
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
      </span>
    </Tooltip>
  );
}
