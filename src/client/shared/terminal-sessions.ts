/** 终端会话公共定义（SSH 终端 + 快速命令终端共用）：
 *  - 共用编号：两类终端混排按创建顺序生成「终端1」「终端2」…（编号只在当前页面内存递增，
 *    刷新页面后新开的会话从终端1 重新开始——会话本身也不会跨刷新保留）
 *  - 运行状态（胶囊颜色/外框）：idle 灰（空闲/刚连）、busy 黄（执行中）、done 绿（完成）、error 红（失败/断开） */
import { t } from '../../shared/i18n/index.js';

export type TerminalRunStatus = 'idle' | 'busy' | 'done' | 'error';

let sequence = 0;
/** 当前存活的终端会话总数（SSH + 快速终端共用计数） */
let activeCount = 0;

/** 分配下一个终端默认名 + 创建顺序（同一个计数器：胶囊按创建顺序排列，重命名不影响）。
 *  所有终端都关闭后再新建从「终端1」重新开始编号（而不是接着上一个最大号继续排）。 */
export function nextTerminalIdentity(): { title: string; order: number } {
  if (activeCount === 0) sequence = 0;
  activeCount += 1;
  sequence += 1;
  return { title: t('term.defaultName', { n: sequence }), order: sequence };
}

/** 终端会话关闭（从列表移除）时调用：全部关完后再新建从终端1 重新编号 */
export function releaseTerminalIdentity(): void {
  activeCount = Math.max(0, activeCount - 1);
}
