/** CPU 高负载横幅：所有在线人员（本机 + 远程）都能看到。
 *
 *  触发用迟滞 + 连续采样，避免瞬时尖峰和 80% 附近来回闪：
 *   - 连续 2 次采样（约 6 秒）≥ 80% 才出现
 *   - 回落到 70% 以下自动消失，并重新武装
 *   - 手动关闭后本轮不再弹；等回落后再次升高才会重新提醒
 */
import React, { useEffect, useRef, useState } from 'react';
import { useSystemStats } from '../shared/system-stats-store.js';
import { t } from '../../shared/i18n/index.js';

/** 触发阈值 */
const HIGH_PERCENT = 80;
/** 解除阈值（迟滞 10%） */
const CLEAR_PERCENT = 70;
/** 连续多少次采样达到阈值才提醒（3 秒一次，约 6 秒） */
const NEED_STREAK = 2;

export function SystemLoadBanner(props: { hidden?: boolean }) {
  const stats = useSystemStats();
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const streakRef = useRef(0);
  const activeRef = useRef(false);

  useEffect(() => {
    if (!stats) return;
    const cpu = stats.cpu;
    // 未处于告警轮次：累计连续高负载采样
    if (!activeRef.current) {
      if (cpu >= HIGH_PERCENT) {
        streakRef.current += 1;
        if (streakRef.current >= NEED_STREAK) {
          activeRef.current = true;
          setDismissed(false);
          setVisible(true);
        }
      } else {
        streakRef.current = 0;
      }
      return;
    }
    // 告警轮次中：回落到解除阈值才收起，并允许下一轮重新提醒
    if (cpu < CLEAR_PERCENT) {
      activeRef.current = false;
      streakRef.current = 0;
      setVisible(false);
      setDismissed(false);
    }
  }, [stats]);

  if (props.hidden || !visible || dismissed || !stats) return null;

  // 服务端在高负载时顺带采样最高占用进程：横幅直接点名元凶（没有则为普通提醒）
  const top = stats.topProcess;

  return (
    <div className="env-banner">
      <span>
        {top
          ? t('shell.sysLoad.bannerWith', { p: Math.round(stats.cpu), name: top.name, pid: top.pid })
          : t('shell.sysLoad.banner', { p: Math.round(stats.cpu) })}
      </span>
      <span className="grow" />
      <button className="mini" aria-label={t('ui.close')} onClick={() => setDismissed(true)}>×</button>
    </div>
  );
}
