/** 文件夹浏览视图：列表/树/浏览(网格)三模式，支持键盘导航（↑↓ 选择、→/Enter 进入、← 返回） */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { get, post, CODE_DESC, codeRank, type FsData, type FsEntry } from '../shared/api.js';
import { IconDiff, IconEyeClosed, IconEye, IconLock, IconPlus, IconClean, IconCleanup, IconList, IconTree, IconGrid, IconHome, IconUp, GridIcon, MiniIcon } from '../ui/icons.js';
import { CodeBadge, DirBadge, SymlinkMark, TreeConflictBadge } from './badges.js';
import { Tooltip } from '../ui/tooltip.js';
import { ContextMenu, type CtxMenuItem } from '../ui/context-menu.js';
import {
  filterEntries,
  parseLineCondition,
  statusColor,
  loadFsSort,
  saveFsSort,
  sortListEntries,
  fileTypeLabel,
  renameableCode,
  type FsSort,
  type FsSortKey,
  type Filter,
  type Mode,
  type VisibleRow,
} from './utils.js';
import type { LineCondition } from '../../shared/types.js';
import { useLineScan, useLineRows, LineScanHeader } from './line-filter.js';
import { buildBlankItems, buildMultiItems, buildRowItems, type MenuServices } from './menus/index.js';
import { useFileSearch, FsSearchBox } from './search.js';
import { useFilterTree } from './filter-tree.js';
import { useIgnoreFlow } from './use-ignore-flow.js';
import { useFsKeyboard, useRowClickSelect } from './use-fs-keyboard.js';
import { useFsInlineEdit } from './use-fs-inline-edit.js';
import { useFsLocate } from './use-fs-locate.js';
import { TreeRow } from './views/rows.js';
import { GridItem, FileTipCard } from './views/grid.js';
import { ThumbIcon } from './views/thumb.js';
import { AccessMark } from './views/access-mark.js';
import { RowActions } from './views/row-actions.js';
import { compareName } from '../../shared/types.js';
import { useDirPreload } from './use-dir-preload.js';
import { useFsData } from './use-fs-data.js';
import { useDirSizes, formatDirSize } from './use-dir-sizes.js';
import { useFsStatus } from './use-fs-status.js';
import { useFsFavorites } from './use-fs-favorites.js';
import { useFsContextMenu } from './use-fs-context-menu.js';
import { useFsDrag } from './use-fs-drag.js';
import { WcNotice } from './wc-notice.js';
import { useWcConflicts, useConflictLookup, tcState } from './use-wc-conflicts.js';
import { useCopyPaste } from './use-file-transfer.js';
import { UploadConflictModal } from './upload-conflict.js';
import { ModuleIndexDialog } from './module-index.js';
import { DescDialog } from './desc-dialog.js';
import { StatusIncompleteBanner } from './status-incomplete-banner.js';
import { DirVcsBanner, loadDismissedDirs, dismissDirVcsBanner } from './dir-vcs-banner.js';
import { ChmodDialog, type ChmodResult } from './chmod-dialog.js';
import type { RenderPickDir } from './archive-dialog.js';
import { useFsArchive } from './use-fs-archive.js';
import { BatchRenameDialog, type BatchRenameItem } from './batch-rename-dialog.js';
import { CleanupDialog } from './cleanup-dialog.js';
import { GridSizePopover, type GridSize } from './views/grid-size-popover.js';

/** 磁盘存在且可改名（renameItem 内部按状态分流：?/I 走磁盘改名，其余走 svn/git move）：
 *  干净 / M / A / C / ? / I（D 已删调度、R/~/U 调度中或磁盘不在 → 均不可改名） */
/** 有版本库内容（可从版本库移除，非添加/删除调度中）：干净 / M / C（A 添加调度用"还原=取消添加"，D 删除调度不再移除） */
/** 重命名菜单项：不在版本库（?/I）→ 磁盘改名（无命令预览）；版本化 → svn/git move（占位预览，新名弹窗输入） */
import { IgnoreModal } from './ignore-modal.js';
import { FavDirsModal } from './fav-dirs.js';
import { isRunnableExecutable, isArchiveFile, isBinaryFile, isImageFile, isKnownTextFile, isImeComposing, mediaKindOf, officeKindOf } from '../shared/utils.js';
import { formatFileSize } from '../shared/format-size.js';
import { ModalShell } from '../ui/modal-shell.js';
import { FormRow } from '../ui/ui.js';
import { ConfirmModal } from '../ui/prompt.js';
import {
  takePendingSession,
  OPEN_SESSION_EVENT,
  takePendingDir,
  OPEN_DIR_EVENT,
  loadListPos,
  saveListPos,
  listDraftRels,
  DRAFT_CHANGED_EVENT,
  type FileSession,
  type PendingDir,
} from '../shared/file-sessions.js';
import { PreviewPane } from './views/preview/preview-pane.js';

interface Props {
  tick: number;
  /** 当前视图是否激活（视图常驻挂载、display 切换；键盘监听只在激活时生效，防止隐藏时按键穿透误改状态） */
  active: boolean;
  repoType: 'svn' | 'git' | 'dir';
  /** false = 文件夹项目（无版本控制）：不渲染状态徽标、不显示状态筛选（默认 true） */
  statusEnabled?: boolean;
  /** 远程访问且共享允许远程终端：右键菜单显示「终端（在服务器上执行）」 */
  remoteTerminalAllowed?: boolean;
  /** 本机是否真的在跑 SSH 服务（服务端探测）：false 时右键不显示「SSH 终端（完整交互）」 */
  sshAvailable?: boolean;
  /** 打开应用内终端面板（dir 相对仓库根，空 = 当前浏览目录；run = 打开后自动执行的命令） */
  onOpenTerminal?: (dir: string, run?: string) => void;
  /** 打开 Web SSH 终端（完整 PTY，自动进入 dir；prefill = 预输入命令，不自动执行） */
  onOpenSshTerminal?: (dir: string, prefill?: string) => void;
  /** 仓库根（切换仓库时重置浏览位置，避免残留上次目录） */
  repoRoot?: string | null;
  /** 操作范围(相对仓库根):大仓库打开的子项目,浏览从这里开始 */
  startRel?: string | null;
  /** 远程访问（由组合根传入）：右键菜单不提供「在本机启动外部程序」 */
  remote?: boolean;
  /** 共享只读（远程访客）：禁止拖入上传——后端同样会 403，前端提前拦下并提示原因 */
  shareReadOnly?: boolean;
  onAction: (op: 'add' | 'revert' | 'delete' | 'commit' | 'fs-delete' | 'move' | 'fs-move', paths: string[], keep?: boolean) => void;
  onDiff: (path: string) => void;
  /** 打开历史视图：isDir 决定目录还原走反向合并（确认框/命令预览按它区分） */
  onLog: (path: string, isDir?: boolean) => void;
  onCommitSelect: (dir: string, dirLabel: string) => void;
  onUpdateDir: (dir: string) => void;
  onToast: (msg: string, err?: boolean) => void;
  /** 当前浏览目录变化时上报（App 记住"文件夹视图停在哪"，切「历史」时按它过滤） */
  onDirChange?: (dir: string) => void;
  /** 从对比视图进入的全屏退出时：回到对比视图 */
  onReturnToDiff?: () => void;
  /** 打开「打开项目」弹窗（可带起始目录）：大项目建议把子项目单独打开 */
  onOpenProject?: (startDir?: string) => void;
  /** 目录项目里识别到当前浏览目录属于 SVN/Git 项目：一键用该目录打开成正式项目 */
  onOpenProjectDir?: (absDir: string) => void;
  /** 服务端是否支持修改权限（Linux/WSL；网格悬浮卡据此显示切换视图提示） */
  chmodSupported?: boolean;
  /** 目录选择弹窗（由 shell 组合根注入；filesystem 域不直接引用 repo 域的弹窗） */
  renderPickDir?: RenderPickDir;
}



/** 「键盘操作提示已看过」的本地标记：首次进文件视图展示 5 秒后收起，之后只在 ⌨ 悬浮里看 */
const KEY_HINT_SEEN = 'svngit:fs-key-hint-seen';

export function FsView(props: Props) {
  /** 挂载时读取该项目上次的列表位置（切项目回来 / 胶囊恢复）；切换项目时组件重挂载会重新读 */
  const [initialListPos] = useState(() => (props.repoRoot ? loadListPos(props.repoRoot) : null));
  /** 挂载时恢复的初始目录（项目上次浏览位置；超出操作范围则回退到 startRel） */
  const [initialDir] = useState(() => {
    const saved = initialListPos;
    const base = props.startRel ?? '';
    if (saved && (!base || saved.dir === base || saved.dir.startsWith(base + '/'))) return saved.dir;
    return props.startRel ?? '';
  });
  const [dir, setDir] = useState(initialDir);
  /** 目录项目横幅：已关闭的目录绝对路径（localStorage 按目录记住） */
  const [dismissedDirs, setDismissedDirs] = useState<Set<string>>(loadDismissedDirs);
  /** 列表/树/网格共用的滚动容器：记住滚动位置、恢复上次位置 */
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  /** 待恢复的列表滚动位置（挂载或胶囊恢复时设置；列表渲染出来后应用一次） */
  const restoreScrollRef = useRef<number | null>(initialListPos?.scrollTop ?? null);
  /** 预览是否打开：onListScroll 据此忽略隐藏容器的伪滚动事件（别把位置冲成 0） */
  const previewOpenRef = useRef(false);
  /** 打开预览前的列表滚动位置（返回时校准用；单独存一份，避免隐藏期间被冲掉） */
  const topBeforePreviewRef = useRef(0);
  const scrollSaveRaf = useRef(0);
  const dirRef = useRef(dir);
  dirRef.current = dir;
  const lastDirRef = useRef(dir);

  /** 绑定滚动容器：有暂存位置就等列表渲染出来后应用一次 */
  const attachListScroll = (el: HTMLDivElement | null) => {
    listScrollRef.current = el;
    if (!el) return;
    const top = restoreScrollRef.current;
    if (top == null) return;
    restoreScrollRef.current = null;
    let tries = 0;
    const apply = () => {
      if (listScrollRef.current !== el) return;
      // 内容还没渲染到足够高时先等（数据两阶段加载）；最多等约 30 帧
      if (el.scrollHeight >= top + el.clientHeight || tries++ > 30) {
        el.scrollTop = top;
        return;
      }
      requestAnimationFrame(apply);
    };
    requestAnimationFrame(apply);
  };
  /** 滚动时记住位置（每帧最多写一次；目录变化在下面的 effect 里记住） */
  const onListScroll = () => {
    if (previewOpenRef.current) return; // 预览打开期间列表隐藏：忽略浏览器可能派发的伪滚动
    lastScrollTopRef.current = listScrollRef.current?.scrollTop ?? 0;
    if (!props.repoRoot || scrollSaveRaf.current) return;
    scrollSaveRaf.current = requestAnimationFrame(() => {
      scrollSaveRaf.current = 0;
      saveListPos(props.repoRoot!, { dir: dirRef.current, scrollTop: listScrollRef.current?.scrollTop ?? 0 });
    });
  };
  useEffect(
    () => () => {
      if (scrollSaveRaf.current) cancelAnimationFrame(scrollSaveRaf.current);
    },
    [],
  );
  /** 切目录：把新目录记下来（滚动位置从顶部开始） */
  useEffect(() => {
    if (!props.repoRoot) return;
    if (lastDirRef.current === dir) return;
    lastDirRef.current = dir;
    lastScrollTopRef.current = 0;
    saveListPos(props.repoRoot, { dir, scrollTop: 0 });
  }, [dir, props.repoRoot]);

  /** 恢复预览期间保持：数据层加载/切项目会 setPreview(null)，别把刚恢复的预览关掉 */
  const keepPreviewRef = useRef(false);

  /** 应用一个挂起会话：打开文件并恢复模式/草稿/位置（同项目、跨项目共用） */
  const applySession = useCallback(
    (p: FileSession) => {
      // 不属于当前项目（切换失败/打开的仓库根不同）：忽略，会话仍留在胶囊里可重试
      if (!props.repoRoot || p.root !== props.repoRoot) return;
      // 会话只负责打开预览：**不改文件列表目录与滚动位置**——用户可能正停在别的目录里，
      // 关闭预览时自然回到点击胶囊前的目录和位置（打开预览的 effect 已记下当前列表滚动）
      keepPreviewRef.current = true;
      // 兜底：二进制（pdf/zip 等）不能内嵌预览——当文本读会把大文件拖死。
      // 音视频有自己的媒体预览（mediaKindOf），不在这条拦截里
      if (!isImageFile(p.rel) && !officeKindOf(p.rel) && !mediaKindOf(p.rel) && isBinaryFile(p.rel)) return;
      setPreview({
        name: p.name,
        rel: p.rel,
        // 恢复条目状态码：未版本化（?）/忽略（I）等状态决定预览工具栏显示哪些操作（如「追溯」）
        ...(p.code !== undefined ? { code: p.code } : null),
        // 图片必须带 img：原来没传，双击能正常看的图片从胶囊打开会被当文本读（卡死）
        ...(isImageFile(p.rel) ? { img: true } : null),
        ...(mediaKindOf(p.rel) ? { media: mediaKindOf(p.rel)! } : null),
        ...(isArchiveFile(p.rel) ? { archive: true } : null),
        ...(p.worktree ? { worktree: true } : null),
        restore: {
          mode: p.mode,
          line: p.line,
          scrollTop: p.scrollTop,
          page: p.page,
          scrollLeft: p.scrollLeft,
          // 音视频：跳回进度并还原播放状态/音量/倍速
          time: p.time,
          playing: p.playing,
          volume: p.volume,
          muted: p.muted,
          rate: p.rate,
        },
        full: p.full,
        fromDiff: p.fromDiff,
      });
      // 胶囊保留：点开只是恢复现场，只有右键「删除」才移除会话
    },
    [props.repoRoot],
  );

  /** 跨项目恢复：切换后本组件重挂载，取出待打开的文件快照 */
  useEffect(() => {
    const p = takePendingSession();
    if (p) applySession(p);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 挂载时消费一次
  }, []);

  /** 同项目恢复：胶囊点击派发事件，直接打开（不切项目、不重挂载） */
  useEffect(() => {
    const onOpen = (e: Event) => {
      const p = (e as CustomEvent<FileSession>).detail;
      if (p) applySession(p);
    };
    window.addEventListener(OPEN_SESSION_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SESSION_EVENT, onOpen);
  }, [applySession]);
  const [sel, setSel] = useState<FsEntry | null>(null);
  /** 修改权限弹窗目标（详情卡片「修改权限…」） */
  const [chmodTarget, setChmodTarget] = useState<{
    rel: string;
    name: string;
    isDir: boolean;
    mode: number;
    owner?: string;
    needSudo: boolean;
    currentUser?: string;
    permClass?: 'owner' | 'group' | 'other';
  } | null>(null);
  // 预览目标（文本/图片等实际内容与 md/blame/搜索状态都在 PreviewPane 内；此处只做开关与目标，供目录切换/刷新时关闭）
  const [preview, setPreview] = useState<{
    name: string;
    rel: string;
    img?: boolean;
    media?: 'audio' | 'video';
    archive?: boolean;
    code?: string;
    line?: number;
    worktree?: boolean;
    /** 从挂起会话恢复：打开后切到对应模式并定位（媒体另带进度/播放状态/音量/倍速） */
    restore?: {
      mode: 'raw' | 'md' | 'html' | 'editing';
      line?: number;
      scrollTop?: number;
      page?: number;
      scrollLeft?: number;
      time?: number;
      playing?: boolean;
      volume?: number;
      muted?: boolean;
      rate?: number;
    };
    /** 打开即全屏（对比视图「全屏」复用文件预览） */
    full?: boolean;
    /** 从对比视图进入：退出全屏时返回对比 */
    fromDiff?: boolean;
  } | null>(null);
  // 供 onListScroll 判断（内联箭头函数在渲染时重建，读到的始终是最新值）
  previewOpenRef.current = Boolean(preview);
  /** 列表/网格最后一次滚动位置（内存实时跟踪）：预览打开时视图容器隐藏（display:none），
   *  返回时据此校准滚动位置（个别浏览器隐藏期间可能把 scrollTop 置 0） */
  const lastScrollTopRef = useRef(0);
  const prevPreviewRef = useRef<typeof preview>(null);
  const [showHidden, setShowHidden] = useState(false);
  /** 单条「说明」编辑弹窗目标（右键文件/文件夹「添加/修改说明…」） */
  const [descEdit, setDescEdit] = useState<{ rel: string; name: string; desc: string } | null>(null);
  const [filters, setFilters] = useState<Set<Filter>>(new Set());
  const [mode, setMode] = useState<Mode>('browse');
  /** 路径跳转输入（Ctrl+L；null = 不在编辑） */
  const [pathEdit, setPathEdit] = useState<string | null>(null);
  /** 批量重命名弹窗的条目（null = 未打开） */
  const [batchRenameItems, setBatchRenameItems] = useState<BatchRenameItem[] | null>(null);
  /** 清理助手弹窗开关 */
  const [cleanupOpen, setCleanupOpen] = useState(false);
  /** 网格图标大小档位（localStorage 持久化） */
  const [gridSize, setGridSize] = useState<GridSize>(() => {
    try {
      const v = localStorage.getItem('svngit:fs-grid-size');
      return v === 's' || v === 'l' ? v : 'm';
    } catch {
      return 'm';
    }
  });
  /** 「浏览」按钮悬浮/点击弹出的网格大小选择浮层位置（null = 收起） */
  const [gridSizePop, setGridSizePop] = useState<{ x: number; y: number } | null>(null);
  const gridPopOpenTimer = useRef<number | null>(null);
  const gridPopCloseTimer = useRef<number | null>(null);
  const clearGridPopTimers = () => {
    if (gridPopOpenTimer.current != null) {
      window.clearTimeout(gridPopOpenTimer.current);
      gridPopOpenTimer.current = null;
    }
    if (gridPopCloseTimer.current != null) {
      window.clearTimeout(gridPopCloseTimer.current);
      gridPopCloseTimer.current = null;
    }
  };
  useEffect(() => () => clearGridPopTimers(), []);
  const openGridPopAt = (el: HTMLElement, delay = 200) => {
    if (gridPopCloseTimer.current != null) {
      window.clearTimeout(gridPopCloseTimer.current);
      gridPopCloseTimer.current = null;
    }
    if (gridPopOpenTimer.current != null) return;
    gridPopOpenTimer.current = window.setTimeout(() => {
      gridPopOpenTimer.current = null;
      const r = el.getBoundingClientRect();
      const POP_W = 264;
      const x = Math.min(Math.max(8, r.left), window.innerWidth - POP_W - 8);
      setGridSizePop({ x, y: r.bottom + 4 });
    }, delay);
  };
  const cancelGridPopOpen = () => {
    if (gridPopOpenTimer.current != null) {
      window.clearTimeout(gridPopOpenTimer.current);
      gridPopOpenTimer.current = null;
    }
  };
  const scheduleGridPopClose = () => {
    cancelGridPopOpen();
    if (gridPopCloseTimer.current != null) window.clearTimeout(gridPopCloseTimer.current);
    gridPopCloseTimer.current = window.setTimeout(() => {
      gridPopCloseTimer.current = null;
      setGridSizePop(null);
    }, 150);
  };
  const cancelGridPopClose = () => {
    if (gridPopCloseTimer.current != null) {
      window.clearTimeout(gridPopCloseTimer.current);
      gridPopCloseTimer.current = null;
    }
  };
  const pickGridSize = (size: GridSize) => {
    setGridSize(size);
    try {
      localStorage.setItem('svngit:fs-grid-size', size);
    } catch {
      /* ignore */
    }
    clearGridPopTimers();
    setGridSizePop(null);
    if (mode !== 'browse') switchView('browse');
  };
  // 浮层打开时：点击外部 / Esc 收起
  useEffect(() => {
    if (!gridSizePop) return;
    const onDown = (e: MouseEvent): void => {
      const el = e.target as HTMLElement | null;
      if (el?.closest('.grid-size-pop') || el?.closest('.browse-btn')) return;
      if (gridPopOpenTimer.current != null) window.clearTimeout(gridPopOpenTimer.current);
      if (gridPopCloseTimer.current != null) window.clearTimeout(gridPopCloseTimer.current);
      gridPopOpenTimer.current = null;
      gridPopCloseTimer.current = null;
      setGridSizePop(null);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (gridPopOpenTimer.current != null) window.clearTimeout(gridPopOpenTimer.current);
      if (gridPopCloseTimer.current != null) window.clearTimeout(gridPopCloseTimer.current);
      gridPopOpenTimer.current = null;
      gridPopCloseTimer.current = null;
      setGridSizePop(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [gridSizePop]);
  // 过滤激活时记住原视图（取消过滤恢复）
  const prevModeRef = useRef<Mode>(mode);
  // 多选：rel 集合（Ctrl 点选 / Shift 范围选 / 浏览模式拖拽框选）；右键项在集合内时菜单作用于整个集合
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** 供键盘监听（Delete 多选范围）读最新选中集合（effect 不随 selected 重挂） */
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const shiftAnchorRef = useRef<string | null>(null); // Shift 范围选择锚点（上次单击项）
  const [focusIndex, setFocusIndex] = useState(0);
  // 网格目录悬浮提示（替代原生 title：状态字母带颜色、紧凑排列）
  const [tip, setTip] = useState<{ x: number; y: number; name: string; isDir?: boolean; count?: number; size?: number; mtime?: string; perm?: string; owner?: string; mode?: number; dirSizeText?: string; desc?: string; code?: string; codes?: string[]; miss?: boolean; nestedWc?: boolean; draft?: boolean; isSymlink?: boolean; linkTarget?: string; linkBroken?: boolean; tc?: { state: 'missing' | 'present' | 'unknown'; inner?: boolean; innerCount?: number }; tcItem?: { fromRev?: string; fromAuthor?: string; fromDate?: string } } | null>(null);
  /** 忽略写入去向的说明（JSX 用；状态本身在 useIgnoreFlow 里）。每次渲染重建，故可直接 t() */
  const IGNORE_WHERE_LABEL: Record<'gitignore' | 'global' | 'exclude', string> = {
    // 仓库 .gitignore（随仓库分发）
    gitignore: t('fs.ignoreWhere.gitignore'),
    // 全局忽略（仅本机，所有仓库生效）
    global: t('fs.ignoreWhere.global'),
    // .git/info/exclude（仅本机本仓库）
    exclude: t('fs.ignoreWhere.exclude'),
  };
  /** 行数模式是否已经改过主视图（进入时记住原视图，退出恢复） */
  const lineViewActiveRef = useRef(false);
  /** 切目录（面包屑/上下级/键盘）：行数范围是当前目录，旧结果必须退出。
   *  exitLineMode 依赖 data?.dir（在数据层之后才定义），用 ref 桥接，保持这个 effect 的注册顺序。 */
  const exitLineModeRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (lineViewActiveRef.current) exitLineModeRef.current();
  }, [dir]);
  // only：显式指定选中集合（拖入上传用）——跳过"按 code 同状态全选"，只选中真正落盘的那几个
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const gridRef = useRef<HTMLDivElement | null>(null);
  const breadcrumbRef = useRef<HTMLDivElement | null>(null);

  // 树模式状态：展开集合
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // ---------- 常用文件夹：指定 + 后台递归预加载缓存（大仓库秒开） ----------
  // 预加载引擎（BFS + 并发 6 + 代际停止）抽到 useDirPreload；拉到的目录写进树缓存 nodeData。
  // 写缓存函数由 useFsData 提供（hook 顺序：预加载先于数据层，用 ref 桥接）。
  const nodeDataWriterRef = useRef<((d: string, r: FsData) => void) | null>(null);
  const { preload, preloadDir, prefetchChildren, resetPreload } = useDirPreload((d, r) => {
    nodeDataWriterRef.current?.(d, r);
  });
  const {
    favs,
    favModal,
    setFavModal,
    saveFavs,
    onRepoSwitch,
    moduleIndexModal,
    setModuleIndexModal,
    loadModuleIndex,
    descOf,
  } = useFsFavorites({
    repoRoot: props.repoRoot ?? undefined,
    repoType: props.repoType,
    onToast: props.onToast,
    preloadDir,
    resetPreload,
  });

  // 数据层需要状态聚合的 refreshCodes / scanCodes，而状态聚合又需要数据层的 setter：
  // 用 ref 桥接，保持两者的稳定引用（与原先 load 的依赖行为一致）。
  const refreshCodesRef = useRef<(cur: string, deep?: boolean) => Promise<void> | void>(() => {});
  const scanCodesRef = useRef<(cur: string, deep: boolean) => void>(() => {});
  const refreshCodes = useCallback((cur: string, deep = false) => refreshCodesRef.current(cur, deep), []);
  const scanCodes = useCallback((cur: string, deep: boolean) => scanCodesRef.current(cur, deep), []);
  // load 在 ENOENT 时要清残留定位；useFsLocate 在本组件下方才声明，用 ref 桥接最新 setter。
  const clearPendingLocateRef = useRef<() => void>(() => {});
  const clearPendingLocate = useCallback(() => clearPendingLocateRef.current(), []);

  // 目录数据层：两阶段加载、节点缓存、跨项目 LRU、tick 刷新与 30 秒轮询
  const dataLayer = useFsData({
    active: props.active,
    tick: props.tick,
    mode,
    repoType: props.repoType,
    repoRoot: props.repoRoot ?? undefined,
    startRel: props.startRel,
    initialDir,
    dir,
    setDir,
    expanded,
    setSel,
    setPreview,
    // 从胶囊恢复的预览：数据层加载期间不要关
    keepPreview: () => keepPreviewRef.current,
    clearPendingLocate,
    refreshCodes,
    scanCodes,
    prefetchChildren,
    preload,
    onRepoSwitch,
  });
  // 预加载落缓存：打上 light 标记，真正进入目录时要补一次完整数据（见 load 的缓存分支）
  nodeDataWriterRef.current = (d, r) => {
    dataLayer.setNodeData((m) => new Map(m).set(d, { ...r, light: true }));
  };
  const { refreshCodes: refreshCodesImpl, scanCodes: scanCodesImpl, scanState } = useFsStatus({
    setNodeData: dataLayer.setNodeData,
    setData: dataLayer.setData,
  });
  refreshCodesRef.current = refreshCodesImpl;
  scanCodesRef.current = scanCodesImpl;
  const { data, nodeData, error, setError, fsLoading, bigTip, load, loadNode, invalidateCache, reloadOpenNodes } = dataLayer;

  /** 预览打开/关闭的状态切换：
   *  - 打开（列表 → 预览）：视图容器已常驻（仅 display:none 隐藏，见下方 JSX），记下当前滚动位置；
   *    胶囊恢复（applySession）已指定 restoreScrollRef 时保留它的精确位置
   *  - 关闭（预览 → 列表）：校准滚动位置（隐藏期间个别浏览器可能把 scrollTop 清零），
   *    并**静默刷新当前目录**——检测期间外部新增/删除的文件，没变化时界面不动 */
  useEffect(() => {
    const was = prevPreviewRef.current;
    prevPreviewRef.current = preview;
    if (!was && preview) {
      // 打开预览：记下当前的列表滚动位置（胶囊恢复指定的 restoreScrollRef 优先）
      topBeforePreviewRef.current = restoreScrollRef.current ?? lastScrollTopRef.current;
      restoreScrollRef.current = null;
      return;
    }
    if (was && !preview) {
      const top = topBeforePreviewRef.current;
      // 用户手动滚动过（滚轮/触摸）就不再抢滚动位置；否则静默刷新期间浏览器的滚动锚定
      // 可能把位置挪走，这里在刷新完成后再校准回返回前的原位
      let userMoved = false;
      const cancel = (): void => {
        userMoved = true;
      };
      window.addEventListener('wheel', cancel, { passive: true, once: true });
      window.addEventListener('touchstart', cancel, { passive: true, once: true });
      const restore = (): void => {
        if (userMoved) return;
        const el = listScrollRef.current;
        if (el && Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
      };
      requestAnimationFrame(restore);
      if (props.repoRoot) {
        void Promise.resolve(load(dirRef.current, true, true)).finally(() => {
          window.removeEventListener('wheel', cancel);
          window.removeEventListener('touchstart', cancel);
          requestAnimationFrame(restore);
        });
      } else {
        window.removeEventListener('wheel', cancel);
        window.removeEventListener('touchstart', cancel);
      }
    }
  }, [preview, load, props.repoRoot]);

  // 有未保存草稿的文件（相对仓库根的 rel 集合）：编辑内容自动存本地草稿，磁盘文件本身还没写，
  // 列表大小照磁盘显示（可能 0 B）会让人以为数据丢了——列表/网格据此标「未保存」（用户实报）。
  // 草稿增删时 saveFileDraft/clearFileDraft 发事件，这里重算（只读 key 不读正文，开销很小）。
  const [draftRels, setDraftRels] = useState<Set<string>>(new Set());
  useEffect(() => {
    const root = props.repoRoot ?? data?.root ?? '';
    if (!root) {
      setDraftRels(new Set());
      return;
    }
    const sync = () => setDraftRels(listDraftRels(root));
    sync();
    window.addEventListener(DRAFT_CHANGED_EVENT, sync);
    return () => window.removeEventListener(DRAFT_CHANGED_EVENT, sync);
  }, [props.repoRoot, data?.root]);

  // 文件搜索（工具栏）：防抖查询 + 结果下拉状态收于 useFileSearch；行数模式另走 useLineScan
  const search = useFileSearch(data?.dir ?? '');
  const lineScan = useLineScan(data?.dir ?? '');
  const line = useLineRows(lineScan.tree, showHidden);
  /** 取稳定的动作函数：hook 返回的对象每次渲染都是新的，直接进依赖数组会让 lint 追着对象跑 */
  const { scan: scanLines, reset: resetLineScan } = lineScan;
  const { toggleCollapsed: toggleLineCollapsed } = line;
  const exitSearchLineMode = search.exitLineMode;
  /** 行数结果是否接管主列表区（开始扫描后成立；选中行数模式但还没确认时不成立） */
  const lineActive = search.mode === 'lineCount' && lineScan.started;

  /** 点「确定」：先记原视图并切树，再发扫描；状态过滤与行数互斥（进入前清掉） */
  const startLineScan = useCallback(
    (condition: LineCondition) => {
      if (!lineViewActiveRef.current) {
        lineViewActiveRef.current = true;
        prevModeRef.current = mode;
      }
      if (filters.size > 0) setFilters(new Set());
      if (mode !== 'tree') setMode('tree');
      scanLines(condition);
    },
    [mode, filters, scanLines]
  );
  /** 只退出行数扫描与它改过的视图，不动搜索框模式（模式菜单切走时由调用方再 setMode） */
  const onLineExit = useCallback(() => {
    resetLineScan();
    if (lineViewActiveRef.current) {
      lineViewActiveRef.current = false;
      setMode(prevModeRef.current);
    }
  }, [resetLineScan]);
  /** 完整退出：同时清空阈值输入并把搜索框切回上一个文本模式（Esc / 头部「全部」） */
  const exitLineMode = useCallback(() => {
    onLineExit();
    exitSearchLineMode();
  }, [onLineExit, exitSearchLineMode]);
  exitLineModeRef.current = exitLineMode;

  // 树冲突诊断（需要时才联网问服务器）：横幅与条目角标**共用同一份结果**，不再各查一遍。
  // 条目级 treeConflicted 来自 /api/fs 的 status（本地就知道），这里只负责补"服务器上还在不在"。
  //
  // **基准必须跟视图对齐**：树模式从仓库根长起、行 rel 相对仓库根；列表/网格模式的行 rel 相对 dir。
  // 混用会让树模式拿错目录的清单去匹配（冲突角标退成灰、点 ⚠ 定位落空——实报过）。
  const viewDir = mode === 'tree' ? '' : dir;
  const diag = useWcConflicts((mode === 'tree' ? nodeData.get('') : data) ?? undefined, viewDir, props.tick);
  const conflictLookup = useConflictLookup(diag, viewDir);

  // 首次进入的键盘操作提示：常驻占一行太浪费，展示 5 秒后收起并记住（之后只在 ⌨ 悬浮提示里）
  const [showKeyHint, setShowKeyHint] = useState(() => {
    try {
      return localStorage.getItem(KEY_HINT_SEEN) !== '1';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    if (!showKeyHint) return;
    const timer = setTimeout(() => {
      setShowKeyHint(false);
      try {
        localStorage.setItem(KEY_HINT_SEEN, '1');
      } catch {
        /* 隐私模式等写不了：每次进都提示一遍，不影响功能 */
      }
    }, 5000);
    return () => clearTimeout(timer);
  }, [showKeyHint]);

  // 树模式：扁平化可见行
  const visibleRows = useMemo<VisibleRow[]>(() => {
    if (mode !== 'tree') return [];
    const rows: VisibleRow[] = [];
    const walk = (d: string, depth: number) => {
      const nd = nodeData.get(d);
      if (!nd) return;
      let list = filterEntries(nd.entries.filter((e) => showHidden || !e.name.startsWith('.')), filters);
      list = list
        .slice()
        .sort((a, b) => Number(b.isDir) - Number(a.isDir) || codeRank(b.code) - codeRank(a.code) || compareName(a.name, b.name));
      for (const e of list) {
        const rel = d ? `${d}/${e.name}` : e.name;
        const open = e.isDir && expanded.has(rel);
        rows.push({
          rel,
          name: e.name,
          code: e.code,
          isDir: e.isDir,
          size: e.size,
          mtime: e.mtime,
          count: e.count,
          codes: e.codes,
          depth,
          open,
          locked: nd.selfLocked?.includes(rel),
          miss: e.miss,
          tc: tcState(e, rel, conflictLookup),
          treeConflicted: e.treeConflicted,
          readable: e.readable,
          writable: e.writable,
          isSymlink: e.isSymlink,
          linkTarget: e.linkTarget,
          linkBroken: e.linkBroken,
        });
        if (e.isDir && open) walk(rel, depth + 1);
      }
    };
    walk('', 0);
    return rows;
  }, [nodeData, expanded, showHidden, filters, mode, conflictLookup]);

  // 树模式：展开/收起目录
  const toggleExpand = useCallback(
    (rel: string) => {
      if (!expanded.has(rel)) {
        setExpanded((s) => new Set(s).add(rel));
        void loadNode(rel);
      } else {
        setExpanded((s) => {
          const n = new Set(s);
          n.delete(rel);
          return n;
        });
      }
    },
    [expanded, loadNode]
  );

  /** 目录展开/收起：行数树与普通树各有一套折叠集合，按当前模式分派 */
  const toggleRowExpand = useCallback(
    (rel: string) => {
      if (lineActive) toggleLineCollapsed(rel);
      else toggleExpand(rel);
    },
    [lineActive, toggleLineCollapsed, toggleExpand]
  );

  /** 列表模式表头排序（点击列名切换；记住选择，刷新后保留）。目录始终置顶（见 sortListEntries）。 */
  const [sort, setSort] = useState<FsSort>(loadFsSort);
  const toggleSort = (key: FsSortKey) => {
    setSort((prev) => {
      const next: FsSort = prev.key === key ? { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' };
      saveFsSort(next);
      return next;
    });
  };

  // 列表模式条目
  const listEntries = useMemo(() => {
    if (!data) return [];
    const list = filterEntries(data.entries.filter((e) => showHidden || !e.name.startsWith('.')), filters);
    return sortListEntries(list, sort);
  }, [data, showHidden, filters, sort]);

  /** 选中项的完整相对路径：树行带 relPath（嵌套完整路径），列表/网格按当前目录拼 */
  const selRel = (e: FsEntry): string => {
    const rp = (e as FsEntry & { relPath?: string }).relPath;
    return rp ?? (data?.dir ? `${data.dir}/${e.name}` : e.name);
  };

  /** 目录项的总大小：列表/网格为当前目录所有目录；树/过滤树/行数树按需只统计选中目录（详情面板用） */
  const dirRelsForSize = useMemo(() => {
    const out: string[] = [];
    if (mode !== 'tree') {
      const prefix = data?.dir ? `${data.dir}/` : '';
      for (const e of listEntries) if (e.isDir && !e.miss) out.push(`${prefix}${e.name}`);
    }
    if (sel?.isDir && !sel.miss) {
      const rel = (sel as FsEntry & { relPath?: string }).relPath ?? (data?.dir ? `${data.dir}/${sel.name}` : sel.name);
      if (!out.includes(rel)) out.push(rel);
    }
    return out;
  }, [mode, listEntries, data?.dir, sel]);
  /** 列表条目签名作为目录大小的重置条件：条目增删/改大小或时间（如移动进文件夹）后重算；
   *  仅状态角标刷新（内容未变）不重扫 */
  const dirSizeResetKey = useMemo(() => {
    const sig = (data?.entries ?? []).map((e) => `${e.name}:${e.isDir ? 'd' : e.size}:${e.mtime ?? ''}`).join('|');
    return `${props.tick}:${data?.dir ?? ''}:${sig}`;
  }, [data, props.tick]);
  const dirSizes = useDirSizes({
    root: props.repoRoot ?? data?.root ?? null,
    dirs: dirRelsForSize,
    resetKey: dirSizeResetKey,
  });

  /** 图片预览导航：当前目录可见图片（按当前排序/过滤），供上一张/下一张、键盘 ←/→ 与缩略图条 */
  const imageNav = useMemo(() => {
    if (!preview?.img || !data) return undefined;
    const dirPrefix = data.dir ? `${data.dir}/` : '';
    const items = listEntries
      .filter((e) => !e.isDir && !e.miss && e.code !== '!' && isImageFile(e.name))
      .map((e) => ({ name: e.name, rel: dirPrefix + e.name, size: e.size, mtime: e.mtime }));
    const index = items.findIndex((it) => it.rel === preview.rel);
    if (index < 0) return undefined;
    return {
      items,
      index,
      onSelect: (it: { name: string; rel: string; size: number; mtime: string }) => {
        setPreview({ name: it.name, rel: it.rel, img: true });
      },
    };
  }, [preview?.img, preview?.rel, data, listEntries]);

  // 过滤树（仅修改/仅新文件/仅删除）：拉取+折叠+扁平行由 useFilterTree 管理
  const ft = useFilterTree(data?.dir ?? '', filters, props.tick, showHidden);
  /** 过滤树双击文件 → 跳转到所在文件夹并选中（清除过滤恢复原视图） */
  const jumpToFile = (rel: string) => {
    const idx = rel.lastIndexOf('/');
    const parent = idx >= 0 ? rel.slice(0, idx) : '';
    setDir(parent);
    setPendingLocate(null); // 用户主动跳转：取消残留的定位（否则数据变化会被旧定位拽回）
    setSelected(new Set([rel]));
    setFocusIndex(0);
    setFilters(new Set());
    setMode(prevModeRef.current);
  };

  /** 行数树双击文件 → 退出行数模式，跳到所在目录并选中（与过滤树同一套「跳回去看」心智） */
  const jumpToLineFile = (rel: string) => {
    exitLineMode();
    const idx = rel.lastIndexOf('/');
    setDir(idx >= 0 ? rel.slice(0, idx) : '');
    setPendingLocate(null);
    setSelected(new Set([rel]));
    setFocusIndex(0);
    setFilters(new Set());
  };

  /** 树里展开/折叠一个目录：普通树走 toggleExpand，过滤树/行数树本地折叠（数据已全量） */
  const toggleTreeDir = (rel: string, filtered: boolean, lineMode: boolean) => {
    if (lineMode) {
      toggleLineCollapsed(rel);
    } else if (filtered) {
      ft.setCollapsed((s) => {
        const n = new Set(s);
        if (n.has(rel)) n.delete(rel);
        else n.add(rel);
        return n;
      });
    } else {
      toggleExpand(rel);
    }
  };

  /** 树行渲染（树列表、过滤树、行数树共用；filtered=true 时目录点击折叠、双击文件跳转）。
   *  lineMode=true 时状态角标只做展示：行数树的行不在 nodeData 里，点击定位会落到背后的普通树。
   *  key 必须是 rel：不写 key 时 React 按下标复用行实例，折叠/展开/换过滤后行内组件状态
   *  （如图片缩略图的"加载失败"标记）会串到别的文件上——顺带修掉的既有隐患 */
  const renderTreeRow = (row: VisibleRow, i: number, filtered: boolean, lineMode = false) => (
    <TreeRow
      key={row.rel}
      row={row}
      i={i}
      statusEnabled={props.statusEnabled !== false}
      filtered={filtered}
      focused={i === focusIndex}
      multi={selected.has(row.rel)}
      searchHit={!lineMode && search.nameResults.includes(row.rel)}
      pulse={pulseRels.includes(row.rel)}
      clipCut={cutRels.has(row.rel)}
      dragSrc={dragRels.has(row.rel)}
      draft={!row.isDir && draftRels.has(row.rel)}
      dropHover={drop.hoverDir === row.rel}
      onDragStart={(ev) => onRowDragStart(ev, row.rel, row.name, row.isDir, row.code)}
      onDragEnd={onRowDragEnd}
      renaming={inline?.kind === 'rename' && inline.rel === row.rel ? inlineInput('left', row.name) : undefined}
      desc={descOf(row.rel)}
      buttons={rowButtons(row)}
      locateBadge={lineMode ? undefined : locateBadge}
      rowRef={(el) => {
        if (el) rowRefs.current.set(row.rel, el);
        else rowRefs.current.delete(row.rel); // 行卸载（收起/切换模式）时移除，避免残留导致泄漏
      }}
      onMouseEnterRow={(ev, r) => {
        if (!ctxLocked) setFocusIndex(-1);
        else if (ctxRelRef.current === r.rel) cancelCtxClose(); // 鼠标回到右键的条目，保持菜单
        // 树行信息已行内展示（名称/描述/大小/时间），不再弹悬浮卡（网格仍保留）
      }}
      onMouseLeaveRow={() => {
        closeCtxSoon();
        setTip(null);
      }}
      onRowClick={(ev, r, idx) => {
        // 单击只选中/聚焦；目录的展开/折叠只走前面的箭头（或双击行），避免误触
        onRowClick(r.rel, idx, ev, { name: r.name, isDir: r.isDir, code: r.code, size: r.size, mtime: r.mtime, codes: r.codes, count: r.count, miss: r.miss, treeConflicted: r.treeConflicted, readable: r.readable, writable: r.writable, isSymlink: r.isSymlink, linkTarget: r.linkTarget, linkBroken: r.linkBroken, relPath: r.rel } as FsEntry);
      }}
      onToggleArrow={row.isDir ? () => toggleTreeDir(row.rel, filtered, lineMode) : undefined}
      onDoubleClick={(r) => {
        setTip(null); // 双击即关闭悬浮卡片
        if (r.miss) {
          // 缺失目录/文件：磁盘已不存在，提示右键还原
          props.onToast(r.isDir ? t('fs.missingDir') : t('fs.missingFile'), true);
          return;
        }
        if (r.isDir) {
          toggleTreeDir(r.rel, filtered, lineMode);
          return;
        }
        if (filtered) {
          if (lineMode) jumpToLineFile(r.rel);
          else jumpToFile(r.rel);
        } else {
          void openFile(r.name, r.code, r.rel);
        }
      }}
      onContextMenu={(ev, r, idx) => onRowContext(ev, { isDir: r.isDir, code: r.code, rel: r.rel, name: r.name, treeConflicted: r.treeConflicted, codes: r.codes }, idx)}
    />
  );

  const breadcrumbs = useMemo(() => {
    if (!data) return [] as { label: string; rel: string }[];
    const parts = data.dir ? data.dir.split('/') : [];
    /** 操作范围（大仓库子项目）：把它当作项目根，面包屑从这里开始显示，
     *  不再露出上层仓库根；用户主动点「根目录」/上级越界时才显示完整路径 */
    const scope = (props.startRel ?? '').replace(/^\/+|\/+$/g, '');
    if (scope && data.dir) {
      if (data.dir === scope) {
        return [{ label: scope.split('/').pop() || scope, rel: scope }];
      }
      if (data.dir.startsWith(`${scope}/`)) {
        const rest = data.dir.slice(scope.length + 1).split('/');
        const out = [{ label: scope.split('/').pop() || scope, rel: scope }];
        let acc = scope;
        for (const p of rest) {
          acc = `${acc}/${p}`;
          out.push({ label: p, rel: acc });
        }
        return out;
      }
    }
    const out = [{ label: data.root.split('/').pop() || '/', rel: '' }];
    let acc = '';
    for (const p of parts) {
      acc = acc ? `${acc}/${p}` : p;
      out.push({ label: p, rel: acc });
    }
    return out;
  }, [data, props.startRel]);

  const relOf = (e: FsEntry) => (data?.dir ? `${data.dir}/${e.name}` : e.name);

  /** 详情面板的权限详情：选中变化时按需查一次（树行/过滤树行未带权限字段时由这里补全） */
  const [selStat, setSelStat] = useState<{
    readable: boolean;
    writable: boolean;
    executable: boolean;
    supported: boolean;
    perm?: string;
    owner?: string;
    mode?: number;
    needSudo?: boolean;
    currentUser?: string;
    permClass?: 'owner' | 'group' | 'other';
  } | null>(null);
  useEffect(() => {
    if (!sel) {
      setSelStat(null);
      return;
    }
    let alive = true;
    const rel = selRel(sel);
    get
      .fileStat(rel)
      .then((r) => {
        if (alive) setSelStat(r);
      })
      .catch(() => {
        if (alive) setSelStat(null);
      });
    return () => {
      alive = false;
    };
  }, [sel, data?.dir]); // eslint-disable-line react-hooks/exhaustive-deps -- selRel 仅依赖 sel 与 data?.dir

  /** 打开文件：有变更 → diff；无变更/未版本化 → 原文预览（内容由 PreviewPane 自行读取渲染） */
  const openFile = useCallback(
    async (name: string, code: string, rel: string) => {
      keepPreviewRef.current = false; // 用户主动打开别的文件：恢复期的保护结束
      setTip(null); // 双击打开时关闭悬浮卡片（视图切换后不会再触发 mouseleave,需主动清）
      // 可运行程序（AppImage / exe / msi）：像原生文件管理器一样双击直接运行（远程访客不能启动本机程序，退回下面的提示）
      if (!props.remote && isRunnableExecutable(rel)) {
        void post
          .runExecutable(rel)
          // 已运行: {name}
          .then((x) => props.onToast(x.message ?? t('fs.menu.ranExecutable', { name }), !x.ok))
          // 运行失败: {msg}
          .catch((er: Error) => props.onToast(t('fs.menu.runFailed', { msg: er.message }), true));
        return;
      }
      // 图片文件：双击直接看图（不读文本/diff,避免二进制乱码与"不支持文本对比"提示）
      if (isImageFile(rel)) {
        setPreview({ name, rel, img: true });
        return;
      }
      // 音视频文件：原生播放器（流式 /api/media，支持 Range）
      const media = mediaKindOf(rel);
      if (media) {
        setPreview({ name, rel, media });
        return;
      }
      // 压缩包（zip / tar / tar.gz）：只读浏览条目 + 内联预览文本/图片
      if (isArchiveFile(rel)) {
        setPreview({ name, rel, archive: true });
        return;
      }
      // 办公文档（PDF / Word .docx / Excel .xlsx）：进专用预览（不走文本读取/diff，预览组件自行取文件）
      if (officeKindOf(rel)) {
        setPreview({ name, rel, code });
        return;
      }
      // 办公文档/压缩包等二进制：双击不打开（diff 无意义、原文会乱码、大文件拖死界面），提示走「打开方式…」
      if (isBinaryFile(rel)) {
        // 二进制文档：右键「打开方式…」用系统程序打开
        props.onToast(t('fs.tip.binary'), true);
        return;
      }
      // 未知扩展名（如自定义的 .tgg、无扩展名文件）：读文件头探测——
      // 是二进制就按"二进制文档"处理，别当文本打开成乱码（扩展名白名单永远列不全）
      if (!isKnownTextFile(rel)) {
        const k = await get.fileKind(rel).catch(() => null);
        if (k?.binary) {
          props.onToast(t('fs.tip.binary'), true);
          return;
        }
      }
      if (code && code !== '?' && code !== 'I') {
        props.onDiff(rel);
        return;
      }
      // 干净/未版本化/忽略文件：打开原文预览（原 get.cat 读取移到 PreviewPane；读取失败面板回调退回列表）
      setPreview({ name, rel, code });
    },
    [props]
  );

  type FsOp = 'add' | 'commit' | 'revert' | 'delete';
  const onAction = (op: FsOp, rel: string, keep?: boolean) => props.onAction(op, [rel], keep);

  // 右键菜单挂载/延迟关闭逻辑抽到 useFsContextMenu；菜单内容仍由下方 menuSvc 生成
  const { ctx, setCtx, ctxLocked, setCtxLocked, ctxRelRef, closeCtx, closeCtxSoon, cancelCtxClose, ctxPos } = useFsContextMenu();

  // 当前目录下的匹配文件名（网格/列表框选高亮；匹配集来自 useFileSearch）
  const currentMatchNames = useMemo(() => {
    if (!data) return new Set<string>();
    const prefix = data.dir ? data.dir + '/' : '';
    const set = new Set<string>();
    for (const p of search.nameResults) {
      if (p.startsWith(prefix)) {
        const rest = p.slice(prefix.length);
        if (rest && !rest.includes('/')) set.add(rest);
      }
    }
    return set;
  }, [search.nameResults, data]);

  // 定位与脉冲（角标定位 → 展开父链 → 滚动高亮 → 卡片闪烁）抽到 useFsLocate：
  // 里面含着两处竞态防护（连点令牌、目标不出现时的 3s 兜底），细节见该文件头注释
  const { setPendingLocate, pulseRels, locateBadge } = useFsLocate({
    mode,
    dir,
    visibleRows,
    listEntries,
    data,
    rowRefs,
    loadNode,
    setExpanded,
    diag,
    viewDir,
    breadcrumbRef,
    setFocusIndex,
    setSelected,
    setDir,
    relOf,
    onToast: props.onToast,
  });
  clearPendingLocateRef.current = () => setPendingLocate(null);

  /** 应用「打开所在目录」：切到文件所在目录并选中它（不打开预览） */
  const applyOpenDir = useCallback(
    (p: PendingDir) => {
      if (!props.repoRoot || p.root !== props.repoRoot) return;
      keepPreviewRef.current = false;
      setPreview(null);
      // 定位逻辑会按 rel 的父目录切目录并选中（列表/网格/树都支持）
      if (p.selectRel) setPendingLocate({ rel: p.selectRel, at: Date.now(), only: [p.selectRel] });
      else setDir(p.dir);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setter 为稳定引用
    [props.repoRoot, setPendingLocate],
  );

  /** 跨项目「打开所在目录」：切换后本组件重挂载，取出待打开的目录 */
  useEffect(() => {
    const d = takePendingDir();
    if (d) applyOpenDir(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 挂载时消费一次
  }, []);

  /** 同项目「打开所在目录」：胶囊右键派发事件，直接定位 */
  useEffect(() => {
    const onOpen = (e: Event) => {
      const d = (e as CustomEvent<PendingDir>).detail;
      if (d) applyOpenDir(d);
    };
    window.addEventListener(OPEN_DIR_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_DIR_EVENT, onOpen);
  }, [applyOpenDir]);

  // ---------- 键盘导航 ----------
  // 行数模式的结果也是树：键盘 ↑↓/Enter 走同一套行模型，不能落到背后那份普通树上
  const rows = mode === 'tree' ? (lineActive ? line.rows : visibleRows) : listEntries;
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  /** 行的相对仓库根路径：树模式的行自带 rel，列表/网格模式由当前目录 + 名称推出 */
  const rowRel = (r: (typeof rows)[number]): string => ('rel' in r ? r.rel : relOf(r));

  /** 切视图：把**当前位置**带过去（三种模式共享"当前目录 + 选中项"这个位置）。
   *  浏览/列表共用 dir 与 selected，切过去天然一致；需要显式转换的只有树：
   *  - 切到树：展开并定位当前目录（连它自己也展开——用户是"进到"这个目录里的）
   *  - 从树切走：树里选中的是**目录**就进它；是**文件**就进父目录并选中该文件 */
  const switchMode = (target: Mode) => {
    if (target === mode) return;
    if (target === 'tree') {
      setMode('tree');
      if (!dir) return; // 仓库根：树本来就从根摊开，无需定位
      setPendingLocate({ rel: dir, at: Date.now() });
      setExpanded((s) => new Set(s).add(dir));
      void loadNode(dir);
      return;
    }
    if (mode === 'tree') {
      // 跟随树里的选中项（优先选中集，其次焦点行）：树模式点哪行就是哪行
      const selRel = [...selected][0];
      const cur = selRel ? rowsRef.current.find((r) => rowRel(r) === selRel) : rowsRef.current[focusRef.current];
      if (cur) {
        const rel = rowRel(cur); // 树模式的行是 VisibleRow，但类型上是 FsEntry | VisibleRow → 统一走 rowRel
        if (cur.isDir) {
          setDir(rel); // 目录 → 直接进它
        } else {
          // 文件 → 进它的父目录，并选中这个文件（不能"进入文件"）
          setDir(rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
          setPendingLocate({ rel, at: Date.now() });
        }
      }
    }
    setMode(target);
  };
  /** 视图按钮：行数模式固定树视图，点别的视图 = 退出行数再切过去（不带走行树里的选中位置） */
  const switchView = (target: Mode) => {
    if (lineViewActiveRef.current) {
      exitLineMode();
      setMode(target);
      return;
    }
    switchMode(target);
  };
  const focusRef = useRef(focusIndex);
  focusRef.current = focusIndex;

  /** 就地编辑（新建文件夹/文件、重命名）：状态 + 提交 + 输入框 */
  const { inline, inlineInput, startCreate, startRename } = useFsInlineEdit({
    dir,
    repoType: props.repoType,
    onToast: props.onToast,
    load,
    invalidateCache,
    setPendingLocate,
    setSelected,
  });

  /** 空格快速预览焦点文件：按内容类型进预览（有修改的文件也看原文，不进 diff） */
  const previewRow = (row: VisibleRow | FsEntry) => {
    if (row.isDir) return;
    const rel = rowRel(row);
    const base = { name: row.name, rel };
    if (isImageFile(rel)) {
      setPreview({ ...base, img: true });
      return;
    }
    const media = mediaKindOf(rel);
    if (media) {
      setPreview({ ...base, media });
      return;
    }
    if (isArchiveFile(rel)) {
      setPreview({ ...base, archive: true });
      return;
    }
    if (officeKindOf(rel)) {
      setPreview({ ...base, code: row.code });
      return;
    }
    if (isBinaryFile(rel)) {
      props.onToast(t('fs.tip.binary'), true);
      return;
    }
    setPreview({ ...base, code: row.code });
  };
  /** Ctrl+L：打开路径输入（默认填入当前目录） */
  const startPathEdit = () => setPathEdit(dir);
  /** 提交路径输入：规范化（支持仓库根绝对路径）后跳转 */
  const commitPathEdit = () => {
    if (pathEdit == null) return;
    let p = pathEdit.trim().replace(/\\/g, '/');
    const rootPath = (data?.root ?? props.repoRoot ?? '').replace(/\\/g, '/');
    if (rootPath && p.startsWith(rootPath)) p = p.slice(rootPath.length);
    p = p.replace(/^\/+|\/+$/g, '').replace(/^\.\/+/, '');
    setPathEdit(null);
    setDir(p);
    setPendingLocate(null);
    setFocusIndex(0);
    if (mode === 'tree') setExpanded(new Set());
  };

  // 键盘导航（↑↓ 选择 · →/Enter 进入 · ← 返回 · Esc 关菜单）抽到 useFsKeyboard；
  // 焦点越界修正与网格模式下"焦点跟随滚动"也一并搬过去（都只服务键盘）
  useFsKeyboard({
    active: props.active,
    mode,
    dir,
    rows,
    rowsRef,
    focusIndex,
    focusRef,
    selectedRef,
    rowRel,
    gridRef,
    listRef: listScrollRef,
    ctx,
    preview,
    closeCtx,
    toggleExpand: toggleRowExpand,
    openFile,
    setFocusIndex,
    setDir,
    clearLocate: () => setPendingLocate(null),
    onSelectAll: () => {
      const rels = rowsRef.current.map((r) => rowRel(r));
      setSelected(new Set(rels));
      shiftAnchorRef.current = rels[0] ?? null;
    },
    onRename: (row) => {
      if (props.shareReadOnly) return;
      const code = row.code;
      if (!renameableCode(code)) return;
      const rel = rowRel(row);
      // 与 renameItem 同一分流：未版本化/忽略/文件夹项目 → 就地改；版本化 → 弹窗（svn/git move）
      const fsOnly = code === '?' || code === 'I' || props.repoType === 'dir';
      if (fsOnly) {
        startRename(rel);
      } else {
        props.onAction('move', [rel]);
      }
    },
    onPreview: previewRow,
    onPathInput: startPathEdit,
    onDelete: (row) => {
      if (props.shareReadOnly) return;
      const curRel = rowRel(row);
      const sel = selectedRef.current;
      const targets = sel.has(curRel) ? [...sel] : [curRel];
      const byRel = new Map(rowsRef.current.map((r) => [rowRel(r), r]));
      const rels: string[] = [];
      for (const rel of targets) {
        const r = byRel.get(rel);
        if (!r || r.miss || r.code === '!') continue;
        // 与右键菜单「移到回收站」范围一致：未版本化/忽略/文件夹项目（版本化项不走 Delete 直接删）
        if (!(r.code === '?' || r.code === 'I' || props.repoType === 'dir')) continue;
        rels.push(rel);
      }
      if (rels.length > 0) props.onAction('fs-delete', rels);
    },
  });

  // 行点击选择（Ctrl 切换 / Shift 锚点范围）抽到 use-fs-keyboard.ts
  const { onRowClick } = useRowClickSelect({
    mode,
    dir,
    visibleRows,
    listEntries,
    relOf,
    setFocusIndex,
    setSelected,
    shiftAnchorRef,
    setSel,
  });

  // 框选 / 应用内拖拽 / 拖入上传 / 丢回收站手势抽到 useFsDrag
  const { selBoxRef, selDragRef, lastWasDragRef, dragRels, onRowDragStart, onRowDragEnd, drop, conflictAsk, setConflictAsk, askConflict } = useFsDrag({
    dir,
    mode,
    repoType: props.repoType,
    repoRoot: props.repoRoot ?? data?.root ?? null,
    selected,
    rowsRef,
    rowRel,
    setTip,
    load,
    invalidateCache,
    reloadOpenNodes,
    setPendingLocate,
    onToast: props.onToast,
    onTrash: (rels) => props.onAction('fs-delete', rels),
    shareReadOnly: props.shareReadOnly,
  });

  /** 菜单定位：动态估算菜单尺寸，超出屏幕右/下边界时上移/左移，保证完整显示（有 ctxPos） */

  /** 在当前目录打开系统终端（/api/open-terminal：Windows Windows Terminal / cmd，Linux 终端模拟器） */
  const openTerminal = (rel: string) => {
    void post
      .openTerminal(rel)
      // 已打开终端 / 失败原因由平台层给出
      .then((x) => props.onToast(x.message, !x.ok))
      // 打开失败: {msg}
      .catch((err: Error) => props.onToast(t('fs.menu.openFailed', { msg: err.message }), true));
  };

  /** 打开系统文件管理器（复用 /api/reveal：Linux xdg-open 打开目录） */
  const openInFm = (rel: string) => {
    void post
      .reveal(rel)
      // 已打开文件管理器
      .then(() => props.onToast(t('fs.tip.fmOpened')))
      // 打开失败: {msg}
      .catch((err: Error) => props.onToast(t('fs.menu.openFailed', { msg: err.message }), true));
  };

  /** 压缩/解压：弹窗状态 + 后台任务调度 + 弹窗渲染 */
  const { setArchiveAsk, archiveDialog } = useFsArchive({
    dir,
    dirRef,
    repoRoot: props.repoRoot ?? undefined,
    root: data?.root ?? props.repoRoot ?? '',
    renderPickDir: props.renderPickDir,
    // 解压完成后定位解压结果：跳到解压目标目录，选中并脉冲高亮本次解压出的顶层条目
    // （复用 pendingLocate：列表/网格按 rel 的父目录切目录，树模式展开父链；only 可一次选多项）
    locateExtracted: (destDir, items) => {
      const rels = items.map((name) => (destDir ? `${destDir}/${name}` : name));
      if (rels.length === 0) return;
      // 目标目录可能仍在内存缓存里（树里展开过，invalidateCache 会保留展开节点）：
      // 清掉它的缓存项，切换过去时才会重新拉取——否则列表是解压前的旧数据、定位不到新建条目
      dataLayer.setNodeData((prev) => {
        if (!prev.has(destDir)) return prev;
        const next = new Map(prev);
        next.delete(destDir);
        return next;
      });
      // 根目录没有父链可展开（树模式定位不会自动加载它），主动拉一次；列表/网格切回根时会因缓存已清而重拉
      if (destDir === '') void loadNode('', true);
      setPendingLocate({ rel: rels[0]!, at: Date.now(), only: rels });
    },
    invalidateCache,
    load,
  });

  // 右键菜单服务：菜单项动作所需数据/回调（menus.tsx 纯构建 items,不直接碰组件状态）
  const menuSvc = (): MenuServices => ({
    repoType: props.repoType,
    // 远程访问：隐藏在本机启动外部程序的项，换浏览器新标签打开
    remote: Boolean(props.remote),
    // 远程终端（应用内面板，在服务器执行）：共享明确允许时才显示
    remoteTerminalAllowed: Boolean(props.remoteTerminalAllowed),
    openTerminalPanel: (dir, run) => props.onOpenTerminal?.(dir, run),
    openSshTerminal: (dir, prefill) => props.onOpenSshTerminal?.(dir, prefill),
    // 本机没有 SSH 服务就不给入口（Windows 默认没装 sshd，点了必然连不上）
    sshAvailable: Boolean(props.sshAvailable),
    dir: data?.dir ?? '',
    root: data?.root,
    setIgnoreTarget,
    ignoreFile,
    setIgnoreModal,
    setUnignoreAsk,
    setModuleIndexModal,
    descOf,
    openDescEditor: (target) => setDescEdit(target),
    viewHistory,
    openFile,
    svnLock,
    onAction: props.onAction,
    onDiff: props.onDiff,
    onLog: props.onLog,
    onUpdateDir: props.onUpdateDir,
    onCommitSelect: props.onCommitSelect,
    onToast: props.onToast,
    openTerminal,
    openInFm,
    menuPatchItems,
    clip: clipFlow.clip,
    repoRoot: data?.root ?? '',
    copyItems: (items) => clipFlow.take('copy', items),
    cutItems: (items) => clipFlow.take('cut', items),
    onArchive: (kind, list) => {
      if (kind === 'compress') setArchiveAsk({ kind: 'compress', items: list });
      else if (list[0]) setArchiveAsk({ kind: 'extract', file: list[0] });
    },
    pasteInto: (dest) => void clipFlow.paste(dest),
    clearClip: () => clipFlow.clear(),
    mode,
    startCreate,
    startRename,
    startBatchRename: (items) => setBatchRenameItems(items),
  });
  /** 「打开方式」异步取到程序列表后替换菜单第 owIdx 项的子菜单（菜单已关闭则安全跳过） */
  const menuPatchItems = (owIdx: number, subs: CtxMenuItem[]) => {
    setCtx((cur) =>
      // 打开方式…
      cur && cur.items[owIdx]?.label === t('fs.act.openWith')
        ? { ...cur, items: cur.items.map((it, i) => (i === owIdx ? { ...it, submenu: subs } : it)) }
        : cur
    );
  };

  const onBlankContext = (e: React.MouseEvent) => {
    e.preventDefault();
    setTip(null); // 空白右键同样关闭悬浮卡片
    cancelCtxClose();
    ctxRelRef.current = null; // 空白右键：任何条目都不算"原条目"，鼠标离开即关
    setCtxLocked(false); // 空白右键不锁定任何条目（防止前一次右键的锁定残留）
    const items = buildBlankItems(menuSvc());
    setCtx({ ...ctxPos(e, items.length), items });
  };

  // 无历史记录提示：点击位置显示，1 秒后淡出
  const [noHist, setNoHist] = useState<{ x: number; y: number } | null>(null);
  const noHistTimer = useRef<ReturnType<typeof setTimeout>>();
  const showNoHistory = (x: number, y: number) => {
    setNoHist({ x, y });
    if (noHistTimer.current) clearTimeout(noHistTimer.current);
    noHistTimer.current = setTimeout(() => setNoHist(null), 1200);
  };

  /** 查看历史：有记录 → 打开历史视图；无记录 → 点击位置提示 */
  const viewHistory = (rel: string, isDir: boolean, ev: React.MouseEvent) => {
    void (async () => {
      try {
        const r = await get.log(rel);
        if (r.logs.length > 0) props.onLog(rel, isDir);
        else showNoHistory(ev.clientX, ev.clientY);
      } catch {
        props.onLog(rel, isDir);
      }
    })();
  };

  /** 条目右键菜单：按 文件/目录 + 状态 + 仓库类型 动态生成可用操作；右键同时选中该条目并锁定 */
  const onRowContext = (e: React.MouseEvent, t: { isDir: boolean; code: string; rel: string; name: string; treeConflicted?: boolean; codes?: string[] }, index: number) => {
    e.preventDefault();
    e.stopPropagation();
    setTip(null); // 右键即关闭悬浮卡片,避免与右键菜单重叠
    cancelCtxClose(); // 清掉上次的延迟关闭计时
    ctxRelRef.current = t.rel; // 记录右键条目：鼠标回到它（或移入菜单）时菜单保持
    setFocusIndex(index);
    setSel({ name: t.name, isDir: t.isDir, code: t.code, size: 0, mtime: '', relPath: t.rel } as FsEntry);
    setCtxLocked(true);
    const svc = menuSvc();
    // 多选：右键项已在选中集合内 → 菜单作用于整个集合（按状态合并操作，不误伤）
    if (selected.has(t.rel) && selected.size > 1) {
      // treeConflicted/codes 要带上：多选菜单里树冲突项要单独成组（提交必被拒，得先二选一）
      const rows =
        mode === 'tree'
          ? (visibleRows as unknown as { rel: string; name: string; isDir: boolean; code: string; treeConflicted?: boolean; codes?: string[] }[]).map((r) => ({
              rel: r.rel,
              isDir: r.isDir,
              code: r.code,
              name: r.name,
              treeConflicted: r.treeConflicted,
              codes: r.codes,
            }))
          : listEntries.map((e) => ({ rel: relOf(e), isDir: e.isDir, code: e.code, name: e.name, treeConflicted: e.treeConflicted, codes: e.codes }));
      const byRel = new Map(rows.map((r) => [r.rel, r]));
      const tArr = [...selected].map((rel) => byRel.get(rel)).filter((x): x is (typeof rows)[number] => !!x);
      const items = buildMultiItems(tArr, svc);
      setCtx({ ...ctxPos(e, items.length), items });
      return;
    }
    // 单选（原有逻辑）：右键不在选中集合时，清空多选只留右键项
    setSelected(new Set([t.rel]));
    const items = buildRowItems(t, e, svc);
    setCtx({ ...ctxPos(e, items.length), items });
  };

  // 忽略流程（状态 + 提交逻辑）抽到 useIgnoreFlow；三个弹窗的 JSX 仍在下方渲染。
  // 这里的两个回调是惰性的（只在用户点确认忽略时才执行），故可引用下方定义的 load/loadNode/ft。
  const {
    ignoreModal,
    setIgnoreModal,
    ignoreAsk,
    ignorePattern,
    setIgnorePattern,
    ignorePlan,
    ignoreTarget,
    setIgnoreTarget,
    unignoreAsk,
    setUnignoreAsk,
    ignoreFile,
    closeIgnore,
    doIgnore,
    doUnignore,
  } = useIgnoreFlow({
    onToast: props.onToast,
    reloadDir: () => (mode === 'tree' ? reloadOpenNodes() : void load(dir, true, true)),
    reloadFilter: () => ft.setFilterTreeTick((t) => t + 1),
    repoType: props.repoType,
  });

  /** 列表/浏览模式共用的条目行渲染 */
  const [crossCutAsk, setCrossCutAsk] = useState<{ versioned: string[]; pasteCount: number; resolve: (ok: boolean) => void } | null>(null);
  /** 跨仓库「剪切」含版本化文件：版本化不能跨仓库移动——弹窗告知/确认（继续=只粘未版本化项） */
  const askCrossCut = useCallback(
    (versioned: string[], pasteCount: number) => new Promise<boolean>((resolve) => setCrossCutAsk({ versioned, pasteCount, resolve })),
    [],
  );

  /** 文件剪贴板（复制 / 剪切 / 粘贴）：冲突策略复用拖入上传那个弹窗；落点缺省 = 当前浏览目录 */
  const clipFlow = useCopyPaste({
    dir,
    repoRoot: data?.root ?? '',
    repoType: props.repoType,
    askConflict,
    askCrossCut,
    onToast: props.onToast,
    onDone: useCallback(() => {
      // 搬运一次动两个目录（剪切的源目录也变了）→ 失效目录缓存再静默强刷。
      // 只刷当前目录的话，回上级会缓存命中、看到已经搬走的旧条目（与 tick 刷新同一套处理）
      invalidateCache();
      // 树模式重载根+已展开节点，其余重载当前目录
      if (mode === 'tree') reloadOpenNodes();
      else void load(dir, true, true);
    }, [mode, dir, load, invalidateCache, reloadOpenNodes]),
  });

  // 剪贴板快捷键（Ctrl+C / Ctrl+X / Ctrl+V）：**单独一个监听**。
  // clipFlow 到这里才定义，塞进上面那个键盘 effect 会踩 TDZ，也会把它的依赖搅成一团；
  // 这里用 ref 取最新值，依赖只留 active，不必每次渲染重挂监听。
  // ⚠ rowRel 也必须走 ref：它内部的 relOf 读的是 data（当前目录），只依赖 active 的 effect
  //    会把它锁死在挂载那一刻的闭包上（那时 data 还是 null，算出的 rel 少了目录前缀，与 selected 对不上）
  const clipKeyRef = useRef({ clipFlow, selected, preview, ctx, rowRel });
  clipKeyRef.current = { clipFlow, selected, preview, ctx, rowRel };
  useEffect(() => {
    if (!props.active) return; // 视图隐藏时不响应（与其他键盘监听同一口径）
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return; // 输入框内不拦截
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k !== 'c' && k !== 'x' && k !== 'v') return;
      const { clipFlow: cf, selected: sel, preview: pv, ctx: cx, rowRel: rr } = clipKeyRef.current;
      if (cx || pv) return; // 菜单开着/预览打开：让它们先处理各自的按键
      if (k === 'v') {
        // 粘贴不依赖列表行：空目录（如跨项目粘贴到空项目）也要能粘贴
        e.preventDefault();
        void cf.paste();
        return;
      }
      const list = rowsRef.current;
      if (list.length === 0) return;
      e.preventDefault();
      // 多选优先，没有多选就作用于当前焦点行
      const picked = (sel.size > 0 ? list.filter((r) => sel.has(rr(r))) : [list[focusRef.current] ?? list[0]!]).map((r) => ({
        rel: rr(r),
        name: r.name,
        isDir: r.isDir,
        code: r.code,
      }));
      cf.take(k === 'c' ? 'copy' : 'cut', picked);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.active]);

  /** 剪贴板里「剪切中」的条目：行渲染成半透明，提示它们下次粘贴就会从这里消失
   *  （与系统文件管理器一致；复制不做标记——原件还在，粘完不变） */
  const cutRels = useMemo(
    () => new Set(clipFlow.clip?.mode === 'cut' ? clipFlow.clip.items.map((i) => i.rel) : []),
    [clipFlow.clip],
  );

  // 上报当前目录：切「历史」视图时按它过滤
  const onDirChangeRef = useRef(props.onDirChange);
  onDirChangeRef.current = props.onDirChange;
  useEffect(() => {
    onDirChangeRef.current?.(dir);
  }, [dir]);

  const renderEntryRow = (e: FsEntry, i: number) => {
    const rel = relOf(e);
    const focused = i === focusIndex;
    const multi = selected.has(rel);
    const locked = data?.selfLocked?.includes(rel);
    const isMatch = currentMatchNames.has(e.name);
    // 树冲突角标（本地已有标记 + 服务器诊断上色）
    const tc = tcState(e, rel, conflictLookup);
    return (
      <div
        key={rel}
        data-fs-rel={rel} /* 动画域/会话恢复按它定位行（树视图的 TreeRow 同款；列表模式原先漏了） */
        data-dir-rel={e.isDir ? rel : undefined} /* 拖入落点：容器按事件委托读它 */
        className={`tree-row ${isMatch ? 'search-hit' : ''}${pulseRels.includes(rel) ? ' file-pulse' : ''}${e.miss ? ' miss' : ''}${e.linkBroken ? ' link-broken' : ''}${drop.hoverDir === rel ? ' dir-drop-hover' : ''}${cutRels.has(rel) ? ' clip-cut' : ''}${dragRels.has(rel) ? ' drag-src' : ''}`}
        draggable={!(inline?.kind === 'rename' && inline.rel === rel)} /* 正在就地改名时不拖：否则没法用鼠标选名字里的字 */
        onDragStart={(ev) => onRowDragStart(ev, rel, e.name, e.isDir, e.code)}
        onDragEnd={onRowDragEnd}
        style={{
          background: focused || multi ? 'var(--panel2)' : undefined,
          outline: focused ? '1px solid var(--accent)' : multi ? '1px solid var(--accent)' : undefined,
        }}
        onMouseEnter={() => {
          if (!ctxLocked) setFocusIndex(-1);
          else if (ctxRelRef.current === rel) cancelCtxClose(); // 鼠标回到右键的条目，保持菜单
        }}
        onMouseLeave={() => {
          closeCtxSoon();
          setTip(null);
        }}
        onClick={(ev) => {
          // 单击只选中（看详情/右键/重命名），目录进入与文件打开都走双击
          onRowClick(rel, i, ev, e);
        }}
        onDoubleClick={() => {
          setTip(null); // 双击即关闭悬浮卡片
          if (e.miss) {
            // 目录/文件已在磁盘上缺失，请右键「还原」恢复
            props.onToast(e.isDir ? t('fs.missingDir') : t('fs.missingFile'), true);
            return;
          }
          if (e.isDir) {
            setDir(rel);
            setPendingLocate(null); // 双击进入目录：取消残留定位
          } else void openFile(e.name, e.code, rel);
        }}
        onContextMenu={(ev) => onRowContext(ev, { isDir: e.isDir, code: e.code, rel, name: e.name, treeConflicted: e.treeConflicted, codes: e.codes }, i)}
      >
        {/* 有树冲突就只显示 ⚠（字母与网格的变更数让位，明细见悬浮卡/右键菜单）；⚠ 可点击定位 */}
        {props.statusEnabled === false ? null : tc ? (
          <TreeConflictBadge state={tc.state} inner={tc.inner} innerCount={tc.innerCount} onClick={() => locateBadge(rel, 'TC')} />
        ) : e.isDir ? (
          <DirBadge codes={e.codes} />
        ) : (
          <CodeBadge code={e.code} />
        )}
        <span className="arrow">{e.isDir ? '▸' : ''}</span>
        {locked && <IconLock size={13} />}
        {/* 图标位：图片=该图自己的缩略图，其余=类型小图标（与树模式 TreeRow 保持逐像素一致） */}
        <ThumbIcon
          rel={rel}
          name={e.name}
          size={e.size}
          mtime={e.mtime}
          isDir={e.isDir}
          miss={e.miss}
          box="1.15em"
          fallback={<MiniIcon isDir={e.isDir} name={e.name} />}
        />
        <span className="fs-name-wrap">
        <Tooltip
          // 重命名标出来源：列表里只显示新名字，光看名字看不出从哪移过来的
          // 从 {path} 移动/重命名而来
          content={e.origPath ? t('fs.movedFrom', { path: e.origPath }) : ''}
        >
          <span
            className={`name ${e.isDir ? 'dir' : 'file'}`}
            style={{ color: statusColor(e.isDir ? e.codes?.[0] : e.code) }}
          >
            {inline?.kind === 'rename' && inline.rel === rel ? inlineInput('left', e.name) : e.name}
            {!(inline?.kind === 'rename' && inline.rel === rel) && e.isSymlink && <SymlinkMark target={e.linkTarget} broken={e.linkBroken} />}
            {/* （{n} 项） */}
            {e.count ? <span className="count"> {t('fs.countItems', { n: e.count })}</span> : null}
            {descOf(rel) && (
              <span className="dim small" style={{ marginLeft: 10, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                · {descOf(rel)}
              </span>
            )}
            {e.miss && (
              <span className="dim small" style={{ marginLeft: 10 }}>
                {/* 已在磁盘上缺失，右键可还原 */}
                · {t('fs.missRowHint')}
              </span>
            )}
          </span>
        </Tooltip>
        <AccessMark readable={e.readable} writable={e.writable} isDir={e.isDir} />
        </span>
        {rowButtons({ ...e, rel })}
        <span className="dim small nowrap fs-col-type" title={fileTypeLabel(e.name, e.isDir)}>
          {fileTypeLabel(e.name, e.isDir)}
        </span>
        <span className="dim small nowrap fs-col-size">{e.isDir ? (formatDirSize(dirSizes.get(rel)) ?? '') : e.linkBroken ? <span style={{ color: 'var(--err)' }}>{t('fs.symlink.broken')}</span> : formatFileSize(e.size)}</span>
        <span className="dim small nowrap fs-col-mtime">{e.mtime}</span>
      </div>
    );
  };

  /** svn 锁定/解锁 */
  const svnLock = (rel: string, action: 'lock' | 'unlock') => {
    void post
      .svnLock(action, rel)
      .then((r) => props.onToast(r.message, !r.ok))
      .catch((err: Error) => props.onToast((err as Error).message, true));
  };

  /** 详情面板派生值：选中项路径/状态/大小/权限（列表与树共用） */
  const selectedRel = sel ? selRel(sel) : '';
  const selStatusText = sel
    ? sel.code
      ? `${CODE_DESC[sel.code]?.() ?? sel.code} (${sel.code})`
      : sel.codes?.length
        ? sel.codes.map((c) => `${CODE_DESC[c]?.() ?? c} (${c})`).join(' / ')
        : t('fs.detail.noChange')
    : '';
  const selDirSizeState = sel?.isDir && !sel.miss ? dirSizes.get(selectedRel) : undefined;
  const selSizeText = sel
    ? sel.isDir
      ? sel.miss
        ? '—'
        : selDirSizeState === undefined || selDirSizeState === 'loading'
          ? '…'
          : formatDirSize(selDirSizeState) || '—'
      : formatFileSize(sel.size)
    : '';
  // 权限/所有者以每次选中时重新查询的 file-stat（selStat）为准，条目缓存里的旧值只作兜底
  const selPerm = sel ? (selStat?.perm || sel.perm) : undefined;
  const selOwner = sel ? (selStat?.owner || sel.owner) : undefined;
  const selMode = sel ? (selStat?.mode ?? sel.mode) : undefined;
  const selReadable = sel ? (selStat?.readable ?? sel.readable) : undefined;
  const selWritable = sel ? (selStat?.writable ?? sel.writable) : undefined;

  /** 权限修改成功：就地更新详情/行标记（data + nodeData），并静默刷新状态与过滤树 */
  const applyPermPatch = (rel: string, res: ChmodResult) => {
    const patch: Pick<FsEntry, 'perm' | 'owner' | 'mode' | 'readable' | 'writable'> = {
      ...(res.perm !== undefined ? { perm: res.perm } : null),
      ...(res.owner !== undefined ? { owner: res.owner } : null),
      ...(res.mode !== undefined ? { mode: res.mode } : null),
      ...(res.readable !== undefined ? { readable: res.readable } : null),
      ...(res.writable !== undefined ? { writable: res.writable } : null),
    };
    setSel((prev) => (prev ? { ...prev, ...patch } : prev));
    setSelStat((prev) =>
      prev
        ? {
            ...prev,
            ...(res.perm !== undefined ? { perm: res.perm } : null),
            ...(res.owner !== undefined ? { owner: res.owner } : null),
            ...(res.mode !== undefined ? { mode: res.mode } : null),
            ...(res.readable !== undefined ? { readable: res.readable } : null),
            ...(res.writable !== undefined ? { writable: res.writable } : null),
            ...(res.executable !== undefined ? { executable: res.executable } : null),
            ...(res.needSudo !== undefined ? { needSudo: res.needSudo } : null),
          }
        : prev,
    );    const idx = rel.lastIndexOf('/');
    const d = idx >= 0 ? rel.slice(0, idx) : '';
    const name = idx >= 0 ? rel.slice(idx + 1) : rel;
    const patchEntries = (entries: FsEntry[]) => entries.map((e) => (e.name === name ? { ...e, ...patch } : e));
    dataLayer.setData((prev) => (prev && (prev.dir ?? '') === d ? { ...prev, entries: patchEntries(prev.entries) } : prev));
    dataLayer.setNodeData((prev) => {
      const nd = prev.get(d);
      if (!nd) return prev;
      const next = new Map(prev);
      next.set(d, { ...nd, entries: patchEntries(nd.entries) });
      return next;
    });
    invalidateCache();
    if (mode === 'tree') reloadOpenNodes();
    else void refreshCodes(dir, true);
    if (filters.size > 0) ft.setFilterTreeTick((v) => v + 1);
    const modeText = res.mode !== undefined ? res.mode.toString(8).padStart(3, '0') : '';
    props.onToast(
      t('fs.chmod.done', { name, perm: res.perm ? `${res.perm} (${modeText})` : modeText }),
    );
  };

  /** 行操作按钮（展示组件在 views/row-actions.tsx，这里只注入回调） */
  const rowButtons = (e: { code: string; isDir: boolean; rel: string; name: string; miss?: boolean }) => (
    <RowActions
      e={e}
      repoType={props.repoType}
      statusEnabled={props.statusEnabled}
      onDiff={props.onDiff}
      onAction={onAction}
      onIgnore={ignoreFile}
      onSvnLock={svnLock}
      onLog={props.onLog}
    />
  );

  return (
    <div style={{ display: 'flex', gap: 14, height: '100%', minHeight: 0 }}>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        {/* 工具栏 */}
        <div className="row" style={{ marginBottom: 8, flexWrap: 'wrap' }}>
          {/* 导航：回到根目录 */}
          <button
            className="mini tool-btn"
            disabled={!data?.dir}
            onClick={() => {
              setDir('');
              setPendingLocate(null); // 手动导航：取消残留定位
              if (mode === 'tree') setExpanded(new Set());
              setFocusIndex(0);
            }}
            // 回到项目根目录
            title={t('fs.toolbar.rootTitle')}
          >
            {/* 根目录 */}
            <IconHome /> {t('fs.toolbar.root')}
          </button>
          {/* 刷新已由顶部工具栏全局刷新覆盖（tick 机制连带重载本视图），不重复提供 */}
          {/* 显示/隐藏隐藏文件 */}
          <Tooltip content={t('fs.toolbar.hiddenTitle')}>
            <button className="mini tool-btn" onClick={() => setShowHidden((s) => !s)}>
              {/* 隐藏 / 隐藏文件 */}
              {/* 文字固定「隐藏文件」（用户定稿：别随状态变"隐藏"），只有眼睛切换：关=闭眼 / 开=睁眼 */}
              {showHidden ? <IconEye /> : <IconEyeClosed />} {t('fs.toolbar.hiddenFiles')}
            </button>
          </Tooltip>
          {/* 显示开关与状态过滤是两类控件：竖线分开，过滤组内做成分段控件。
              文件夹项目（无版本控制）没有状态可筛，整组不渲染 */}
          {props.statusEnabled !== false && (
            <>
          <span className="fs-toolbar-sep" />
          <span className="fs-filter-group">
            {(['changed', 'new', 'deleted'] as Filter[]).map((f) => (
              <Tooltip
                key={f}
                content={f === 'changed' ? t('fs.filter.changedTitle') : f === 'new' ? t('fs.filter.newTitle') : t('fs.filter.deletedTitle')}
              >
                <button
                  className={`mini tool-btn ${filters.has(f) ? 'primary' : ''}`}
                  onClick={() => {
                    // 状态过滤与行数模式互斥：点状态过滤先完整退出行数（搜索框切回文本模式，不覆盖它记住的原视图）
                    const wasLine = lineViewActiveRef.current;
                    if (wasLine) exitLineMode();
                    const willActive = !filters.has(f);
                    const next = new Set(filters);
                    if (next.has(f)) next.delete(f);
                    else next.add(f);
                    setFilters(next);
                    if (willActive) {
                      // 激活过滤 → 切树视图展示过滤树
                      if (filters.size === 0 && !wasLine) prevModeRef.current = mode;
                      setMode('tree');
                    } else if (next.size === 0) {
                      // 全部取消 → 恢复原视图
                      setMode(prevModeRef.current);
                    }
                  }}
                  // 只看有修改的文件 / 只看未添加的新文件（树视图，双击文件跳转） / 只看已删除的文件
                >
                  {f === 'changed' ? <IconDiff /> : f === 'new' ? <IconPlus /> : <IconClean />}
                  {/* 仅修改 / 仅新文件 / 仅删除 */}
                  {f === 'changed' ? t('fs.filter.changed') : f === 'new' ? t('fs.filter.new') : t('fs.filter.deleted')}
                </button>
              </Tooltip>
            ))}
            {/* 全部：常驻第四段（无过滤时灰显），避免激活过滤时后面的按钮整体跳位 */}
            <button
              className="mini"
              disabled={filters.size === 0}
              title={t('fs.filter.allTitle')}
              onClick={() => {
                setFilters(new Set());
                setMode(prevModeRef.current);
              }}
            >
              {t('fs.filter.all')}
            </button>
          </span>
            </>
          )}
          <span className="row" style={{ gap: 4, marginLeft: 4 }}>
            {/* 列表视图 */}
            <button className={`mini tool-btn ${mode === 'list' ? 'primary' : ''}`} onClick={() => switchView('list')} title={t('fs.toolbar.listTitle')}>
              {/* 列表 */}
              <IconList /> {t('fs.toolbar.list')}
            </button>
            <button
              className={`mini tool-btn ${mode === 'tree' ? 'primary' : ''}`}
              onClick={() => switchView('tree')}
              // 树视图
              title={t('fs.toolbar.treeTitle')}
            >
              {/* 树 */}
              <IconTree /> {t('fs.toolbar.tree')}
            </button>
            {/* 文件浏览器视图：点击切浏览；鼠标悬浮弹出网格图标大小选择 */}
            <button
              className={`mini tool-btn browse-btn ${mode === 'browse' ? 'primary' : ''}`}
              onClick={() => switchView('browse')}
              title={t('fs.toolbar.browseTitle')}
              onMouseEnter={(e) => {
                if (!gridSizePop) openGridPopAt(e.currentTarget, 200);
              }}
              onMouseLeave={scheduleGridPopClose}
            >
              {/* 浏览 */}
              <IconGrid /> {t('fs.toolbar.browse')}
            </button>
            <button className="mini tool-btn" onClick={() => setCleanupOpen(true)} title={t('fs.cleanup.title')}>
              <IconCleanup size={15} /> {t('fs.cleanup.button')}
            </button>
            {props.repoType === 'svn' && (
              // 常用文件夹：指定后后台预加载缓存，进入秒开
              <Tooltip content={t('fs.toolbar.favTitle')}>
                <button className={`mini tool-btn ${favs.length > 0 ? 'primary' : ''}`} onClick={() => setFavModal(true)}>
                  {/* ⭐ 常用({n}) / ⭐ 常用 */}
                  {favs.length > 0 ? t('fs.toolbar.favN', { n: favs.length }) : t('fs.toolbar.fav')}
                </button>
              </Tooltip>
            )}
          </span>
          {/* 上一级：浏览按钮右侧、搜索框左侧，带间隔 */}
          <button
            className="mini tool-btn"
            disabled={!data?.dir}
            onClick={() => {
              const up = dir.includes('/') ? dir.slice(0, dir.lastIndexOf('/')) : '';
              setDir(up);
              setFocusIndex(0);
              if (mode === 'tree') setPendingLocate({ rel: up, at: 0 });
              else setPendingLocate(null); // 列表/浏览：取消残留定位（树模式用新定位替换）
            }}
            // 上一级
            title={t('fs.toolbar.upTitle')}
            style={{ marginLeft: 12 }}
          >
            {/* 上级 */}
            <IconUp /> {t('fs.toolbar.up')}
          </button>
          <FsSearchBox
            search={search}
            lineScan={lineScan}
            onLineStart={startLineScan}
            onLineExit={onLineExit}
            onPick={(rel, at, line) => {
              // 内容搜索命中行：打开预览跳到该行。**不 setPendingLocate**——列表定位在子目录里
              // 会切目录，而 load() 切目录时会 setPreview(null) 把刚打开的预览关掉；
              // 且"关预览回列表"留在原目录，符合"搜索是跨目录浏览、不乱动我的浏览位置"的心智。
              // 文件模式（line 为 undefined）行为不变：定位选中。
              if (line != null) setPreview({ name: rel.slice(rel.lastIndexOf('/') + 1), rel, line, worktree: true });
              else setPendingLocate({ rel, at });
            }}
          />
          {/* ⌨ 键盘操作说明：常驻一行太长（会换行挤占一行），收进悬浮提示。
              不要加原生 title：会和自定义 Tooltip 同时出现叠在一起挡住文案（aria-label 够无障碍用） */}
          <Tooltip content={t('fs.toolbar.keysTip')}>
            <button className="mini" aria-label={t('fs.toolbar.keys')}>
              ⌨
            </button>
          </Tooltip>
        </div>
        {/* 目录项目：当前浏览目录识别到 SVN/Git 项目 → 横幅提示并可用此目录打开成正式项目（面包屑上方） */}
        {props.repoType === 'dir' &&
          mode !== 'tree' &&
          !preview &&
          props.onOpenProjectDir &&
          data?.detectedRepo &&
          !dismissedDirs.has(data.abs) && (
            <DirVcsBanner
              detected={data.detectedRepo}
              currentDir={data.abs}
              projectRoot={data.root}
              onSwitchDir={(rel) => {
                setDir(rel);
                setPendingLocate(null);
                setFocusIndex(0);
              }}
              onOpen={(absDir) => props.onOpenProjectDir?.(absDir)}
              onDismiss={(absDir) => setDismissedDirs(dismissDirVcsBanner(absDir))}
            />
          )}
        {/* 首次进入短暂展示快捷键，5 秒后收起（记住，不再打扰） */}
        {showKeyHint && (
          <div className="dim small" style={{ marginBottom: 8 }}>
            {t('fs.toolbar.keysTip')}
          </div>
        )}
        {/* 面包屑导航（从仓库根开始）：浏览列表时显示；预览打开时隐藏（预览自带文件名工具栏，
            目录栏既是多余信息，也容易让人误以为预览切换了目录） */}
        {!preview && (
        <div className="row" style={{ marginBottom: 8, gap: 8, alignItems: 'baseline', flexShrink: 0 }}>
          <div className="breadcrumb" ref={breadcrumbRef} style={{ marginBottom: 0, flex: 1, minWidth: 0, overflowX: 'auto', whiteSpace: 'nowrap' }}>
          {pathEdit !== null ? (
            <input
              className="path-edit-input"
              autoFocus
              value={pathEdit}
              placeholder={t('fs.toolbar.pathPlaceholder')}
              onChange={(e) => setPathEdit(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitPathEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setPathEdit(null);
                }
              }}
              onBlur={() => setPathEdit(null)}
            />
          ) : breadcrumbs.map((b, i) => (
            <React.Fragment key={i}>
              {i > 0 && <span style={{ margin: '0 4px', color: 'var(--dim)' }}>›</span>}
              <a
                href="#"
                data-rel={b.rel}
                onClick={(e) => {
                  e.preventDefault();
                  // 树模式：展开父链并高亮 + 同步当前位置；列表/浏览：直接跳转
                  if (mode === 'tree') {
                    setDir(b.rel);
                    setPendingLocate({ rel: b.rel, at: 0 });
                  } else {
                    setDir(b.rel);
                    setPendingLocate(null); // 列表/浏览：直接跳转并取消残留定位
                    setFocusIndex(0);
                  }
                }}
                style={{ color: i === breadcrumbs.length - 1 ? 'var(--accent)' : 'var(--dim)' }}
              >
                {b.label}
              </a>
            </React.Fragment>
          ))}
          </div>
        </div>
        )}
        {error && (
          <div className="error" style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{error}</span>
            {/* 关闭错误提示 */}
            <button className="mini" style={{ flexShrink: 0 }} onClick={() => setError('')} title={t('fs.err.close')}>✕</button>
          </div>
        )}
        {bigTip && <div className="fs-big-tip">⚠ {bigTip}</div>}
        {/* 工作副本异常（锁定/不完整/缺失）与树冲突：提示与修法见 wc-notice.tsx，
            诊断结果（diag）来自上层，与条目角标共用同一份。
            key=viewDir：换目录重建组件，让"收起"只在当前目录有效。
            横幅「接受服务器的删除」走与右键同一条 revert 清单流程（会先列文件、再二次确认）。 */}
        <WcNotice
          key={viewDir}
          flags={data ?? undefined}
          diag={diag}
          dir={viewDir}
          onAcceptDeleted={(rels) =>
            props.onAction('revert', rels.map((r) => (viewDir ? `${viewDir}/${r}` : r)))
          }
        />
        {/* 拖入上传：悬停提示落点 / 上传进度 / 同名冲突确认 */}
        {/* 松开即复制到 {dest} / 仓库根目录 */}
        {drop.dragging && <div className="fs-drop-hint">{t('fs.drop.hint', { dest: dir ? `${dir}/` : t('fs.repoRootDir') })}</div>}
        {drop.progress && (
          <div className="fs-drag-bar">
            <span className="spinner" style={{ width: 14, height: 14, margin: 0 }} />
            <span>
              {/* 正在上传 1/3 · big.bin（60.0 MB）· 45% · 5.2 MB/s…：
                  文件名/大小/当前文件字节进度/上传速度（速度平滑后才出现；
                  copy-into 快路径没有字节进度，只显示文件名+大小） */}
              {t(
                drop.progress.pct !== undefined
                  ? drop.progress.speed
                    ? 'fs.drop.uploadingSpeed'
                    : 'fs.drop.uploadingPct'
                  : drop.progress.size > 0
                    ? 'fs.drop.uploadingSize'
                    : 'fs.drop.uploading',
                {
                  done: drop.progress.done,
                  total: drop.progress.total,
                  name: drop.progress.name,
                  size: formatFileSize(drop.progress.size),
                  pct: drop.progress.pct ?? 0,
                  speed: formatFileSize(drop.progress.speed ?? 0),
                },
              )}
            </span>
            {/* 取消上传：中断当前文件并停止后续，已传完的保留（与"单个失败不中断整批"同一语义） */}
            <button className="mini" style={{ flexShrink: 0 }} onClick={drop.cancel}>
              {t('common.cancel')}
            </button>
          </div>
        )}
        {archiveDialog}
        {conflictAsk && (
          <UploadConflictModal
            conflicts={conflictAsk.conflicts}
            dir={dir}
            onChoose={(m) => {
              conflictAsk.resolve(m);
              setConflictAsk(null);
            }}
          />
        )}
        {crossCutAsk && (
          <ConfirmModal
            // 跨仓库不能移动版本化文件
            title={t('fs.clip.crossCutTitle')}
            message={
              crossCutAsk.pasteCount > 0 ? (
                <>
                  {/* 版本化文件需要在本仓库内「剪切」移动；以下 {n} 项已跳过： */}
                  <div>{t('fs.clip.crossCutSkip', { n: crossCutAsk.versioned.length })}</div>
                  <div className="small dim" style={{ margin: '4px 0 8px', wordBreak: 'break-all' }}>
                    {crossCutAsk.versioned.slice(0, 5).join(t('common.listSep'))}
                    {crossCutAsk.versioned.length > 5 ? t('fs.menu.andN', { n: crossCutAsk.versioned.length }) : ''}
                  </div>
                  {/* 将继续粘贴 {n} 项未版本化文件（源项目文件保留） */}
                  <div>{t('fs.clip.crossCutWillPaste', { n: crossCutAsk.pasteCount })}</div>
                </>
              ) : (
                // 剪贴板里的 {n} 项都是版本化文件——跨仓库不能移动（请回源项目内用「剪切」移动）
                <div>{t('fs.clip.crossCutAll', { n: crossCutAsk.versioned.length })}</div>
              )
            }
            hideCancel={crossCutAsk.pasteCount === 0}
            confirmLabel={crossCutAsk.pasteCount > 0 ? t('fs.clip.crossCutContinue') : t('fs.clip.crossCutOk')}
            onConfirm={() => {
              crossCutAsk.resolve(crossCutAsk.pasteCount > 0);
              setCrossCutAsk(null);
            }}
            onCancel={() => {
              crossCutAsk.resolve(false);
              setCrossCutAsk(null);
            }}
          />
        )}
        {/* 树模式首次加载（行数结果接管时不显示：数据不来自 nodeData） */}
        {mode === 'tree' && !lineActive && nodeData.size === 0 && !error && (
          <div className="loading">
            <div className="spinner" style={{ width: 24, height: 24 }} />
            {/* 正在加载… */}
            <div style={{ marginTop: 8 }}>{t('fs.loading')}</div>
          </div>
        )}
        {/* 超大工作副本：角标可能不含子目录内部变更 → 横幅 + 手动完整扫描（仅本机） */}
        {data?.statusIncomplete && !error && (
          <StatusIncompleteBanner
            scope={props.startRel ?? ''}
            readOnly={!!(props.remote || props.shareReadOnly)}
            onDone={() => void load(dir, true)}
            onPickSubproject={
              props.onOpenProject
                ? () => {
                    const root = (props.repoRoot ?? '').replace(/[\\/]+$/, '');
                    const sep = root.includes('\\') ? '\\' : '/';
                    props.onOpenProject?.(dir ? `${root}${sep}${dir.split('/').join(sep)}` : root);
                  }
                : undefined
            }
            onToast={props.onToast}
          />
        )}
        {/* 列表/浏览模式：加载/补状态提示条（两阶段：先出文件，再补状态并显示已用时间） */}
        {(mode === 'list' || mode === 'browse') && (fsLoading || scanState) && !error && (
          <div className="fs-loading-bar">
            <span className="spinner" style={{ width: 14, height: 14, margin: 0 }} />
            {/* 正在加载目录… / 正在加载… / 正在补充文件状态…（已 N 秒） */}
            <span>
              {fsLoading
                ? data ? t('fs.loadingDir') : t('fs.loading')
                : t('fs.scanningCodes', { sec: scanState?.sec ?? 0 })}
            </span>
          </div>
        )}
        {/* 常用文件夹后台预加载进度 */}
        {preload && (
          <div className="fs-preload-bar">
            <span className="spinner" style={{ width: 14, height: 14, margin: 0 }} />
            <span>
              {preload.running
                // 正在后台预加载常用文件夹：{done}/{total}（{cur}）
                ? t('fs.fav.barProgress', { done: preload.done, total: preload.total, cur: preload.cur })
                // ✅ 常用文件夹后台预加载完成（{n} 个目录），进入秒开
                : t('fs.fav.barDone', { n: preload.done })}
            </span>
          </div>
        )}
        {/* 树模式：行数结果 / 状态过滤树 / 普通树。预览打开时常驻挂载只隐藏（返回不重建、不闪） */}
        {mode === 'tree' && (
          <div style={{ display: preview ? 'none' : 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            {lineActive && (
              <LineScanHeader
                lineScan={lineScan}
                inputCondition={parseLineCondition(search.lineQuery)}
                onExit={exitLineMode}
              />
            )}
            <div
              {...drop.fileAreaProps}
              className={`list${drop.dragging ? ' fs-drop-active' : ''}`}
              style={{ overflow: 'auto', flex: 1 }}
              ref={attachListScroll}
              onScroll={onListScroll}
              onContextMenu={onBlankContext}
              onClick={(ev) => {
                if (ev.target === ev.currentTarget) {
                  setSelected(new Set()); // 空白处点击清空多选
                  setFocusIndex(-1); // 同时清除焦点选中高亮
                }
              }}
            >
              {lineActive ? (
                line.rows.length === 0 ? (
                  <div className="empty">
                    {lineScan.status === 'scanning' ? (
                      <>
                        <span className="spinner" style={{ width: 14, height: 14, margin: 0 }} /> {t('fs.line.scanningHint')}
                      </>
                    ) : lineScan.status === 'error' ? (
                      t('fs.line.error', { msg: lineScan.error })
                    ) : lineScan.status === 'done' ? (
                      t('fs.line.empty')
                    ) : (
                      t('fs.line.cancelledHint')
                    )}
                  </div>
                ) : (
                  line.rows.map((row, i) => renderTreeRow(row, i, true, true))
                )
              ) : filters.size > 0 ? (
                /* 过滤激活：渲染过滤树（树列表同款行样式，仅数据过滤；目录可折叠，双击文件跳转） */
                ft.filterTree && ft.filterTree.length === 0 ? (
                  // 没有符合条件的文件
                  <div className="empty">{t('fs.empty.noMatchFilter')}</div>
                ) : (
                  ft.filterRows.map((row, i) => renderTreeRow(row, i, true))
                )
              ) : (
                <>
                  {/* 空文件夹（← 上级 · 空白处右键菜单） */}
                  {visibleRows.length === 0 && !error && <div className="empty">{t('fs.empty.tree')}</div>}
                  {visibleRows.map((row, i) => renderTreeRow(row, i, false))}
                </>
              )}
            </div>
          </div>
        )}
        {/* 列表模式：预览打开时只隐藏（常驻挂载，返回不重建） */}
        {mode === 'list' && (
          <div
            {...drop.fileAreaProps}
            className={`list${drop.dragging ? ' fs-drop-active' : ''}`}
            style={{ overflow: 'auto', flex: 1, display: preview ? 'none' : undefined }}
            ref={attachListScroll}
            onScroll={onListScroll}
            onContextMenu={onBlankContext}
            onClick={(ev) => {
              if (ev.target === ev.currentTarget) {
                setSelected(new Set()); // 空白处点击清空多选
                setFocusIndex(-1); // 同时清除焦点选中高亮
              }
            }}
          >
            {/* 表头：点击列名排序（目录始终置顶；同列再点切换升降序，选择记住） */}
            <div className="fs-list-head" onClick={(ev) => ev.stopPropagation()}>
              <span className="fs-list-head-name">
                <button
                  className={`fs-list-th${sort.key === 'name' ? ' active' : ''}`}
                  onClick={() => toggleSort('name')}
                >
                  {t('fs.list.colName')}
                  {sort.key === 'name' && <span className="fs-sort-arrow">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
                </button>
              </span>
              <span className="fs-list-col-type">
                <button
                  className={`fs-list-th${sort.key === 'type' ? ' active' : ''}`}
                  onClick={() => toggleSort('type')}
                >
                  {t('fs.list.colType')}
                  {sort.key === 'type' && <span className="fs-sort-arrow">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
                </button>
              </span>
              <span className="fs-list-col-size">
                <button
                  className={`fs-list-th${sort.key === 'size' ? ' active' : ''}`}
                  onClick={() => toggleSort('size')}
                >
                  {t('fs.list.colSize')}
                  {sort.key === 'size' && <span className="fs-sort-arrow">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
                </button>
              </span>
              <span className="fs-list-col-mtime">
                <button
                  className={`fs-list-th${sort.key === 'mtime' ? ' active' : ''}`}
                  onClick={() => toggleSort('mtime')}
                >
                  {t('fs.list.colMtime')}
                  {sort.key === 'mtime' && <span className="fs-sort-arrow">{sort.dir === 'asc' ? '▲' : '▼'}</span>}
                </button>
              </span>
            </div>
            {listEntries.length === 0 && !error && (
              <div className="empty">
                {filters.size > 0
                  ? filters.has('deleted')
                    // 该目录下没有已删除的文件
                    ? t('fs.empty.deleted')
                    : filters.has('new') && filters.has('changed')
                      // 该目录下没有修改或未版本化的文件
                      ? t('fs.empty.newChanged')
                      : filters.has('new')
                        // 该目录下没有未版本化的新文件
                        ? t('fs.empty.new')
                        // 该目录下没有修改的文件
                        : t('fs.empty.changed')
                  // 空文件夹（← 返回上级 · 空白处右键菜单）
                  : t('fs.empty.list')}
              </div>
            )}
            {inline?.kind === 'new' && (
              /* 就地新建的行同样给"选中"样式（与 TreeRow 被选中时一致）：编辑中的就是它 */
              <div className="tree-row new-entry" style={{ background: 'var(--panel2)', outline: '1px solid var(--accent)' }}>
                <span className="arrow" />
                <MiniIcon isDir={inline.type === 'dir'} name="" />
                {/* 文件夹名 / 文件名 */}
                {inlineInput('left', inline.type === 'dir' ? t('fs.inline.folderPlaceholder') : t('fs.inline.filePlaceholder'))}
              </div>
            )}
            {listEntries.map((e, i) => renderEntryRow(e, i))}
          </div>
        )}
        {/* 浏览模式：文件管理器图标网格；预览打开时只隐藏（常驻挂载，返回不重建） */}
        {mode === 'browse' && (
          <div
            {...drop.fileAreaProps}
            className={`grid-view grid-size-${gridSize}${drop.dragging ? ' fs-drop-active' : ''}`}
            style={{ display: preview ? 'none' : undefined }}
            onContextMenu={onBlankContext}
            ref={(el) => {
              gridRef.current = el;
              attachListScroll(el);
            }}
            onScroll={onListScroll}
            onMouseDown={(ev) => {
              // 空白处按下启动框选（点击条目由条目自身处理）；仅左键——右键按下会打开菜单，
              // 若也启动框选，菜单打开后无按键移动鼠标就会画出"幽灵框选"
              if (ev.button !== 0 || (ev.target as HTMLElement).closest('.grid-item')) return;
              lastWasDragRef.current = false; // 消费上次可能残留的拖拽标记（mouseup 丢失时），避免吞掉本次空白点击的清空
              selDragRef.current = { startX: ev.clientX, startY: ev.clientY };
            }}
            onMouseMove={(ev) => {
              const d = selDragRef.current;
              if (!d) return;
              const dx = ev.clientX - d.startX;
              const dy = ev.clientY - d.startY;
              if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return; // 未达到拖动阈值
              lastWasDragRef.current = true;
              // 矩形直接改 DOM 样式，不 setState（避免 mousemove 每帧全量 re-render）
              const el = selBoxRef.current;
              if (el) {
                el.style.display = 'block';
                el.style.left = `${Math.min(d.startX, ev.clientX)}px`;
                el.style.top = `${Math.min(d.startY, ev.clientY)}px`;
                el.style.width = `${Math.abs(dx)}px`;
                el.style.height = `${Math.abs(dy)}px`;
              }
            }}
            onMouseUp={(ev) => {
              const d = selDragRef.current;
              if (d) {
                if (lastWasDragRef.current) {
                  // 与框选矩形相交的条目全部选中（矩形内无条目时清空）
                  const rect = {
                    left: Math.min(d.startX, ev.clientX),
                    top: Math.min(d.startY, ev.clientY),
                    right: Math.max(d.startX, ev.clientX),
                    bottom: Math.max(d.startY, ev.clientY),
                  };
                  const s = new Set<string>();
                  rowRefs.current.forEach((el, rel) => {
                    const r = el.getBoundingClientRect();
                    if (r.left < rect.right && r.right > rect.left && r.top < rect.bottom && r.bottom > rect.top) s.add(rel);
                  });
                  setSelected(s);
                  shiftAnchorRef.current = s.size > 0 ? [...s][s.size - 1]! : null;
                }
                selDragRef.current = null;
                if (selBoxRef.current) selBoxRef.current.style.display = 'none';
              }
            }}
            onClick={(ev) => {
              if (ev.target !== ev.currentTarget) return;
              if (lastWasDragRef.current) {
                lastWasDragRef.current = false; // 刚框选过，忽略本次空白点击，避免清空框选结果
                return;
              }
              setSelected(new Set()); // 空白处点击清空多选
              setFocusIndex(-1); // 同时清除焦点选中高亮
            }}
          >
            {listEntries.length === 0 && !error && (
              <div className="empty">
                {filters.size > 0
                  ? filters.has('deleted')
                    // 该目录下没有已删除的文件
                    ? t('fs.empty.deleted')
                    : filters.has('new') && filters.has('changed')
                      // 该目录下没有修改或未版本化的文件
                      ? t('fs.empty.newChanged')
                      : filters.has('new')
                        // 该目录下没有未版本化的新文件
                        ? t('fs.empty.new')
                        // 该目录下没有修改的文件
                        : t('fs.empty.changed')
                  // 空文件夹（← 返回上级 · 空白处右键菜单）
                  : t('fs.empty.list')}
              </div>
            )}
            {/* 就地新建的卡片：图标在上、名字输入框在下（与网格条目同构） */}
            {inline?.kind === 'new' && (
              <div className="grid-item new-entry selected">
                <span className="grid-icon-wrap">
                  <GridIcon isDir={inline.type === 'dir'} name="" />
                </span>
                {/* 文件夹名 / 文件名 */}
                {inlineInput('center', inline.type === 'dir' ? t('fs.inline.folderPlaceholder') : t('fs.inline.filePlaceholder'))}
              </div>
            )}
            {listEntries.map((e, i) => {
              const rel = relOf(e);
              return (
                <GridItem
                  key={rel}
                  entry={e}
                  rel={rel}
                  statusEnabled={props.statusEnabled !== false}
                  focused={i === focusIndex}
                  multi={selected.has(rel)}
                  searchHit={currentMatchNames.has(e.name)}
                  pulse={pulseRels.includes(rel)}
                  clipCut={cutRels.has(rel)}
                  dragSrc={dragRels.has(rel)}
                  draft={!e.isDir && draftRels.has(rel)}
                  dropHover={drop.hoverDir === rel}
                  dirSizeText={e.isDir && !e.miss ? formatDirSize(dirSizes.get(rel)) : undefined}
                  onDragStart={(ev) => onRowDragStart(ev, rel, e.name, e.isDir, e.code)}
                  onDragEnd={onRowDragEnd}
                  renaming={inline?.kind === 'rename' && inline.rel === rel ? inlineInput('center', e.name) : undefined}
                  locked={data?.selfLocked?.includes(rel) ?? false}
                  tc={tcState(e, rel, conflictLookup)}
                  rowRef={(el) => {
                    if (el) rowRefs.current.set(rel, el);
                    else rowRefs.current.delete(rel); // 行卸载（切换模式/目录刷新）时移除，避免残留导致泄漏
                  }}
                  onMouseEnter={(ev) => {
                    if (!ctxLocked) setFocusIndex(-1);
                    else if (ctxRelRef.current === rel) cancelCtxClose(); // 鼠标回到右键的条目，保持菜单
                    // 拖拽/框选进行中一律不弹卡片：挡路，而且此刻要看的是落点/选区。
                    //  - 项目内拖拽、外部文件拖入：浏览器拖拽期间本来就不发鼠标事件，这里挡住的是"拖起来前那一瞬"
                    //  - **框选**（空白处按住左键拖选择框）：走的是普通鼠标事件，**一路都会触发 mouseenter**，
                    //    不挡的话拖框经过哪个文件就弹哪个（用户实报带截图）
                    if (dragRels.size > 0 || drop.dragging || drop.hoverDir !== null || selDragRef.current) {
                      setTip(null);
                      return;
                    }
                    // 悬浮提示: 目录带状态字母显示彩色徽标;文件始终显示信息卡片（含大小/时间/状态）
                    setTip({
                      x: ev.clientX, y: ev.clientY, name: e.name, isDir: e.isDir,
                      size: e.size, mtime: e.mtime, perm: e.perm, owner: e.owner, mode: e.mode,
                      dirSizeText: e.isDir && !e.miss ? formatDirSize(dirSizes.get(rel)) : undefined,
                      desc: descOf(rel) || undefined,
                      code: e.code, codes: e.codes, count: e.count,
                      miss: e.miss, nestedWc: e.nestedWc,
                      isSymlink: e.isSymlink, linkTarget: e.linkTarget, linkBroken: e.linkBroken,
                      draft: !e.isDir && draftRels.has(rel),
                      tc: tcState(e, rel, conflictLookup),
                      tcItem: e.treeConflicted ? conflictLookup(rel).item : undefined,
                    });
                  }}
                  onMouseLeave={() => {
                    closeCtxSoon();
                    setTip(null);
                  }}
                  onClick={(ev) => onRowClick(rel, i, ev, e)}
                  onDoubleClick={() => {
                    setTip(null); // 双击即关闭悬浮卡片
                    if (e.miss) {
                      // 目录已在磁盘上缺失，请右键「还原」恢复 / 文件已在磁盘上缺失，请右键「还原」恢复
                      props.onToast(e.isDir ? t('fs.missingDir') : t('fs.missingFile'), true);
                      return;
                    }
                    if (e.isDir) {
                      setDir(rel);
                      setPendingLocate(null); // 双击进入目录：取消残留定位
                    } else void openFile(e.name, e.code, rel);
                  }}
                  onContextMenu={(ev) => onRowContext(ev, { isDir: e.isDir, code: e.code, rel, name: e.name, treeConflicted: e.treeConflicted, codes: e.codes }, i)}
                  locateBadge={(relf, code) => void locateBadge(relf, code)}
                />
              );
            })}
            {/* 拖拽框选矩形（常驻，样式由 mousemove 直接改，避免 setState 高频 re-render） */}
            <div
              ref={selBoxRef}
              style={{
                display: 'none',
                position: 'fixed',
                left: 0,
                top: 0,
                border: '1.5px solid var(--accent)',
                background: 'rgba(88,166,255,.15)',
                zIndex: 200,
                pointerEvents: 'none',
              }}
            />
          </div>
        )}
        {/* 文件预览（文本/图片/md/blame + 搜索均在 PreviewPane 内；文本读取失败时面板回调退回列表） */}
        {preview && (
          <PreviewPane
            target={preview}
            active={props.active}
            imageNav={imageNav}
            repoRoot={props.repoRoot ?? undefined}
            repoType={props.repoType}
            remote={props.remote}
            onExitFull={() => {
              // 从对比视图进入的全屏：退出全屏 = 关闭预览并回到对比
              setPreview(null);
              props.onReturnToDiff?.();
            }}
            onClose={() => {
              keepPreviewRef.current = false;
              setPreview(null);
              // 返回列表后恢复搜索下拉——用户定稿「返回后保持搜索列表显示，除非清空搜索内容」
              if (search.fileQuery.trim()) search.setShowResults(true);
            }}
            onError={(msg) => setError(msg)}
            onOpenError={(msg) => {
              keepPreviewRef.current = false;
              setError(msg);
              setPreview(null); // 文本读取失败：红条提示并退回列表（对应旧 openFile 读取失败后的终态）
              if (search.fileQuery.trim()) search.setShowResults(true);
            }}
            // 内容区右键复制 / Ctrl+A 复制结果提示
            onToast={props.onToast}
            onSaved={(msg) => {
              // 内联编辑保存后：文件状态会从干净变成 M（或未版本化项内容变了），角标要更新。
              // **不能走 load()**：load 会 setPreview(null)，把还开着编辑的用户踢回列表。
              // 只补状态码即可（deep 顺带把父目录的聚合角标刷新）。
              props.onToast(msg);
              invalidateCache();
              if (mode === 'tree') reloadOpenNodes();
              else void refreshCodes(dir, true);
            }}
          />
        )}
        {/* 条目数：固定在内容区底部居中（放在面包屑后面会跟着路径长度左右跳，且占一行） */}
        {!preview && <div className="fs-count-bar">{t('fs.toolbar.count', { n: rows.length })}</div>}
      </div>
      {/* 详情面板（列表/树共用；预览打开时只隐藏——常驻挂载，返回不重建） */}
      {(mode === 'list' || mode === 'tree') && sel && (
        <div style={{ width: 240, flexShrink: 0, display: preview ? 'none' : undefined }}>
          <div className="panel">
            {/* 文件详情 */}
            <div className="panel-title">{t('fs.detail.title')}</div>
            <div className="panel-body">
              <div className="detail-name">{sel.name}</div>
              <div className="dim small" style={{ wordBreak: 'break-all' }}>{selectedRel}</div>
              <table className="detail-table">
                <tbody>
                  {/* 状态 / 无变更 */}
                  <tr><td>{t('fs.detail.status')}</td><td>{selStatusText}</td></tr>
                  {/* 大小（目录显示异步统计的总大小） */}
                  <tr><td>{t('fs.detail.size')}</td><td>{selSizeText}</td></tr>
                  {/* 修改时间 */}
                  <tr><td>{t('fs.detail.mtime')}</td><td>{sel.mtime}</td></tr>
                  {/* 类型 / 文件夹 / 文件 */}
                  <tr><td>{t('fs.detail.type')}</td><td>{sel.isDir ? t('fs.kind.folder') : t('fs.kind.file')}</td></tr>
                  {/* 符号链接：指向的目标路径；目标不存在时标红说明 */}
                  {sel.isSymlink && (
                    <tr>
                      <td>{t('fs.detail.symlink')}</td>
                      <td style={{ wordBreak: 'break-all' }}>
                        {sel.linkTarget || '—'}
                        {sel.linkBroken && <span style={{ color: 'var(--err)' }}> · {t('fs.symlink.broken')}</span>}
                      </td>
                    </tr>
                  )}
                  {/* 权限位/所有者：Windows 上后端不提供（undefined，这两行自动隐藏）；树行缺字段时用 file-stat 补 */}
                  {selPerm && (
                    <tr>
                      <td>{t('fs.detail.perm')}</td>
                      <td className="mono">
                        {selPerm}
                        {selMode ? ` (${selMode.toString(8).padStart(3, '0')})` : ''}
                      </td>
                    </tr>
                  )}
                  {selOwner && <tr><td>{t('fs.detail.owner')}</td><td className="mono">{selOwner}</td></tr>}
                  {/* 可读/可写：按服务端当前进程用户判断（ACL/挂载也会影响，比只看权限位准）；不可写明确标红说明后果 */}
                  {(selReadable !== undefined || selWritable !== undefined) && (
                    <tr>
                      <td>{t('fs.detail.rw')}</td>
                      <td>
                        {selReadable !== undefined && (
                          <>
                            <span style={{ color: selReadable ? 'var(--ok)' : 'var(--err)' }}>
                              {t('fs.detail.readable')} {selReadable ? '✓' : '✗'}
                            </span>
                            {' · '}
                          </>
                        )}
                        {selWritable !== undefined && (
                          <span style={{ color: selWritable ? 'var(--ok)' : 'var(--err)' }}>
                            {t('fs.detail.writable')} {selWritable ? '✓' : '✗'}
                            {!selWritable && (
                              <span>
                                {t(sel.isDir ? 'fs.detail.readOnlyDirNote' : 'fs.detail.readOnlyFileNote')}
                              </span>
                            )}
                          </span>
                        )}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
              <div className="row mt16" style={{ flexWrap: 'wrap', gap: 6 }}>
                {/* 查看 diff */}
                {sel.code !== '' && sel.code !== '?' && <button className="mini" onClick={() => props.onDiff(selectedRel)}>{t('fs.detail.viewDiff')}</button>}
                {(sel.code === 'M' || sel.code === 'A' || sel.code === 'D') && (
                  <>
                    {/* 还原 */}
                    <button className="mini" onClick={() => onAction('revert', selectedRel)}>{t('fs.revert.revert')}</button>
                    {/* 从版本库移除 */}
                    <button className="mini" onClick={() => onAction('delete', selectedRel, true)}>{t('fs.act.removeFromRepo')}</button>
                  </>
                )}
                {/* 历史记录（? 未版本化 / A 未提交过 / 文件夹项目都没有历史；添加到版本库走行内按钮/右键菜单） */}
                {props.repoType !== 'dir' && sel.code !== '?' && sel.code !== 'A' && (
                  <button className="mini" onClick={() => props.onLog(selectedRel, sel.isDir)}>{t('fs.detail.history')}</button>
                )}
                {/* 修改权限（Linux/WSL 才有 Unix 权限位；共享只读时不提供） */}
                {selStat?.supported && !sel.miss && !props.shareReadOnly && (
                  <button
                    className="mini"
                    onClick={() =>
                      setChmodTarget({
                        rel: selectedRel,
                        name: sel.name,
                        isDir: sel.isDir,
                        mode: selStat.mode ?? sel.mode ?? 0,
                        owner: selOwner,
                        needSudo: selStat.needSudo === true,
                        currentUser: selStat.currentUser,
                        permClass: selStat.permClass,
                      })
                    }
                  >
                    {t('fs.chmod.open')}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* 无历史记录提示（点击位置，1 秒后淡出） */}
      {noHist && (
        <div className="no-hist-tip" style={{ left: noHist.x, top: noHist.y }}>
          {/* 没有历史记录 */}
          {t('fs.noHistory')}
        </div>
      )}

      {/* 修改权限弹窗（详情卡片 →「修改权限…」） */}
      {chmodTarget && (
        <ChmodDialog
          rel={chmodTarget.rel}
          name={chmodTarget.name}
          isDir={chmodTarget.isDir}
          currentMode={chmodTarget.mode}
          owner={chmodTarget.owner}
          needSudo={chmodTarget.needSudo}
          currentUser={chmodTarget.currentUser}
          permClass={chmodTarget.permClass}
          remote={props.remote}
          onClose={() => setChmodTarget(null)}
          onDone={(res) => {
            applyPermPatch(chmodTarget.rel, res);
            setChmodTarget(null);
          }}
        />
      )}
      {/* 忽略设置弹窗 */}
      {ignoreModal && (
        <IgnoreModal
          dir={ignoreModal.dir}
          onClose={() => setIgnoreModal(null)}
          onChanged={() => {
            ft.setFilterTreeTick((t) => t + 1); // 忽略规则增删 → ?/I 互换，过滤视图重拉
            if (mode === 'tree') reloadOpenNodes();
            else void load(dir, true, true);
          }}
          onToast={props.onToast}
        />
      )}
      {/* 加入忽略输入弹窗（替代 window.prompt） */}
      {ignoreAsk && (
        <ModalShell
          // ⚠ 加入忽略（写入 {where}）
          title={t('fs.ignoreAsk.title', {
            where:
              props.repoType === 'git'
                ? IGNORE_WHERE_LABEL[ignoreTarget]
                : // svn 的规则是属性，只能挂在已加入版本库的目录上（未版本化条目会挂到最近的这种上级目录）
                  // svn:ignore 属性 · 挂在最近的已加入版本库的目录，提交后随仓库分发
                  t('fs.ignoreAsk.svnWhere'),
          })}
          width={440}
          onClose={closeIgnore}
          foot={
            <>
              {/* 取消 */}
              <button onClick={closeIgnore}>{t('common.cancel')}</button>
              {/* svn 预案没回来前先别让用户确认：预填的还是条目名，此时提交会与展示的落点不符 */}
              <button className="primary" disabled={!ignorePattern.trim() || ignorePlan === 'loading'} onClick={doIgnore}>
                {/* 加入忽略 */}
                {t('fs.act.addIgnoreShort')}
              </button>
            </>
          }
        >
          <div className="dim small" style={{ marginBottom: 8, wordBreak: 'break-all' }}>
            {/* 加入忽略规则（默认当前文件名）： / 加入忽略规则（默认按路径锚定，/ 开头只忽略这一处，别处同名文件不受影响）： */}
            {props.repoType === 'git' ? t('fs.ignoreAsk.hintPreGit') : t('fs.ignoreAsk.hintPre')}<span className="mono">{ignoreAsk.rel}</span>
          </div>
          {ignorePlan && ignorePlan !== 'loading' && (
            <div className="small" style={{ marginBottom: 8, wordBreak: 'break-all', color: ignorePlan.degraded ? 'var(--warn)' : undefined }}>
              {ignorePlan.degraded ? (
                <>
                  {/* ⚠ svn 的忽略规则不能带路径：{rel} 所在目录尚未加入版本库，只能忽略整个 {rule}（写入 {target}）。想只忽略这一个，请先把该目录「添加到版本库」。 / 仓库根目录 */}
                  {t('fs.ignoreAsk.degraded', { rel: ignoreAsk.rel, rule: ignorePlan.rule, target: ignorePlan.target || t('fs.repoRootDir') })}
                </>
              ) : (
                <>
                  {/* 规则将写入： / 仓库根目录 */}
                  {t('fs.ignoreAsk.willWrite')}<span className="mono">{ignorePlan.target || t('fs.repoRootDir')}</span>
                </>
              )}
            </div>
          )}
          {/* 规则 */}
          <FormRow label={t('fs.ignoreAsk.ruleLabel')}>
            <input
              type="text"
              // 如 *.log 或 目录名/
              placeholder={t('fs.ignoreAsk.rulePlaceholder')}
              value={ignorePattern}
              onChange={(e) => setIgnorePattern(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter' && ignorePattern.trim() && ignorePlan !== 'loading') doIgnore();
              }}
              autoFocus
            />
          </FormRow>
        </ModalShell>
      )}

      {/* 取消忽略确认弹窗：变回未版本化(?)后可右键「添加到版本库」 */}
      {unignoreAsk && (
        <ConfirmModal
          // 取消忽略
          title={t('fs.act.unignore')}
          message={
            <div style={{ lineHeight: 1.7 }}>
              <div className="dim small mono" style={{ wordBreak: 'break-all' }}>
                {/* 目录 / 文件 */}
                {unignoreAsk.rel}（{unignoreAsk.isDir ? t('fs.kind.dir') : t('fs.kind.file')}）
              </div>
              {props.repoType === 'git' ? (
                <div style={{ marginTop: 8 }}>
                  {/* 将向 .gitignore 追加否定规则，该项将变为未版本化（?），之后可右键「添加到版本库」。 */}
                  {t('fs.unignore.gitNote')}
                  {unignoreAsk.isDir && (
                    // 若匹配的是父目录规则，该目录下其他文件将按剩余规则重新判定。
                    <div className="dim" style={{ marginTop: 6 }}>{t('fs.unignore.gitExtra')}</div>
                  )}
                </div>
              ) : (
                <div style={{ marginTop: 8 }}>
                  {/* 将删除匹配的忽略规则，该项将变为未版本化（?），之后可右键「添加到版本库」。 */}
                  {t('fs.unignore.svnNote')}
                  {/* 同目录下匹配该规则的其他文件也会一起变为未版本化（?）。 */}
                  <div className="dim" style={{ marginTop: 6 }}>{t('fs.unignore.svnExtra')}</div>
                </div>
              )}
            </div>
          }
          // 取消忽略
          confirmLabel={t('fs.act.unignore')}
          onConfirm={doUnignore}
          onCancel={() => setUnignoreAsk(null)}
        />
      )}

      {/* 单条说明编辑弹窗（注入描述：右键文件/文件夹「添加/修改说明…」） */}
      {descEdit && (
        <DescDialog
          rel={descEdit.rel}
          name={descEdit.name}
          desc={descEdit.desc}
          onClose={() => setDescEdit(null)}
          onDone={loadModuleIndex}
          onToast={props.onToast}
        />
      )}

      {/* md 文件说明注入弹窗 */}
      {moduleIndexModal && (
        <ModuleIndexDialog
          dir={data?.dir ?? ''}
          // （仓库根）
          dirLabel={data?.dir ?? t('fs.repoRoot')}
          md={moduleIndexModal.md}
          onClose={() => setModuleIndexModal(null)}
          onDone={loadModuleIndex}
          onToast={props.onToast}
        />
      )}

      {/* 常用文件夹管理弹窗（目录勾选树：勾选=加入/取消=移除） */}
      {favModal && (
        <FavDirsModal
          favs={favs}
          preload={preload}
          onSave={saveFavs}
          onPreloadAll={() => {
            for (const f of favs) preloadDir(f.path, true);
          }}
          onClose={() => setFavModal(false)}
        />
      )}

      {gridSizePop && (
        <GridSizePopover
          current={gridSize}
          sort={sort}
          x={gridSizePop.x}
          y={gridSizePop.y}
          onPick={pickGridSize}
          onToggleSort={toggleSort}
          onMouseEnter={cancelGridPopClose}
          onMouseLeave={scheduleGridPopClose}
        />
      )}
      {cleanupOpen && (
        <CleanupDialog
          dir={dir}
          repoType={props.repoType}
          onClose={() => setCleanupOpen(false)}
          onLocate={(rel) => {
            setCleanupOpen(false);
            jumpToFile(rel);
          }}
          onDelete={(paths) => props.onAction('fs-delete', paths)}
        />
      )}
      {batchRenameItems && (
        <BatchRenameDialog
          items={batchRenameItems}
          repoType={props.repoType}
          onClose={() => setBatchRenameItems(null)}
          onDone={() => {
            setBatchRenameItems(null);
            invalidateCache();
            void load(dir, true, true);
          }}
          onToast={props.onToast}
        />
      )}
      {/* 右键菜单：延迟关闭/悬停保持逻辑在此控制（onMouseEnter/onMouseLeave 透传给菜单） */}
      {ctx && (
        <ContextMenu
          x={ctx.x}
          y={ctx.y}
          items={ctx.items}
          onClose={closeCtx}
          onMouseEnter={cancelCtxClose} // 鼠标移入菜单 → 取消延迟关闭
          onMouseLeave={closeCtxSoon} // 鼠标移出菜单 → 延迟关闭
        />
      )}
      <FileTipCard
        tip={tip}
        statusEnabled={props.statusEnabled !== false}
        showChmodHint={props.chmodSupported === true && !props.shareReadOnly}
      />
    </div>
  );
}
