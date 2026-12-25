/** 文件系统视图纯工具：状态判断/菜单项组装/排序过滤/树扁平化（fs 拆分批次 1，原 fileSystem/index.tsx 模块级 helper） */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import { IconRename } from '../ui/icons.js';
import { cmdOfRepo } from '../shared/cmd-preview.js';
import type { CtxMenuItem } from '../ui/context-menu.js';
import type { LineCondition } from '../../shared/types.js';
import { compareName } from '../../shared/types.js';
import { codeRank } from '../shared/api.js';

export type Filter = 'changed' | 'new' | 'deleted';
export type Mode = 'list' | 'tree' | 'browse';

/** 行数输入清洗：只留开头的 < / > 和数字，其余字符丢弃；>= / <= 归一为 ≥ / <。
 *  最多 9 位——行数阈值没有超过十亿的实用场景，也防手抖粘贴一长串。 */
export function sanitizeLineQuery(raw: string): string {
  // 中文输入法容易打出全角 ＜ ＞ ０-９：先归一成半角，否则会被下面整串过滤掉
  // >= / <= 一并归一：>=100 视为「100」（≥，与无符号同义），<=100 视为「<100」
  const normalized = raw
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/＜/g, '<')
    .replace(/＞/g, '>')
    .replace(/\s+/g, '')
    .replace(/>=/g, '')
    .replace(/<=/g, '<')
    .replace(/=/g, '');
  const filtered = normalized.replace(/[^\d<>]/g, '');
  const operator = filtered.startsWith('<') || filtered.startsWith('>') ? filtered[0]! : '';
  return operator + filtered.replace(/[^\d]/g, '').slice(0, 9);
}

/** 解析行数条件：无符号 = ≥；> = 严格大于；< = 严格小于。
 *  空、只有符号、0、非法字符一律返回 null（确定按钮据此禁用）。 */
export function parseLineCondition(raw: string): LineCondition | null {
  const m = /^([<>])?(\d+)$/.exec(raw.trim());
  if (!m) return null;
  const value = Number(m[2]);
  if (!Number.isSafeInteger(value) || value < 1) return null;
  return { operator: m[1] === '>' ? 'gt' : m[1] === '<' ? 'lt' : 'gte', value };
}

/** 两个条件是否完全一致（比较符号 + 数值）：按钮显示「重新扫描」还是高亮「确定」 */
export function sameLineCondition(a: LineCondition | null, b: LineCondition | null): boolean {
  return !!a && !!b && a.operator === b.operator && a.value === b.value;
}

/** 条件的界面文案：≥ 1,000 行 / > 1,000 行 / < 100 行 */
export function lineConditionText(condition: LineCondition): string {
  const n = condition.value.toLocaleString();
  if (condition.operator === 'gt') return t('fs.line.condGt', { n });
  if (condition.operator === 'lt') return t('fs.line.condLt', { n });
  return t('fs.line.condGte', { n });
}

/** 还原菜单按状态语义化命名：A=取消添加 / D=撤销删除 / M·C·R=还原（isDir 时用带"目录"的写法） */
export function revertName(code: string, isDir = false): { label: string; title: string } {
  // 取消添加目录 / 取消添加 / 取消添加到版本库的调度，文件保留磁盘（变回未版本化 ?）
  if (code === 'A') return { label: isDir ? t('fs.revert.cancelAddDir') : t('fs.revert.cancelAdd'), title: t('fs.revert.cancelAddTitle') };
  // 撤销删除目录 / 撤销删除 / 撤销删除，文件恢复到版本库内容（本地文件找回）
  if (code === 'D') return { label: isDir ? t('fs.revert.undoDeleteDir') : t('fs.revert.undoDelete'), title: t('fs.revert.undoDeleteTitle') };
  // 还原目录 / 还原 / 放弃本地修改，回到版本库版本（改动不可恢复）
  if (code === 'M' || code === 'C') return { label: isDir ? t('fs.revert.revertDir') : t('fs.revert.revert'), title: t('fs.revert.revertTitle') };
  // 还原目录 / 还原
  return { label: isDir ? t('fs.revert.revertDir') : t('fs.revert.revert'), title: '' };
}

/** 多选还原动态命名：全部 A → 取消添加（N 项）；全部 D → 撤销删除（N 项）；混合/其余 → 还原（N 项）+ 分类说明 */
export function multiRevertName(codes: string[], n: number): { label: string; title: string } {
  // 取消添加（{n} 项） / 取消添加到版本库的调度，文件保留磁盘（变回未版本化 ?）
  if (codes.every((c) => c === 'A')) return { label: t('fs.revert.cancelAddN', { n }), title: t('fs.revert.cancelAddTitle') };
  // 撤销删除（{n} 项） / 撤销删除，文件恢复到版本库内容（本地文件找回）
  if (codes.every((c) => c === 'D')) return { label: t('fs.revert.undoDeleteN', { n }), title: t('fs.revert.undoDeleteTitle') };
  // 还原（{n} 项） / 对勾选项执行还原（A=取消添加 / D=撤销删除 / M=放弃本地修改）
  return { label: t('fs.revert.revertN', { n }), title: t('fs.revert.multiTitle') };
}

/** 磁盘存在且可改名（renameItem 内部按状态分流：?/I 走磁盘改名，其余走 svn/git move）：
 *  干净 / M / A / C / ? / I（D 已删调度、R/~/U 调度中或磁盘不在 → 均不可改名） */
export function renameableCode(code: string): boolean {
  return !code || code === 'M' || code === 'A' || code === 'C' || code === '?' || code === 'I';
}

/** 有版本库内容（可从版本库移除，非添加/删除调度中）：干净 / M / C（A 添加调度用"还原=取消添加"，D 删除调度不再移除） */
export function removableFromRepo(code: string): boolean {
  return !code || code === 'M' || code === 'C';
}

/** 重命名菜单项：不在版本库（?/I）→ 磁盘改名（无命令预览）；版本化 → svn/git move（占位预览，新名弹窗输入） */
export function renameItem(
  code: string,
  repoType: 'svn' | 'git' | 'dir',
  rel: string,
  isDir: boolean,
  onAction: (op: 'move' | 'fs-move', paths: string[]) => void,
  onInlineRename: (rel: string) => void,
): CtxMenuItem {
  // 文件夹项目（dir）没有版本库：一律纯磁盘改名（就地输入），不走 svn/git move
  const fsOnly = code === '?' || code === 'I' || repoType === 'dir';
  return {
    icon: <IconRename />,
    // 重命名
    label: t('fs.rename.title'),
    // 未版本化的改名只是纯磁盘动作（fs-move），没有版本库交互，弹窗纯属多余 → 名字就地改
    title: fsOnly
      // 就地改名（不在版本库，纯磁盘操作；回车或点空白处确认，Esc 取消）
      ? t('fs.rename.inlineTitle')
      // 重命名此文件夹（本地改名，提交后生效） / 重命名此文件（本地改名，提交后生效）
      : isDir ? t('fs.rename.thisFolder') : t('fs.rename.thisFile'),
    // 命令预览只显示文件名（完整路径在弹窗确认按钮上）
    cmd: fsOnly ? undefined : cmdOfRepo(repoType, 'move', { from: rel.split('/').pop() ?? '', to: '…' }),
    action: () => (fsOnly ? onInlineRename(rel) : onAction('move', [rel])),
  };
}

/** 目录 + 条目名 → 相对仓库根的路径（'' 目录 = 仓库根）；键盘导航等纯逻辑共用 */
export const relOfName = (d: string, name: string): string => (d ? `${d}/${name}` : name);

/** 命令预览: 多路径缩写（前 3 个 + …） */
export const joinPaths = (arr: string[]) => arr.slice(0, 3).join(' ') + (arr.length > 3 ? ' …' : '');

/** 过滤（多选）：changed=仅修改，new=仅新文件；同时选 = 并集；空 = 全部 */
export function filterEntries<T extends { code: string }>(list: T[], filters: Set<Filter>): T[] {
  if (filters.size === 0) return list;
  const wantChanged = filters.has('changed');
  const wantNew = filters.has('new');
  const wantDeleted = filters.has('deleted');
  // 修改状态精确枚举：排除 ?(未版本化)、I(被忽略)、X(外部引用) 与无状态
  const MODIFIED = new Set(['M', 'A', 'D', 'R', 'C', '!', '~', 'U']);
  return list.filter((e) => {
    const isChanged = MODIFIED.has(e.code);
    const isNew = e.code === '?';
    const isDeleted = e.code === 'D';
    return (wantChanged && isChanged) || (wantNew && isNew) || (wantDeleted && isDeleted);
  });
}

/** 树模式扁平化可见行 */
export interface VisibleRow {
  rel: string;
  name: string;
  code: string;
  isDir: boolean;
  size: number;
  mtime: string;
  /** 行数（仅行数过滤树的文件行有；用于行内展示与列对齐） */
  lines?: number;
  count?: number;
  codes?: string[];
  depth: number;
  open: boolean;
  locked?: boolean;
  /** 磁盘上已缺失（svn '!' / git " D"）：虚化渲染 + 右键还原 */
  miss?: boolean;
  /** 树冲突角标（undefined = 不是冲突）：有冲突就只显示 ⚠，字母/变更数让位（明细在悬浮卡与右键菜单） */
  tc?: { state: 'missing' | 'present' | 'unknown'; inner?: boolean; innerCount?: number };
  /** 条目自身就是树冲突（区别于 tc.inner 的"目录内部有冲突"）：右键菜单据此给专门的处理入口 */
  treeConflicted?: boolean;
  /** 实际可读/可写（fs.access）；false 时行上标「只读」/「不可读」 */
  readable?: boolean;
  writable?: boolean;
  /** 符号链接：名字后显示链环，悬浮看目标；linkBroken = 目标不存在 */
  isSymlink?: boolean;
  linkTarget?: string;
  linkBroken?: boolean;
}

/** 文件名状态染色：按状态码返回文字色（M 橙黄/A 绿/D 红/C 红/? 灰），无状态返回 undefined（默认色）。
 * 与徽标实底色联动——文件名带色 = 该文件有对应状态,扫视一眼可辨。 */
export function statusColor(code?: string): string | undefined {
  switch (code) {
    case 'M': return 'var(--warn)';
    case 'A': return 'var(--ok)';
    case 'D': return 'var(--err)';
    case 'C': return 'var(--err)';
    case '!': return 'var(--err)'; // 磁盘缺失（svn ! / git " D"）
    case '?': return 'var(--dim)';
    default: return undefined;
  }
}

/** ---------- 列表模式：表头排序 + 文件类型列 ---------- */
export type FsSortKey = 'name' | 'type' | 'size' | 'mtime';
export interface FsSort {
  key: FsSortKey;
  dir: 'asc' | 'desc';
}

const FS_SORT_STORAGE_KEY = 'svngit-fs-sort';

/** 读取记住的排序方式（损坏/非法按默认：名称升序——与原有行为一致） */
export function loadFsSort(): FsSort {
  try {
    const j = JSON.parse(localStorage.getItem(FS_SORT_STORAGE_KEY) ?? 'null') as Partial<FsSort> | null;
    const keyOk = j?.key === 'name' || j?.key === 'type' || j?.key === 'size' || j?.key === 'mtime';
    if (keyOk && (j?.dir === 'asc' || j?.dir === 'desc')) return { key: j.key as FsSortKey, dir: j.dir };
  } catch {
    /* 隐私模式/损坏：按默认 */
  }
  return { key: 'name', dir: 'asc' };
}

export function saveFsSort(sort: FsSort): void {
  try {
    localStorage.setItem(FS_SORT_STORAGE_KEY, JSON.stringify(sort));
  } catch {
    /* 隐私模式等：本次会话内仍生效 */
  }
}

/** 文件「类型」列显示名：目录 / 常见类别 / 未识别的「XXX 文件」 */
export function fileTypeLabel(name: string, isDir: boolean): string {
  if (isDir) return t('fs.kind.dir');
  const lower = name.toLowerCase();
  // 复合扩展名（.tar.gz 等）整体按压缩包
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tar.bz2') || lower.endsWith('.tar.xz')) return t('fs.type.archive');
  const dot = lower.lastIndexOf('.');
  // 无扩展名；以点开头的隐藏文件（.gitignore）不算有扩展名
  if (dot <= 0 || dot === lower.length - 1) return t('fs.kind.file');
  const ext = lower.slice(dot + 1);
  const inSet = (list: string[]): boolean => list.includes(ext);
  if (inSet(['zip', 'tar', 'gz', 'tgz', '7z', 'rar', 'bz2', 'xz', 'zst'])) return t('fs.type.archive');
  if (inSet(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'ico', 'avif', 'tif', 'tiff'])) return t('fs.type.image');
  if (inSet(['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'wma'])) return t('fs.type.audio');
  if (inSet(['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'm4v'])) return t('fs.type.video');
  if (inSet(['exe', 'msi', 'deb', 'rpm', 'appimage', 'dmg', 'apk', 'iso'])) return t('fs.type.exec');
  if (inSet(['sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'py', 'rb', 'pl', 'lua'])) return t('fs.type.script');
  if (
    inSet([
      'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'java', 'kt', 'c', 'cc', 'cpp', 'cxx', 'h', 'hpp',
      'cs', 'go', 'rs', 'php', 'swift', 'm', 'mm', 'scala', 'vue', 'svelte', 'dart',
    ])
  ) {
    return t('fs.type.code');
  }
  if (inSet(['json', 'yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'xml', 'env', 'properties'])) return t('fs.type.config');
  if (inSet(['md', 'markdown', 'txt', 'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'csv', 'log', 'rtf'])) {
    return t('fs.type.doc');
  }
  return t('fs.type.extFile', { ext: ext.toUpperCase() });
}

/** 「修改时间」字符串 → 可比较的数值（YYYY/M/D HH:mm[:ss]；不补零的日期按数值比，不能直接字符串比较）。
 *  解析失败返回 null（排序时永远排最后）。 */
function mtimeValue(s: string): number | null {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?/.exec(s.trim());
  if (!m) return null;
  return (((((Number(m[1]) * 100 + Number(m[2])) * 100 + Number(m[3])) * 100 + Number(m[4])) * 100 + Number(m[5])) * 100 + Number(m[6] ?? 0));
}

/** 列表模式排序：**目录始终置顶**（各列排序只作用于目录/文件各自组内）。
 *  - 名称列：沿用原行为（状态码分组 → 名称自然排序；升/降序作用于名称）
 *  - 类型/大小/修改时间：按列值排序，并列按名称升序；修改时间空值/不可解析永远放最后 */
export function sortListEntries<T extends { name: string; isDir: boolean; code: string; size: number; mtime: string }>(
  list: T[],
  sort: FsSort,
): T[] {
  const dirFactor = sort.dir === 'asc' ? 1 : -1;
  return list.slice().sort((a, b) => {
    const dirCmp = Number(b.isDir) - Number(a.isDir);
    if (dirCmp !== 0) return dirCmp;
    if (sort.key === 'name') {
      const codeCmp = codeRank(b.code) - codeRank(a.code);
      if (codeCmp !== 0) return codeCmp;
      return dirFactor * compareName(a.name, b.name);
    }
    if (sort.key === 'type') {
      const c = fileTypeLabel(a.name, a.isDir).localeCompare(fileTypeLabel(b.name, b.isDir), undefined, { numeric: true });
      return c !== 0 ? dirFactor * c : compareName(a.name, b.name);
    }
    if (sort.key === 'size') {
      const c = a.size - b.size;
      return c !== 0 ? dirFactor * c : compareName(a.name, b.name);
    }
    const av = mtimeValue(a.mtime);
    const bv = mtimeValue(b.mtime);
    if (av === null && bv === null) return compareName(a.name, b.name);
    if (av === null) return 1;
    if (bv === null) return -1;
    const c = av - bv;
    return c !== 0 ? dirFactor * c : compareName(a.name, b.name);
  });
}

/** 重命名输入框默认选区的结束位置：只选文件名前缀（最后一个 . 之前），扩展名保留不动。
 *  无扩展名或点开头的隐藏文件（如 .gitignore）→ 全选。多扩展名 a.tar.gz 只保留最后一个 .gz。 */
export function namePrefixEnd(name: string): number {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? dot : name.length;
}
