/** 压缩包条目树：扁平条目 → 文件树（自动补齐隐式目录）+ 只读树视图。
 *  两份界面共用：压缩包内容浏览（单击选中 / 双击预览）与「解压到…」弹窗（解压后的目录树预览）。 */
import React, { useMemo } from 'react';
import { formatFileSize } from '../../../shared/format-size.js';

export interface ArchiveEntry {
  name: string;
  size: number;
  isDir: boolean;
}

export interface TreeNode {
  /** 段名（最后一级目录/文件名） */
  name: string;
  /** 完整条目路径（树节点唯一键） */
  path: string;
  isDir: boolean;
  size: number;
  /** 文件对应的原始条目名（与后端条目表的 name 精确匹配） */
  entryName: string;
  children: TreeNode[];
}

/** 扁平条目 → 文件树（自动补齐隐式目录：很多 zip 只有文件条目没有目录条目） */
export function buildTree(entries: ArchiveEntry[]): TreeNode[] {
  const root: TreeNode[] = [];
  const dirNodes = new Map<string, TreeNode>();
  const ensureDir = (dirPath: string): TreeNode[] => {
    if (!dirPath) return root;
    let children = root;
    let cur = '';
    for (const part of dirPath.split('/')) {
      if (!part) continue;
      cur = cur ? `${cur}/${part}` : part;
      let node = dirNodes.get(cur);
      if (!node) {
        node = { name: part, path: cur, isDir: true, size: 0, entryName: cur, children: [] };
        dirNodes.set(cur, node);
        children.push(node);
      }
      children = node.children;
    }
    return children;
  };
  for (const e of entries) {
    const clean = e.name.replace(/^\/+/, '');
    if (!clean) continue;
    if (e.isDir) {
      ensureDir(clean.replace(/\/+$/, ''));
      continue;
    }
    const idx = clean.lastIndexOf('/');
    const parent = idx >= 0 ? clean.slice(0, idx) : '';
    const name = idx >= 0 ? clean.slice(idx + 1) : clean;
    ensureDir(parent).push({ name, path: clean, isDir: false, size: e.size, entryName: e.name, children: [] });
  }
  const sort = (nodes: TreeNode[]): void => {
    nodes.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
    for (const n of nodes) if (n.children.length) sort(n.children);
  };
  sort(root);
  return root;
}

/** 目录折叠状态切换的辅助（受控 Set） */
export function toggleCollapsed(prev: Set<string>, path: string): Set<string> {
  const next = new Set(prev);
  if (next.has(path)) next.delete(path);
  else next.add(path);
  return next;
}

/** 只读目录树（目录可折叠；文件行可选选中/双击回调；compact = 弹窗内紧凑样式） */
export function ArchiveTreeView(props: {
  nodes: TreeNode[];
  /** 虚拟根目录名（解压弹窗里显示目标目录；不传则不画根行） */
  rootLabel?: string;
  collapsed: Set<string>;
  onToggleDir: (path: string) => void;
  selectedPath?: string | null;
  onSelectFile?: (node: TreeNode) => void;
  onOpenFile?: (node: TreeNode) => void;
  compact?: boolean;
}) {
  const { nodes, collapsed } = props;
  const rows = useMemo(() => {
    const out: { node: TreeNode; depth: number }[] = [];
    const walk = (list: TreeNode[], depth: number): void => {
      for (const n of list) {
        out.push({ node: n, depth });
        if (n.isDir && !collapsed.has(n.path)) walk(n.children, depth + 1);
      }
    };
    walk(nodes, 0);
    return out;
  }, [nodes, collapsed]);
  const baseIndent = props.rootLabel ? 16 : 0;
  return (
    <div className={`archive-tree-view${props.compact ? ' compact' : ''}`}>
      {props.rootLabel && (
        <div className="archive-tree-root" title={props.rootLabel}>
          📁 {props.rootLabel}
        </div>
      )}
      {rows.map(({ node, depth }) => {
        const isCollapsed = node.isDir && collapsed.has(node.path);
        return (
          <button
            key={node.path}
            className={`archive-entry${node.isDir ? ' dir' : ''}${props.selectedPath === node.path ? ' active' : ''}`}
            style={{ paddingLeft: 8 + baseIndent + depth * 16 }}
            title={node.path}
            onClick={() => {
              if (node.isDir) props.onToggleDir(node.path);
              else props.onSelectFile?.(node);
            }}
            onDoubleClick={() => {
              if (!node.isDir) props.onOpenFile?.(node);
            }}
          >
            <span className="archive-entry-icon">{node.isDir ? (isCollapsed ? '▸' : '▾') : ''}</span>
            <span className="archive-entry-name">
              {node.name}
              {node.isDir ? '/' : ''}
            </span>
            <span className="dim small archive-entry-size">{node.isDir ? '' : formatFileSize(node.size)}</span>
          </button>
        );
      })}
    </div>
  );
}
