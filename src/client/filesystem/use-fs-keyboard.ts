/** FsView 的键盘导航：↑↓/jk 选择 · →/Enter 进入 · ←/Backspace 返回 · Esc 关右键菜单。
 *  浏览（网格）模式 ←/→ 改为同行横向选择（到行首/行尾停住）；
 *  Ctrl/⌘+→ 相当于双击（进入/打开），Ctrl/⌘+← 返回上级目录（三种视图通用）。
 *  另有 Ctrl+A 全选 · F2 重命名 · Delete 移到回收站 · Home/End 首尾 · PageUp/PageDown 翻页。
 *
 *  从 index.tsx 的「---------- 键盘导航 ----------」一节抽出（那一节和视图状态混在一起、上百行）。
 *  只搬"按键 → 动作"这部分：`rows` / `focusRef` / `gridRef` 由调用方持有（别处也在用），按引用读写；
 *  `modeRef` / `dirRef` 只有这里用，搬进来自己维护 —— 它们存在只为"按键回调读到最新值而不用重挂监听"。
 */
import { useEffect, useRef } from 'react';
import type React from 'react';
import type { FsEntry } from '../shared/api.js';
import { relOfName, type Mode, type VisibleRow } from './utils.js';

export function useFsKeyboard(opts: {
  /** 视图是否激活（隐藏时不响应，防按键穿透到其他视图） */
  active: boolean;
  mode: Mode;
  /** 当前目录（相对仓库根）：←/Enter 在列表/网格模式下要用它拼路径 */
  dir: string;
  /** 当前视图的行（树 = 可见行，列表/网格 = 当前目录条目） */
  rows: (VisibleRow | FsEntry)[];
  /** 行的引用（按键回调走它取最新值，避免把 rows 塞进 effect 依赖） */
  rowsRef: React.MutableRefObject<(VisibleRow | FsEntry)[]>;
  focusIndex: number;
  /** 焦点下标引用：外部（快捷键、拖拽起手）也在读它 */
  focusRef: React.MutableRefObject<number>;
  /** 当前选中集合（focusIndex=-1 时快捷键回退到选中项，而不是列表首项） */
  selectedRef: React.MutableRefObject<Set<string>>;
  /** 行 → 相对仓库根路径（与选中集合的 rel 对齐） */
  rowRel: (row: VisibleRow | FsEntry) => string;
  /** 网格容器：browse 模式按列数跳行要量它的宽度 */
  gridRef: React.RefObject<HTMLDivElement | null>;
  /** 当前列表/树滚动容器：PageUp/PageDown 按可视高度算翻页步长 */
  listRef: React.RefObject<HTMLElement | null>;
  /** 右键菜单状态：菜单开着时只吃 Esc（其余交给菜单） */
  ctx: unknown;
  /** 预览状态：预览开着时整个不吃键（PreviewPane 有自己的监听） */
  preview: unknown;
  closeCtx: () => void;
  toggleExpand: (rel: string) => void;
  openFile: (name: string, code: string, rel: string) => unknown;
  setFocusIndex: (i: number) => void;
  setDir: React.Dispatch<React.SetStateAction<string>>;
  /** 键盘主动导航（进目录/返回上级）时取消残留定位 */
  clearLocate: () => void;
  /** Ctrl+A：全选当前视图列表（调用方按当前视图取 rel 集合） */
  onSelectAll: () => void;
  /** F2：重命名焦点项（就地输入或版本库弹窗由调用方按状态分流） */
  onRename: (row: VisibleRow | FsEntry) => void;
  /** Delete：移到回收站（多选范围与可删条件由调用方按菜单同一规则过滤） */
  onDelete: (row: VisibleRow | FsEntry) => void;
  /** 空格：按内容类型进预览（不等同于双击：有修改的文件也看原文） */
  onPreview: (row: VisibleRow | FsEntry) => void;
  /** Ctrl/⌘+L：编辑路径跳转输入 */
  onPathInput?: () => void;
}) {
  const { active, mode, dir, rows, rowsRef, focusIndex, focusRef, selectedRef, rowRel, gridRef, listRef, ctx, preview, closeCtx, toggleExpand, openFile, setFocusIndex, setDir, clearLocate, onSelectAll, onRename, onDelete, onPreview, onPathInput } = opts;

  // 只在按键回调里读、不值得进依赖的最新值
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const dirRef = useRef(dir);
  dirRef.current = dir;

  useEffect(() => {
    if (!active) return; // 视图隐藏时键盘不响应（防止穿透到其他视图）
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return; // 输入框内不拦截
      if (ctx) {
        if (e.key === 'Escape') {
          closeCtx(); // 统一关闭路径：清计时器 + 解锁 + 清原条目记录
        }
        return;
      }
      if (preview) return; // 预览打开：按键由 PreviewPane 自己的监听处理（/ 搜索 · Esc/←/Backspace 返回），这里只吃键防止列表响应
      const list = rowsRef.current;
      if (list.length === 0) return;
      const k = e.key;
      const fi = focusRef.current;
      // 当前操作对象：有键盘焦点用焦点行；鼠标悬停会把焦点清成 -1（行 onMouseEnter），
      // 此时回退到「选中项」而不是列表首项——刚点过的那一行才是用户要操作的对象
      const cur = (() => {
        if (fi >= 0 && list[fi]) return list[fi]!;
        const sel = selectedRef.current;
        if (sel.size > 0) {
          const hit = list.find((r) => sel.has(rowRel(r)));
          if (hit) return hit;
        }
        return list[0]!;
      })();

      /** 网格每行列数：用 DOM 实际排布（同一 offsetTop 的条目数），跟随缩略图大小档位 */
      const gridCols = (): number => {
        const grid = gridRef.current;
        if (!grid) return 1;
        const items = grid.querySelectorAll<HTMLElement>('.grid-item[data-fs-rel]');
        const first = items[0];
        if (!first) return 1;
        let n = 0;
        for (const el of items) {
          if (el.offsetTop === first.offsetTop) n += 1;
          else break;
        }
        return Math.max(1, n);
      };
      /** 翻页步长：网格 = 列数 × 每屏行数；列表/树 = 每屏行数 */
      const pageSize = (): number => {
        if (modeRef.current === 'browse') {
          const grid = gridRef.current;
          if (!grid) return 6;
          const items = grid.querySelectorAll<HTMLElement>('.grid-item[data-fs-rel]');
          const cols = gridCols();
          // 行高：有第二行用 offsetTop 差（含行距），否则用条目高度 + 间距
          const rowH =
            items.length > cols && items[cols]
              ? items[cols]!.offsetTop - items[0]!.offsetTop
              : (items[0]?.offsetHeight ?? 100) + 16;
          const rowsPerPage = Math.max(1, Math.floor(grid.clientHeight / Math.max(1, rowH)));
          return cols * rowsPerPage;
        }
        const el = listRef.current;
        if (!el) return 10;
        const rowH = (el.firstElementChild as HTMLElement | null)?.offsetHeight ?? 30;
        return Math.max(1, Math.floor(el.clientHeight / Math.max(1, rowH)));
      };

      // Ctrl/⌘+L：输入目录路径跳转
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyL') {
        e.preventDefault();
        onPathInput?.();
        return;
      }
      // 空格：快速预览焦点项
      if (k === ' ') {
        e.preventDefault();
        onPreview(cur);
        return;
      }
      // Ctrl/⌘+A：全选当前列表
      if ((e.ctrlKey || e.metaKey) && (k === 'a' || k === 'A' || e.code === 'KeyA')) {
        e.preventDefault();
        onSelectAll();
        return;
      }
      if (k === 'F2') {
        e.preventDefault();
        onRename(cur);
        return;
      }
      if (k === 'Delete') {
        e.preventDefault();
        onDelete(cur);
        return;
      }
      if (k === 'Home') {
        e.preventDefault();
        setFocusIndex(0);
        return;
      }
      if (k === 'End') {
        e.preventDefault();
        setFocusIndex(list.length - 1);
        return;
      }
      if (k === 'PageUp' || k === 'PageDown') {
        e.preventDefault();
        const step = pageSize();
        setFocusIndex(Math.min(list.length - 1, Math.max(0, fi + (k === 'PageDown' ? step : -step))));
        return;
      }
      if (k === 'ArrowDown' || k === 'j') {
        e.preventDefault();
        // 网格模式按列数跳行，其余单行移动
        if (modeRef.current === 'browse') {
          const cols = gridCols();
          setFocusIndex(Math.min(list.length - 1, fi + cols));
        } else {
          setFocusIndex(Math.min(list.length - 1, fi + 1));
        }
        return;
      }
      if (k === 'ArrowUp' || k === 'k') {
        e.preventDefault();
        if (modeRef.current === 'browse') {
          const cols = gridCols();
          setFocusIndex(Math.max(0, fi - cols));
        } else {
          setFocusIndex(Math.max(0, fi - 1));
        }
        return;
      }
      // 浏览（网格）模式：←/→ 在同一行横向移动焦点（到行首/行尾停住）；Ctrl/⌘+←/→ 仍走下面的返回/进入
      if (modeRef.current === 'browse' && !e.ctrlKey && !e.metaKey && (k === 'ArrowLeft' || k === 'ArrowRight')) {
        e.preventDefault();
        const grid = gridRef.current;
        // 只取真实文件条目（排除空态/inline 新建卡片）：顺序与 rows 一致
        const items = grid ? Array.from(grid.querySelectorAll<HTMLElement>('.grid-item[data-fs-rel]')) : [];
        const curEl = items[fi];
        const delta = k === 'ArrowRight' ? 1 : -1;
        const nextEl = items[fi + delta];
        // 同一行才移动（offsetTop 相同）：到行首/行尾停住，不跨行
        if (curEl && nextEl && nextEl.offsetTop === curEl.offsetTop) setFocusIndex(fi + delta);
        return;
      }
      if (k === 'Enter' || k === 'ArrowRight') {
        e.preventDefault();
        if (mode === 'tree') {
          const row = cur as VisibleRow;
          if (row.isDir) {
            if (!row.open) {
              toggleExpand(row.rel);
              // 展开后焦点移到第一个子行
              setFocusIndex(Math.min(list.length, fi + 1));
            }
          } else {
            void openFile(row.name, row.code, row.rel);
          }
        } else {
          const row = cur as FsEntry;
          if (row.isDir) {
            setDir(relOfName(dirRef.current, row.name));
            clearLocate(); // 键盘进入目录：取消残留定位
          } else {
            void openFile(row.name, row.code, relOfName(dirRef.current, row.name));
          }
        }
        return;
      }
      if (k === 'ArrowLeft' || k === 'Backspace') {
        e.preventDefault();
        if (mode === 'tree') {
          const row = cur as VisibleRow;
          if (row.isDir && row.open) {
            toggleExpand(row.rel); // 收起
            return;
          }
          // 焦点上移到最近父级行
          for (let i = fi - 1; i >= 0; i--) {
            if ((list[i] as VisibleRow).depth < row.depth) {
              setFocusIndex(i);
              return;
            }
          }
        } else if (dirRef.current) {
          setDir((d) => (d.includes('/') ? d.slice(0, d.lastIndexOf('/')) : ''));
          clearLocate(); // 键盘返回上级：取消残留定位
          setFocusIndex(0);
        }
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ctx, preview, mode, toggleExpand, openFile, active, onSelectAll, onRename, onDelete, onPreview, onPathInput]); // eslint-disable-line react-hooks/exhaustive-deps

  // 焦点越界修正（切视图/目录后行数变少）
  useEffect(() => {
    if (focusIndex >= rows.length) setFocusIndex(Math.max(0, rows.length - 1));
  }, [rows.length, focusIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  // 网格模式：焦点变化时滚动到选中项
  useEffect(() => {
    if (mode !== 'browse' || !rows.length) return;
    const el = gridRef.current?.children[focusIndex] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest' });
  }, [focusIndex, mode, rows.length]); // eslint-disable-line react-hooks/exhaustive-deps
}

/** 行点击选择（三视图通用）：从 index.tsx 原样抽出，和键盘导航放在同一文件。
 *
 *  无修饰=单选，Ctrl=切换选中，Shift（列表/树）=锚点范围选择。
 *  切换目录后清空多选（rel 相对新目录已失效）；树模式 dir 不变，不受影响。
 *  shiftAnchorRef 由调用方持有——浏览模式框选（use-fs-drag）也要更新同一个锚点。
 */
export function useRowClickSelect(opts: {
  mode: Mode;
  dir: string;
  visibleRows: VisibleRow[];
  listEntries: FsEntry[];
  relOf: (e: FsEntry) => string;
  setFocusIndex: (i: number) => void;
  setSelected: React.Dispatch<React.SetStateAction<Set<string>>>;
  shiftAnchorRef: React.MutableRefObject<string | null>;
  setSel: React.Dispatch<React.SetStateAction<FsEntry | null>>;
}) {
  const { mode, dir, visibleRows, listEntries, relOf, setFocusIndex, setSelected, shiftAnchorRef, setSel } = opts;

  /** 条目点击（三视图通用）：无修饰=单选，Ctrl=切换选中，Shift(列表/树)=锚点范围选择 */
  const onRowClick = (rel: string, i: number, ev: React.MouseEvent, e: FsEntry) => {
    setFocusIndex(i);
    if (ev.ctrlKey || ev.metaKey) {
      // Ctrl：切换该项选中
      setSelected((prev) => {
        const s = new Set(prev);
        if (s.has(rel)) s.delete(rel);
        else s.add(rel);
        return s;
      });
      shiftAnchorRef.current = rel;
    } else if (ev.shiftKey && shiftAnchorRef.current) {
      // Shift：锚点 → 当前 范围选择（列表/树）
      const rels =
        mode === 'tree'
          ? (visibleRows as unknown as { rel: string }[]).map((r) => r.rel)
          : listEntries.map((e) => relOf(e));
      const a = rels.indexOf(shiftAnchorRef.current);
      const b = rels.indexOf(rel);
      if (a >= 0 && b >= 0) {
        const s = new Set<string>();
        for (let k = Math.min(a, b); k <= Math.max(a, b); k++) s.add(rels[k]!);
        setSelected(s);
      } else {
        setSelected(new Set([rel]));
        shiftAnchorRef.current = rel;
      }
    } else {
      // 单击：单选（替换）
      setSelected(new Set([rel]));
      shiftAnchorRef.current = rel;
    }
    setSel(e);
  };

  // 切换目录后清空多选（rel 相对新目录已失效）；树模式 dir 不变，不受影响
  useEffect(() => {
    setSelected(new Set());
    shiftAnchorRef.current = null;
  }, [dir, setSelected, shiftAnchorRef]);

  return { onRowClick };
}
