/** 共享访问状态：返回 useShareStatus 的订阅结果（视图渲染要用）。
 *
 *  远程加入/离开**不再写铃铛通知**（用户要求去掉）：本机顶栏共享徽标点击有
 *  「在线访问者」面板可直接看谁在线、踢出/拉黑；状态由 useViewerSession 心跳
 *  （10s）与操作后的 ShareSession.refresh() 刷新。
 */
import { useShareStatus } from '../share/share-context.js';

export function useShareWatch() {
  return useShareStatus();
}
