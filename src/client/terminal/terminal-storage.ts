/** 终端持久化：命令历史（localStorage）与会话记录（sessionStorage，服务实例校验）。
 *
 *  执行记录存 sessionStorage：只活在本次浏览器会话，关标签页即消失，不会长期堆积。
 *  再叠一层服务实例校验：服务重启后 instanceId 变了 → 旧记录作废（用户："重启服务历史消失"）。 */
import { get } from '../shared/api.js';
import type { Entry } from './terminal-types.js';

export const HIST_KEY = 'svngit-term-history';
export const HIST_MAX = 100;

export const ENTRIES_KEY = 'svngit-term-entries';
const INSTANCE_KEY = 'svngit-term-instance';
/** 最多留多少条（超出的从最旧丢）——"太多就滚动"是界面的事，这里是防存储无限涨 */
export const ENTRIES_MAX = 50;

export function loadHistory(): string[] {
  try {
    const a = JSON.parse(localStorage.getItem(HIST_KEY) ?? '[]') as unknown;
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** 读本次会话的记录：服务重启过（实例标识变了）就把旧的丢掉，从头开始 */
export async function loadEntries(): Promise<Entry[]> {
  let cur = '';
  try {
    cur = (await get.info()).instanceId ?? '';
  } catch {
    /* 拿不到标识就不校验 —— 宁可留着，也别误删用户刚跑出来的东西 */
  }
  if (cur) {
    if (sessionStorage.getItem(INSTANCE_KEY) !== cur) sessionStorage.removeItem(ENTRIES_KEY); // 服务重启过
    sessionStorage.setItem(INSTANCE_KEY, cur);
  }
  try {
    const a = JSON.parse(sessionStorage.getItem(ENTRIES_KEY) ?? '[]') as unknown;
    return Array.isArray(a) ? (a as Entry[]).slice(-ENTRIES_MAX) : [];
  } catch {
    return [];
  }
}
