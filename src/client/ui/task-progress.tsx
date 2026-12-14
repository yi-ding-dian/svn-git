/** 克隆/获取任务的前台进度显示（获取仓库弹窗、迁移导入结果页共用）：
 *  - findTaskByChan：按目标路径（chan）找任务（运行中优先，否则最新——认证重试产生的新任务自动接上）
 *  - TaskProgressBlock：运行中进度块，复用后台任务面板同一套详细进度（阶段/百分比、已下载/总大小、
 *    速度、对象数、预计剩余、进度条），外加任务已用时间
 *
 *  放在 ui/：repo（获取仓库）与 shell（迁移导入）两个业务域都用，跨域共享组件不能留在业务域里。
 */
import React, { useEffect, useState } from 'react';
import { useTasks, type BgTask } from '../shared/tasks.js';
import { t } from '../../shared/i18n/index.js';
import { TaskProgress } from './task-progress-detail.js';

/** 按目标路径找任务：运行中优先（同路径可能同时有旧的失败任务和新的重试任务），否则取最新的 */
export function findTaskByChan(tasks: BgTask[], chan: string): BgTask | undefined {
  const match = tasks.filter((x) => x.chan === chan);
  if (!match.length) return undefined;
  return match.find((x) => x.status === 'running') ?? [...match].sort((a, b) => b.startedAt - a.startedAt)[0];
}

/** 订阅任务并按 chan 返回当前任务（组件内直接用；非组件上下文用上面的纯函数） */
export function useTaskByChan(chan: string): BgTask | undefined {
  const tasks = useTasks();
  return findTaskByChan(tasks, chan);
}

/** 每秒推进一次的当前时间（已用时间显示用）；active=false 时不启动定时器 */
function useNowMs(active: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

function fmtElapsedShort(sec: number): string {
  if (sec < 60) return `${sec}s`;
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** 运行中任务的进度块：与后台任务面板相同的详细进度（task 缺省 = 刚发起、尚未出现在 store） */
export function TaskProgressBlock(props: { task?: BgTask; runningLabel: string }) {
  const task = props.task;
  const active = !task || task.status === 'running';
  const now = useNowMs(active);
  const elapsedSec = task ? Math.max(0, Math.round((now - task.startedAt) / 1000)) : 0;
  const p = task?.progress;
  return (
    <>
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'baseline', gap: 10 }}>
        <span className="small">{props.runningLabel}</span>
        <span className="dim small">{t('ui.task.elapsed', { time: fmtElapsedShort(elapsedSec) })}</span>
      </div>
      {p ? (
        <TaskProgress p={p} />
      ) : (
        <>
          <div className="dim small" style={{ marginTop: 4 }}>
            {t('ui.task.preparing')}
          </div>
          <div className="env-progress-bar indeterminate" style={{ marginTop: 8 }}>
            <div />
          </div>
        </>
      )}
    </>
  );
}
