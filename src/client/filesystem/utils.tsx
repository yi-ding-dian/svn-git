/** 文件系统视图纯工具：状态判断/菜单项组装/排序过滤/树扁平化（fs 拆分批次 1，原 fileSystem/index.tsx 模块级 helper） */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import { IconRename } from '../ui/icons.js';
import { cmdOfRepo } from '../shared/cmd-preview.js';
import type { CtxMenuItem } from '../ui/context-menu.js';
import type { LineCondition } from '../../shared/types.js';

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
