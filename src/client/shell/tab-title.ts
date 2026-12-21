/** 浏览器标签页标题：自动跟随当前项目名，并支持按标签页手动自定义。
 *
 *  - 自动标题：`<项目名> - svn-git`；没有打开项目时回退为 index.html 的初始标题（svn-git-V版本）。
 *    项目名取当前操作范围的叶子目录（打开子项目时就是子项目名），与侧边栏最近项目的叫法一致。
 *  - 自定义：存 sessionStorage（每标签页独立，刷新保留、关闭即清除）；有自定义名时优先用它，
 *    清空后恢复自动跟随项目。Electron 窗口标题同样跟随 document.title（主进程不再拦截 page-title-updated）。
 */
import { useEffect, useSyncExternalStore } from 'react';

const NAME_KEY = 'svngit-tab-name';
const APP_SUFFIX = 'svn-git';
/** 自定义名最大长度（与备注弹窗同档，浏览器标签页本身也会截断显示，完整内容看悬浮） */
export const TAB_NAME_MAX = 60;

/** 模块加载时 index.html 的 <title>（构建时填入版本号）：没打开项目时的回退标题 */
const DEFAULT_TITLE = (typeof document !== 'undefined' && document.title.trim()) || APP_SUFFIX;

let customName: string | null = null;
const listeners = new Set<() => void>();

function readCustomName(): string {
  if (customName === null) {
    try {
      customName = (sessionStorage.getItem(NAME_KEY) ?? '').trim().slice(0, TAB_NAME_MAX);
    } catch {
      customName = '';
    }
  }
  return customName;
}

function emit(): void {
  for (const fn of listeners) fn();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 写入当前标签页的自定义名；空串/全空白 = 清除自定义，恢复自动跟随项目 */
export function setTabCustomName(raw: string): void {
  const next = raw.trim().slice(0, TAB_NAME_MAX);
  customName = next;
  try {
    if (next) sessionStorage.setItem(NAME_KEY, next);
    else sessionStorage.removeItem(NAME_KEY);
  } catch {
    /* 隐私模式/存储禁用：本次页面内仍生效 */
  }
  emit();
}

function composeTitle(projectLabel: string | null, custom: string): string {
  const head = custom || (projectLabel ?? '').trim();
  return head ? `${head} - ${APP_SUFFIX}` : DEFAULT_TITLE;
}

/** 订阅/设置标签页标题：projectLabel 为当前项目名（null = 未打开项目）。
 *  effect 里写 document.title：切项目或改名立即反映到浏览器标签页/Electron 窗口标题。 */
export function useTabTitle(projectLabel: string | null): {
  /** 当前自定义名（没有为空串） */
  customName: string;
  /** 设置自定义名（空串恢复自动） */
  setCustomName: (raw: string) => void;
  /** 自动标题（弹窗里展示当前自动值用） */
  autoTitle: string;
} {
  const custom = useSyncExternalStore(subscribe, readCustomName, readCustomName);
  useEffect(() => {
    document.title = composeTitle(projectLabel, custom);
  }, [projectLabel, custom]);
  return {
    customName: custom,
    setCustomName: setTabCustomName,
    autoTitle: composeTitle(projectLabel, ''),
  };
}
