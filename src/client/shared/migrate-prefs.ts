/** 迁移时携带的界面偏好（localStorage 白名单）。
 *
 *  只迁「跨机器有意义」的全局偏好：主题/字号/字体/布局/语言/工具栏顺序等。
 *  **不迁按项目路径隔离的键**（文件草稿、终端历史、常用目录、提交草稿、文件会话）——
 *  它们的 key 里带本机仓库路径，换机器后对不上，带过去只会产生无效数据。
 */
export const MIGRATE_PREF_KEYS: readonly string[] = [
  // 外观
  'svngit-theme',
  'svngit-my-themes',
  'svngit-fontsize',
  'svngit-uifont',
  'svngit-codefont',
  'svngit-content-zoom',
  'svngit-zoom',
  'svngit-ssh-theme',
  // 语言与工具栏布局
  'svngit-lang',
  'svngit-toolbar',
  // Markdown 阅读偏好
  'svngit-mdtheme',
  'svngit-md-layout',
  'svngit-md-layout-full',
  'svngit-md-gutter',
  'svn-git:md-toc-dock',
  'svn-git:md-toc-pinned',
  // 侧栏与搜索面板
  'sidebar.width',
  'sidebar.collapsed',
  'fsSearch.mode',
  'fsSearch.width',
  // 文件会话胶囊位置、最近项目状态显示开关
  'svngit-file-sessions-pos-v2',
  'svngit-recent-status',
];

/** 读取本机存在的偏好键值（不存在的跳过） */
export function collectMigratePrefs(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const k of MIGRATE_PREF_KEYS) {
      const v = localStorage.getItem(k);
      if (v !== null) out[k] = v;
    }
  } catch {
    /* 隐私模式：没有偏好可导出 */
  }
  return out;
}

/** 写入导入的偏好（覆盖同名键）。返回写入条数。 */
export function applyMigratePrefs(prefs: Record<string, string> | undefined): number {
  if (!prefs) return 0;
  let n = 0;
  try {
    for (const [k, v] of Object.entries(prefs)) {
      if (!MIGRATE_PREF_KEYS.includes(k) || typeof v !== 'string') continue;
      localStorage.setItem(k, v);
      n += 1;
    }
  } catch {
    /* 隐私模式：写不进去，保持本机默认 */
  }
  return n;
}
