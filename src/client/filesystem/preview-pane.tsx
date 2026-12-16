/** 文件预览面板：文本语法高亮 / 图片 / Markdown 渲染 / 追溯(Blame)，含预览内搜索（/ 激活）。
 *  从 fs.tsx FsView 抽出（保持原行为不变，本组件不依赖文件列表状态）：
 *  - 开关由父级控制：FsView 写入预览目标（每次打开都是新对象）→ 本组件挂载并自行加载内容
 *    （get.cat / get.blame），目标变化即重置 md/blame/搜索/图片放大等内部模式并重新读取。
 *  - 键盘：预览打开期间的按键由本组件处理（/ 开搜索、搜索中 Esc 关搜索、Esc/←/Backspace 返回列表、
 *    其余键吞掉不让列表响应），与列表联动的焦点/滚动/跨行跳转定位逻辑保留在 FsView。
 *  - 错误分两级回调：文本读取失败（致命，退回列表）与展示类错误（图片加载失败，仅红条提示）。 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { get, post } from '../shared/api.js';
import { isImeComposing } from '../shared/utils.js';
import { ContextMenu, type CtxMenuItem } from '../ui/context-menu.js';
import { ConfirmModal } from '../ui/prompt.js';
import { Tooltip } from '../ui/tooltip.js';
import { AppIcon } from '../ui/ui.js';
import { IconExternal, IconRename } from '../ui/icons.js';
import { langOf, highlightLineCached } from '../shared/highlight.js';
import { InlineEditor, type InlineEditorHandle } from '../ui/inline-editor.js';
import { useContentCopyMenu } from '../ui/content-copy.js';
import { renderMarkdown } from '../shared/markdown.js';
import { MdThemePopover } from '../ui/md-theme-popover.js';
import { loadMdTheme, saveMdTheme, mdThemeVars, mdThemeName } from '../shared/md-theme.js';
import { loadMdLayout, saveMdLayout, loadFullMdLayout, saveFullMdLayout, loadMdGutter, saveMdGutter, type MdLayout, type MdGutter } from '../shared/md-layout.js';
import { MdTocPopover } from '../ui/md-toc.js';
import { MdTocDock, setMdTocDock, useMdTocDock } from '../ui/md-toc-dock.js';
import type { TocItem } from '../ui/md-toc.js';
import { officeKindOf, type OfficeFileKind } from '../shared/utils.js';
import { OfficeView } from './views/office-view.js';
import { ImageView, type ImageNav } from './views/image-view.js';
import { useMdToc } from '../ui/use-md-toc.js';
import { useSourceToc } from '../ui/use-source-toc.js';
import { useSourceOutline } from '../ui/use-source-outline.js';
import { useTocPinned, setTocPinned } from '../ui/use-toc-pinned.js';
import { flyToSessionPill } from '../animations/index.js';
import {
  loadFileDraft,
  saveFileDraft,
  clearFileDraft,
  setActiveSession,
  patchActiveSession,
  addSession,
  captureActiveSession,
} from '../shared/file-sessions.js';

/** 追溯日期列配色：按日期序号在色环上按**黄金角**取色——相邻日期的颜色差得最开，
 *  同一天永远同色；固定 S/L（低饱和暗色）保证 5 个浅色主题下都够对比度、又不抢语法高亮 */
function blameDateColor(index: number): string {
  return `hsl(${((index * 137.508) % 360).toFixed(1)}, 55%, 34%)`;
}

/** 预览目标：{文件名, 相对路径, 状态码?, 是否图片?}；文本内容由面板自行加载 */
export interface PreviewTarget {
  name: string;
  rel: string;
  /** 条目状态码：'?'=未版本化 / 'I'=忽略 → 无提交历史（追溯按钮禁用 + 顶部说明文案） */
  code?: string;
  /** 图片文件：直接显示原图（不经文本读取/diff） */
  img?: boolean;
  /** 内容搜索跳入的定位行（1-based）：文本就绪后滚动居中并高亮该行（独立于预览内搜索的高亮） */
  line?: number;
  /** 内容搜索跳入：读**工作区**版本（搜的是工作区内容，打开的必须同一份；否则行号对不上） */
  worktree?: boolean;
  /** 从挂起会话恢复：打开后切到对应模式并定位 */
  restore?: { mode: 'raw' | 'md' | 'editing'; line?: number; scrollTop?: number };
  /** 打开即全屏浏览（对比视图「全屏」复用文件预览） */
  full?: boolean;
  /** 从对比视图进入：退出全屏时回到对比（由父级处理） */
  fromDiff?: boolean;
}

interface Props {
  target: PreviewTarget;
  /** 视图是否激活：预览键盘监听只在激活时生效（与 FsView 键盘一致，防止隐藏时按键穿透误关） */
  active: boolean;
  /** 请求关闭预览（← / Esc / Backspace / 「← 返回列表」按钮） */
  onClose: () => void;
  /** 非致命错误（如图片加载失败）：顶部红条提示，预览保留 */
  onError: (msg: string) => void;
  /** 致命错误（文本读取失败）：父级红条提示并退回列表（对应旧 openFile 读取失败后的行为） */
  onOpenError: (msg: string) => void;
  /** 内联编辑保存成功：父级据此刷新列表（文件状态会从干净变成 M）并提示 */
  onSaved?: (msg: string) => void;
  /** 复制结果提示（内容区右键菜单 / Ctrl+A 后的复制走全局 toast） */
  onToast?: (msg: string, err?: boolean) => void;
  /** 从对比视图进入的全屏退出时：父级返回对比视图（并关闭文件预览） */
  onExitFull?: () => void;
  /** 当前项目根/类型：编辑草稿按项目隔离，会话快照也带上它 */
  repoRoot?: string;
  repoType?: 'svn' | 'git' | 'dir';
  /** 远程共享访问：外部程序会在服务器桌面打开，访客看不到 → 只保留浏览器内编辑 */
  remote?: boolean;
  /** 图片预览：当前目录可见图片列表与当前下标（上一张/下一张按钮、缩略图条、键盘切换用；
   *  图片不在当前目录列表（如胶囊会话恢复）时为 undefined） */
  imageNav?: ImageNav;
}

/** Word 目录跳转：把标题滚到预览区顶部（留 12px 间隙），直接到位不搞平滑动画。
 *  ⚠ 不能直接用 getBoundingClientRect + scrollTop 一步算目标：旧 Chromium（如自带浏览器 93）的
 *  CSS zoom 下两者单位尺度不一致（scrollTop 是未缩放单位、rect 是缩放后视觉像素），算出来的位置
 *  会偏到一半；这里按实测反馈迭代校准（新浏览器 1 步到位，旧浏览器 2~3 步）。 */
function scrollToDocxHeading(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  let sc: HTMLElement | null = null;
  for (let p = el.parentElement; p; p = p.parentElement) {
    const s = getComputedStyle(p);
    if (s.overflowY === 'auto' || s.overflowY === 'scroll') {
      sc = p;
      break;
    }
  }
  if (!sc) {
    el.scrollIntoView({ block: 'start' });
    return;
  }
  const container: HTMLElement = sc;
  const offOf = (): number => el.getBoundingClientRect().top - container.getBoundingClientRect().top;
  /** 视觉 px / scrollTop 单位 的换算比例（普通浏览器 = 1；旧 Chromium 的 CSS zoom 下 = 1/zoom 左右） */
  let scale = 1;
  for (let i = 0; i < 6; i++) {
    const off = offOf();
    const delta = off - 12;
    if (Math.abs(delta) <= 1) break;
    const before = container.scrollTop;
    container.scrollTop = before + delta / scale;
    const moved = container.scrollTop - before;
    if (Math.abs(moved) < 0.5) break; // 到顶/到底滚不动了
    const off2 = offOf();
    const visualMoved = off - off2;
    if (Math.abs(visualMoved) > 0.5) scale = Math.abs(visualMoved / moved);
    if (Math.abs(off2 - 12) <= 1) break;
  }
}

export function PreviewPane(props: Props) {
  const { target } = props;
  /** 办公文档预览类型（PDF / Word .docx / Excel .xlsx；null = 非办公文件）。
   *  按扩展名判定：双击进入专用预览，不走文本读取（二进制会失败）也不再拦截 */
  const officeKind: OfficeFileKind | null = officeKindOf(target.name);
  /** 原文内容（null = 加载中；img 目标不使用） */
  const [text, setText] = useState<string | null>(null);
  /** 内容搜索跳入的定位行（1-based；渲染高亮 + 文本就绪后滚动居中） */
  const [jumpLine, setJumpLine] = useState<number | undefined>(target.line);
  // md 文件渲染预览模式（预览按钮切换；false=原文高亮，true=Markdown 渲染）
  const [mdPreview, setMdPreview] = useState(false);
  const [blameMode, setBlameMode] = useState(false);
  const [blameData, setBlameData] = useState<{ rev: string; author: string; date: string; line: number; text: string }[]>([]);
  /** 追溯行悬浮：版本/作者/日期 + 提交说明（按 rev 缓存，悬浮时才取） */
  const [blameTip, setBlameTip] = useState<{
    x: number;
    y: number;
    rev: string;
    author: string;
    date: string;
    msg?: string;
  } | null>(null);
  const blameMsgCache = useRef(new Map<string, string>());
  const blameMsgLoading = useRef(new Set<string>());
  /** 浮层位置直接改 DOM（高频 mousemove 不 setState，避免整块预览重渲染） */
  const blameTipEl = useRef<HTMLDivElement | null>(null);
  const blameTipPos = useRef({ x: 0, y: 0 });
  const blameTipRaf = useRef(0);
  /** 追溯的修改人筛选：空集 = 不过滤（默认显示所有人的代码）；可多选，点一次加、再点一次取消 */
  const [authorFilter, setAuthorFilter] = useState<Set<string>>(new Set());
  /** 追溯日期 → 颜色：同一天同色；按日期先后取色，相邻两天必然不同色 */
  const blameDateColors = useMemo(() => {
    const dates = [...new Set(blameData.map((b) => b.date).filter(Boolean))].sort();
    const map = new Map<string, string>();
    dates.forEach((d, i) => map.set(d, blameDateColor(i)));
    return map;
  }, [blameData]);
  /** 修改人 + 各自改了行数（筛选条上的筹码；按行数从多到少） */
  const blameAuthors = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of blameData) counts.set(b.author, (counts.get(b.author) ?? 0) + 1);
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([author, count]) => ({ author, count }));
  }, [blameData]);
  /** 筛选后实际渲染的行（带原始下标：搜索定位的 ref / 匹配都用它）。
   *  日期"只显示一次"要按**可见行**判断——否则被隐藏那行是当天第一行时，日期会整块消失 */
  const blameVisible = useMemo(
    () => blameData.map((b, i) => ({ b, i })).filter(({ b }) => authorFilter.size === 0 || authorFilter.has(b.author)),
    [blameData, authorFilter],
  );
  const blameShownCount = blameVisible.length;
  /** 追溯「版本+作者」列宽：按当前文件最长的一条自适应（上限 140px，保持原长作者布局）。
   *  固定 140px 是按 Git 长作者设计的，SVN 的短作者（如 wuqd）右边会空出一大片（用户实报）。
   *  用 ch 单位：等宽字体下 1 个 ASCII ≈ 1ch，全角字符按 2ch 计，跟随用户字体大小。 */
  const blameMetaWidth = useMemo(() => {
    let cells = 0;
    for (const b of blameData) {
      const text = `${b.rev} ${b.author}`;
      let n = 0;
      for (const ch of text) n += /[⺀-鿿＀-￯]/.test(ch) ? 2 : 1;
      cells = Math.max(cells, n);
    }
    return `min(140px, ${Math.max(5, cells + 1)}ch)`;
  }, [blameData]);
  /** 点筹码：没选就加上、已选就取消（多选叠加） */
  const toggleAuthor = useCallback((author: string) => {
    setAuthorFilter((prev) => {
      const next = new Set(prev);
      if (next.has(author)) next.delete(author);
      else next.add(author);
      return next;
    });
  }, []);
  // 原文预览搜索
  const [searchQ, setSearchQ] = useState('');
  const [searchActive, setSearchActive] = useState(false);
  const [matchIdx, setMatchIdx] = useState(0);
  /** md/图片预览图片放大查看（点击图片 → 全屏显示原图） */
  const [imgViewer, setImgViewer] = useState<string | null>(null);
  /** 内联编辑：编辑本体（草稿/三件套/保存）在独立组件 InlineEditor 里（preview 与 diff 右栏共用）。
   *  保存后**留在编辑态**，只把正文同步成刚保存的内容。 */
  const [editing, setEditing] = useState(false);
  /** 编辑器的命令式句柄（保存按钮触发）+ 脏状态（保存按钮点亮） */
  const editorRef = useRef<InlineEditorHandle>(null);
  const [editDirty, setEditDirty] = useState(false);
  /** 编辑态「返回」：有未保存修改时先弹确认（保存并返回 / 不保存返回） */
  const [backAsk, setBackAsk] = useState(false);
  const backAskRef = useRef(false);
  backAskRef.current = backAsk;
  /** 本文件的本地未保存草稿（所有编辑自动保存；恢复编辑时作为初始内容） */
  const [draftText, setDraftText] = useState<string | null>(null);
  /** 编辑光标行（挂起会话记录"编辑到哪一行"） */
  const [cursorLine, setCursorLine] = useState<number | undefined>(undefined);
  /** 当前显示内容：有未保存草稿时优先显示草稿（编辑 ↔ 预览实时切换） */
  const displayText = draftText ?? text;
  /** 预览滚动容器：会话记录/恢复滚动位置 */
  const diffRef = useRef<HTMLDivElement | null>(null);
  /** 编辑 → md 预览：退出编辑后要滚到的渲染标题下标（源码行对应的最近标题） */
  const mdExitScrollIdxRef = useRef<number | null>(null);
  /** 挂起会话的恢复只应用一次（文本加载后） */
  const restoreDone = useRef(false);
  /** 内容区右键菜单：无选区只有「复制全部内容」，有选区再加「复制所选内容」（复制全文用原文，不含行号） */
  const copyMenu = useContentCopyMenu(() => text ?? '', props.onToast);
  /** 原文的行尾风格：**textarea 会把 CRLF 规范化成 LF**（浏览器行为），保存前得按这个还原，
   *  否则 CRLF 文件存一次就变成整文件 diff —— 用户会以为工具把他的文件改乱了 */
  const eolRef = useRef<'\n' | '\r\n'>('\n');
  /** 「编辑」的程序选择菜单：点按钮时按扩展名拉一次可选程序 */
  const [editMenu, setEditMenu] = useState<{ x: number; y: number; items: CtxMenuItem[] } | null>(null);
  const openEditMenu = async (ev: React.MouseEvent) => {
    const ext = props.target.name.split('.').pop()?.toLowerCase() ?? '';
    let apps: { name: string; exec: string; icon: string }[] = [];
    let chooseOpen: string | null | undefined;
    try {
      const r = await get.appsFor(ext);
      apps = r.apps ?? [];
      chooseOpen = r.chooseOpen;
    } catch {
      /* 探测失败就只留"系统默认程序"那一项，别把按钮点死 */
    }
    const run = (exec: string) => {
      setEditMenu(null);
      void post
        .openWith(props.target.rel, exec)
        .then((x) => {
          // 打开失败
          if (!x.ok) props.onError(x.message || t('fs.pv.openFailedShort'));
        })
        // 打开失败: {msg}
        .catch((e: Error) => props.onError(t('fs.menu.openFailed', { msg: e.message })));
    };
    // 办公文档（PDF/Word/Excel）只读预览、没有正文可内联编辑：菜单只给外部程序
    const canEditInline = !officeKind && !(fileEnc || fileTruncated);
    // 外部程序走服务端、在应用所在机器上启动：远程访客看不到也操作不了服务器桌面，
    // 因此远程只保留浏览器内的「直接编辑」。
    const externalItems: CtxMenuItem[] = props.remote
      ? []
      : [
          {
            icon: <IconExternal />,
            // 用系统默认程序打开
            label: t('fs.pv.openDefaultApp'),
            // 不给内联编辑时得说明原因，别让用户以为是功能坏了
            title: fileTruncated
              // 文件过大（超过 5MB），未读取全文，不支持内联编辑；请用外部程序打开
              ? t('fs.pv.tooLargeNoEdit')
              : fileEnc
                // 该文件是 {enc} 编码，不支持内联编辑（怕改坏原编码）
                ? t('fs.pv.encNoEdit', { enc: fileEnc })
                : undefined,
            action: () => run(''),
          },
          ...(apps.length ? [{ sep: true } as CtxMenuItem] : []),
          // 程序图标与右键「打开方式…」同源（/api/icon 按 .desktop 的 Icon 名查），取不到会回退通用文件图标
          ...apps.slice(0, 6).map((a) => ({ icon: <AppIcon icon={a.icon} />, label: a.name, action: () => run(a.exec) })),
          ...(chooseOpen
            ? [
                { sep: true } as CtxMenuItem,
                // 选择其他应用…
                { icon: <IconExternal />, label: t('fs.menu.chooseApp'), action: () => run(chooseOpen!) },
              ]
            : []),
        ];
    const items: CtxMenuItem[] = [
      // 第一项：工具内直接改（改完就能提交，不用切出去）。
      // **只给"读全了的 UTF-8"**：
      //  ① 非 UTF-8（用户决策）：编码是"不是合法 UTF-8 就当 GB18030"猜出来的 —— 猜错时（日文/繁体/韩文）
      //     内容看着像正常汉字、改完保存却把原编码毁掉；真 GBK 与猜错的在探测层**无法区分**。
      //  ② 超限文件：正文是占位符不是真内容，保存会把占位符写进文件。
      // 两种都只走下面的外部程序（它们认编码更准、也不受我们的大小限制）。
      ...(canEditInline
        ? [
            // ✎ 直接编辑（图标放左侧，与下面各程序的图标列对齐）
            { icon: <IconRename size={14} />, label: t('fs.pv.editHere'), action: startEdit },
            ...(externalItems.length ? [{ sep: true } as CtxMenuItem] : []),
          ]
        : []),
      // 想用外部编辑器时再往下选。**不替用户自动选默认程序**：不少系统上 .md/.txt 默认关联的是
      // 浏览器或只读预览器，直接点下去等于什么也改不了
      ...externalItems,
      // 远程 + 文件不能内联编辑：明确说明，别让用户以为功能坏了
      ...(props.remote && !canEditInline
        ? [{ icon: <IconExternal />, label: t('fs.pv.externalLocalOnly'), disabled: true }]
        : []),
    ];
    setEditMenu({ x: ev.clientX, y: ev.clientY, items });
  };
  /** 全屏浏览：面板浮到最上层铺满窗口（长文阅读用）。只切 className，DOM 不重挂 → 滚动位置不丢 */
  const [full, setFull] = useState(false);
  /** 从对比视图进入全屏：退出全屏 = 回到对比（父级切视图），不留在文件预览 */
  const fromDiffRef = useRef(Boolean(target.fromDiff));
  fromDiffRef.current = Boolean(target.fromDiff);
  /** 全屏切换（按钮与 Esc 共用）：对比进来的退出时交给父级返回对比 */
  const toggleFull = () => {
    if (!fullRef.current) {
      setFull(true);
      // md 文件进全屏默认进渲染预览（全屏就是用来读的；想改原文可在全屏里切「查看原文」）。
      // 编辑态不切：正文在 textarea 里，预览按钮另有语义。
      if (isMd && !editing) setMdPreview(true);
      return;
    }
    if (fromDiffRef.current) props.onExitFull?.();
    else setFull(false);
  };
  /** md 阅读主题（只染文档区，与界面主题无关）；localStorage 持久化，「跟随界面」= 'follow' */
  const [mdTheme, setMdTheme] = useState(loadMdTheme);
  /** md 正文布局（非全屏）：居中阅读列 / 靠左铺满；localStorage 持久化 */
  const [mdLayout, setMdLayout] = useState<MdLayout>(loadMdLayout);
  /** md 正文布局（全屏）：单独偏好、默认靠左（非全屏选过居中也别带进全屏） */
  const [mdFullLayout, setMdFullLayout] = useState<MdLayout>(loadFullMdLayout);
  /** 当前生效的布局：全屏用全屏偏好，非全屏用非全屏偏好 */
  const viewLayout: MdLayout = full ? mdFullLayout : mdLayout;
  /** 全屏 + 靠左时右侧留白比例（满宽 / 1/5 / 1/4 / 1/3，默认 1/3）；非全屏不使用 */
  const [mdGutter, setMdGutter] = useState<MdGutter>(loadMdGutter);
  /** 留白比例菜单位置（null = 未打开） */
  const [gutterMenu, setGutterMenu] = useState<{ x: number; y: number } | null>(null);
  /** md 主题气泡位置（null = 未打开） */
  const [mdThemePop, setMdThemePop] = useState<{ x: number; y: number } | null>(null);
  /** 文档目录气泡：只记按钮底边 y（水平位置由浮层自己贴窗口右侧算） */
  const [tocPop, setTocPop] = useState<{ y: number; x: number } | null>(null);
  /** 目录按钮的右键菜单（展开时才弹）：固定 / 取消固定。未展开不提供菜单（用户定稿）。 */
  const [tocPinMenu, setTocPinMenu] = useState<{ x: number; y: number } | null>(null);
  /** 目录固定状态（阅读/编辑/diff 共用，存 localStorage） */
  const tocPinned = useTocPinned();
  /** 全屏阅读的左侧目录栏是否展开（默认开；关闭偏好存 localStorage） */
  const tocDockOpen = useMdTocDock();
  /** Word 文档标题目录（DocxView 解析并映射好锚点后上报；用于左侧目录栏） */
  const [docxToc, setDocxToc] = useState<TocItem[]>([]);
  /** Word 当前阅读到的标题（滚动跟随高亮，逻辑与 md 目录一致） */
  const [docxActiveId, setDocxActiveId] = useState<string | null>(null);
  /** 办公文档当前页/总页数（预览区底部中央悬浮页码指示；null = 不显示） */
  const [officePage, setOfficePage] = useState<{ cur: number; total: number } | null>(null);
  const [indicatorPos, setIndicatorPos] = useState<{ left: number; bottom: number } | null>(null);
  /** 右键目录按钮：展开时弹固定菜单；未展开只吞掉浏览器默认菜单（不提供功能） */
  const onTocButtonContext = (e: React.MouseEvent, open: boolean) => {
    e.preventDefault();
    if (!open) return;
    setTocPinMenu({ x: e.clientX, y: e.clientY });
  };
  /** 目录条目 / md 正文容器：公共 hook（渲染后从 DOM 提取标题并挂锚点，文件预览与差异预览共用） */
  const {
    bodyRef: mdBodyRef,
    items: tocItems,
    activeId: tocActiveId,
    rescan: rescanToc,
    clear: clearToc,
    jump: jumpToc,
  } = useMdToc();
  /** 编辑态目录：正文在 textarea 里（没有渲染后的 DOM 可扫），条目按**草稿源码**实时解析；
   *  点条目让编辑器跳到源码行（InlineEditor.gotoLine），不用挂锚点 */
  const [editTocText, setEditTocText] = useState('');
  const [editTocPop, setEditTocPop] = useState<{ y: number; x: number } | null>(null);
  const editTocItems = useSourceToc(editing ? editTocText : '');
  /** 当前**正文源码**的标题（含行号）：md 预览切到编辑时，把阅读位置换算成源码行 */
  const sourceTocItems = useSourceToc(displayText ?? '');
  /** 代码大纲浮层位置（浏览态 / 编辑态各一） */
  const [outlinePop, setOutlinePop] = useState<{ y: number; x: number } | null>(null);
  const [editOutlinePop, setEditOutlinePop] = useState<{ y: number; x: number } | null>(null);
  const previewRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  /** 顶部说明文案（与旧 openFile 打开时生成的 note 一致；img 目标无说明） */
  // 未版本化文件（原文） / 无差异 — 文件原文
  const note = target.img
    ? undefined
    : target.worktree
      ? t('fs.pv.worktree') // 内容搜索跳入：显示的是工作区版本（可能含未提交修改），不能说"无差异"
      : target.code === '?'
        ? t('fs.pv.unversioned')
        : t('fs.pv.noDiff');
  /** 非 UTF-8 文件（GBK 等）的编码提示：不提示的话，用户会以为文件本来就是 UTF-8 */
  const [fileEnc, setFileEnc] = useState('');
  /** 超大文件（>5MB）：正文是"（文件过大，未读取全文）"**占位符**而非真内容，
   *  拿去编辑保存就会把这句话写进文件 —— 和 fileEnc 一样不给内联编辑 */
  const [fileTruncated, setFileTruncated] = useState(false);
  const isMd = target.name.toLowerCase().endsWith('.md');
  /** 代码大纲（非 md）：浏览态与编辑态各一份——编辑态按草稿防抖解析，点条目让编辑器跳行 */
  const outlineItems = useSourceOutline(displayText ?? '', target.name, !editing && !isMd);
  const editOutlineItems = useSourceOutline(editing ? editTocText : '', target.name, editing && !isMd);
  /** md 阅读主题的 inline 变量（只打给 md 的预览容器；「跟随界面」为 undefined 不覆盖） */
  const mdVars = isMd ? mdThemeVars(mdTheme) : undefined;

  /** 文档目录：md 渲染完成后从 **DOM** 提取标题（见 use-md-toc），并给它们挂上锚点 id。
   *  mdTheme 也要入依赖：切 md 主题会重设 innerHTML，锚点 id 得重新挂。 */
  useEffect(() => {
    if (!mdPreview) {
      clearToc();
      return;
    }
    rescanToc();
  }, [displayText, mdPreview, mdTheme, clearToc, rescanToc]);

  /** 离开预览态（切「查看原文」）时收起目录气泡：此时正文容器已卸载，
   *  mdBodyRef 变 null，条目点下去也是"完全没反应"。 */
  useEffect(() => {
    if (!mdPreview) setTocPop(null);
  }, [mdPreview]);

  /** 进全屏时收起目录浮层：全屏的目录是左侧常驻栏，两套同时出现会重复。 */
  useEffect(() => {
    if (full) setTocPop(null);
  }, [full]);

  /** 退出编辑态时收起编辑态浮层（目录 / 大纲）：按钮已消失，浮层留着点也够不到编辑器 */
  useEffect(() => {
    if (!editing) {
      setEditTocPop(null);
      setEditOutlinePop(null);
    }
  }, [editing]);

  // 目标变化（FsView 每次打开都写入新对象）→ 重置内部模式并重新读取内容
  useEffect(() => {
    setMdPreview(false); // 重新打开文件回到原文模式
    setFull(Boolean(target.full)); // 重新打开文件按目标设置全屏（对比视图「全屏」复用）
    setMdThemePop(null); // 关掉可能开着的 md 主题气泡（主题本身是持久偏好，不重置）
    setBlameMode(false);
    setBlameData([]);
    setAuthorFilter(new Set()); // 换文件不带旧筛选：新文件的作者完全是另一批
    setSearchActive(false);
    setSearchQ('');
    setMatchIdx(0);
    // 换文件必须退出内联编辑：InlineEditor 的草稿只在挂载时取初值，不退出的话，
    // 编辑 A 时切到 B，点保存会把 A 的内容写进 B（数据损坏）。编辑菜单同理，闭包里是旧文件。
    setEditing(false);
    setEditDirty(false);
    setEditMenu(null);
    setJumpLine(target.line); // 内容搜索跳入的定位行（普通打开为 undefined）
    // 本文件的未保存草稿（所有编辑自动保存；切项目/刷新后仍能恢复）
    const draft = props.repoRoot ? loadFileDraft(props.repoRoot, target.rel) : null;
    setDraftText(draft);
    setCursorLine(undefined);
    restoreDone.current = false;
    setImgViewer(null);
    setDocxToc([]);
    setOfficePage(null);
    if (target.img || officeKind) {
      setText(null);
      return;
    }
    let cancelled = false;
    setText(null); // 进入加载态
    setFileEnc('');
    setFileTruncated(false);
    get
      .cat(target.rel, !!target.worktree)
      .then((r) => {
        if (cancelled) return;
        // 读取失败
        if (!r.ok) throw new Error(r.error ?? t('fs.pv.readFailed'));
        setFileEnc(r.encoding ?? '');
        setFileTruncated(!!r.truncated);
        eolRef.current = r.output.includes('\r\n') ? '\r\n' : '\n'; // 记下原文行尾
        setText(r.output);
        // 有未保存草稿 → 直接进编辑态，接着上次的修改继续改（用户要求：列表已标「未保存」，
        // 双击进去不该还停在只读原文）。守卫与「编辑」菜单一致：非 UTF-8 / 超限文件不给内联编辑；
        // 草稿与磁盘一致（已无实际修改）也不进。胶囊恢复（target.restore）按它自己的模式走，不抢。
        if (!target.restore && draft !== null && draft !== r.output && !r.encoding && !r.truncated) {
          props.onToast?.(t('fs.pv.draftRestored'));
          setEditing(true);
        }
      })
      .catch((err: Error) => {
        if (!cancelled) props.onOpenError(err.message); // 读取失败：父级红条 + 退回列表（旧 openFile 同款终态）
      });
    return () => {
      cancelled = true;
    };
  }, [target]); // eslint-disable-line react-hooks/exhaustive-deps -- target 每次打开都是新对象

  /** 从挂起会话恢复：文本就绪后切到对应模式并定位（只应用一次） */
  useEffect(() => {
    const r = target.restore;
    if (!r || restoreDone.current || text === null) return;
    restoreDone.current = true;
    if (r.mode === 'editing') {
      if (draftText && draftText !== text) props.onToast?.(t('fs.pv.draftRestored'));
      if (r.line) setJumpLine(r.line);
      setEditing(true);
    } else {
      if (r.mode === 'md') setMdPreview(true);
      if (r.scrollTop != null) {
        const top = r.scrollTop;
        requestAnimationFrame(() => {
          const el = diffRef.current;
          if (el) el.scrollTop = top;
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 文本就绪后应用一次
  }, [text, target, draftText]);

  /** 把当前预览状态报到会话模块：切换项目时 capture 成右侧悬浮胶囊（diff 等视图不经过这里） */
  useEffect(() => {
    if (!props.repoRoot || !props.repoType || target.img) return;
    const mode = editing ? 'editing' : mdPreview ? 'md' : 'raw';
    setActiveSession({
      root: props.repoRoot,
      type: props.repoType,
      rel: target.rel,
      name: target.name,
      mode,
      dirty: editing ? editDirty : Boolean(draftText && text !== null && draftText !== text),
      line: editing ? cursorLine : jumpLine,
      scrollTop: diffRef.current?.scrollTop,
      ts: Date.now(),
    });
  }, [
    target,
    editing,
    mdPreview,
    editDirty,
    cursorLine,
    jumpLine,
    draftText,
    text,
    props.repoRoot,
    props.repoType,
  ]);
  // 离开预览（组件卸载）时清掉活动快照，避免切到别处后还挂着旧文件
  useEffect(() => () => setActiveSession(null), []);

  /** 编辑 → md 预览：等渲染内容挂好标题锚点后，滚到编辑时所处章节 */
  useEffect(() => {
    if (editing || !mdPreview) return;
    const idx = mdExitScrollIdxRef.current;
    if (idx == null) return;
    let tries = 0;
    const run = () => {
      // 期间用户点了目录 / 自己滚了正文：这次「回到编辑前章节」的定位作废，
      // 别再补一次把用户刚跳到的位置拉回去（用户实报：点目录只跳一点点又弹回原处）
      if (mdExitScrollIdxRef.current !== idx) return;
      const diff = diffRef.current;
      const head = diff?.querySelector<HTMLElement>(`#md-h-${idx}`);
      if (!diff || !head) {
        if (tries++ < 10) requestAnimationFrame(run);
        return;
      }
      mdExitScrollIdxRef.current = null;
      const dr = diff.getBoundingClientRect();
      const hr = head.getBoundingClientRect();
      diff.scrollTop += hr.top - dr.top - 8; // 标题贴顶（留一点余量）
    };
    requestAnimationFrame(run);
  }, [editing, mdPreview, text, mdTheme]);

  /** 预览滚动：只更新会话快照的滚动位置（不触发渲染） */
  const onDiffScroll = () => {
    patchActiveSession({ scrollTop: diffRef.current?.scrollTop ?? 0 });
  };

  /** 浮层位置跟随鼠标（只改 DOM，不触发渲染） */
  const moveBlameTip = () => {
    blameTipRaf.current = 0;
    const el = blameTipEl.current;
    if (!el) return;
    const left = Math.min(blameTipPos.current.x + 14, Math.max(8, window.innerWidth - 440));
    const top = Math.min(blameTipPos.current.y + 18, Math.max(8, window.innerHeight - 180));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  };

  /** 追溯行悬浮（事件委托）：只在**左侧信息列**（时间/版本/作者/行号）显示提交说明；
   *  鼠标落在代码文本区（.pv-src）或行外时隐藏 */
  const onBlameMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!blameMode) return;
    const target = e.target as HTMLElement;
    const el = target.closest<HTMLElement>('[data-blame-rev]');
    if (!el || target.closest('.pv-src')) {
      setBlameTip(null);
      return;
    }
    const rev = el.dataset.blameRev ?? '';
    const author = el.dataset.blameAuthor ?? '';
    const date = el.dataset.blameDate ?? '';
    blameTipPos.current = { x: e.clientX, y: e.clientY };
    const cached = blameMsgCache.current.get(rev);
    setBlameTip((cur) =>
      // 同一行：位置交给 rAF 直接改 DOM，状态不变化（避免高频重渲染）
      cur && cur.rev === rev ? cur : { x: e.clientX, y: e.clientY, rev, author, date, msg: cached },
    );
    if (!blameTipRaf.current) blameTipRaf.current = requestAnimationFrame(moveBlameTip);
    if (cached === undefined && !blameMsgLoading.current.has(rev)) {
      blameMsgLoading.current.add(rev);
      void get
        .commitMessage(rev)
        .then((r) => blameMsgCache.current.set(rev, r.message ?? ''))
        .catch(() => blameMsgCache.current.set(rev, ''))
        .finally(() => {
          blameMsgLoading.current.delete(rev);
          setBlameTip((cur) => (cur && cur.rev === rev ? { ...cur, msg: blameMsgCache.current.get(rev) ?? '' } : cur));
        });
    }
  };
  const hideBlameTip = () => setBlameTip(null);
  // 退出追溯 / 关闭预览时清掉浮层与未执行的 rAF
  useEffect(() => {
    if (blameMode) return;
    setBlameTip(null);
    if (blameTipRaf.current) {
      cancelAnimationFrame(blameTipRaf.current);
      blameTipRaf.current = 0;
    }
  }, [blameMode]);
  useEffect(
    () => () => {
      if (blameTipRaf.current) cancelAnimationFrame(blameTipRaf.current);
    },
    [],
  );

  /** 「稍后看」：把当前文件（含模式/草稿/光标/滚动）挂到右侧胶囊，回到文件列表。
   *  from 传鼠标坐标：点击瞬间发射一条飞行线飞向新出现的胶囊（像「更新仓库」的起飞特效） */
  const later = (from: { x: number; y: number }) => {
    const snap = captureActiveSession();
    if (snap) {
      addSession(snap);
      flyToSessionPill(from, `${snap.root}:${snap.rel}`);
    }
    props.onClose();
  };

  /** 进入内联编辑（「编辑」菜单的第一项）。**只对 UTF-8 开**，原因见 openEditMenu */
  const startEdit = () => {
    setEditMenu(null);
    // 内容还没读到（加载中/读取失败）：没有正文可编辑。读取失败时服务端现在返回 ok:false
    // 而不是空串，父级会退回列表；这里再挡一道，防止拿 '' 进编辑器后保存成空文件。
    if (text === null) {
      // 读取失败
      props.onError(t('fs.pv.readFailed'));
      return;
    }
    // 纵深防御：菜单里已经不给非 UTF-8 这一项了，这里再挡一道
    // （fileEnc 要等内容读完才有，万一它在菜单渲染之后才到，菜单里会短暂出现这一项）
    if (fileEnc) {
      // 该文件是 {enc} 编码，不支持内联编辑（怕改坏原编码）；请用外部程序打开
      props.onError(t('fs.pv.encNoEditFull', { enc: fileEnc }));
      return;
    }
    if (fileTruncated) {
      // 文件过大（超过 5MB），未读取全文，不支持内联编辑；请用外部程序打开
      props.onError(t('fs.pv.tooLargeNoEdit'));
      return;
    }
    // 从预览切回编辑（或恢复草稿）时重读本地草稿：拿到切换前的最新修改
    if (props.repoRoot) {
      const d = loadFileDraft(props.repoRoot, target.rel);
      if (d !== null) setDraftText(d);
    }
    // 有未保存草稿：进入编辑即恢复，并提示来源
    if (draftText && draftText !== text) props.onToast?.(t('fs.pv.draftRestored'));
    // md 预览 → 编辑：保持当前阅读位置（当前章节标题对应的源码行，编辑器进入时定位到该行）
    if (mdPreview) {
      const idx = tocItems.findIndex((h) => h.id === tocActiveId);
      const line = idx >= 0 ? Number(sourceTocItems[idx]?.id ?? 0) : 0;
      if (line > 0) setJumpLine(line);
    }
    setEditDirty(false); // 干净进入（保存按钮先灭，改了才亮）——有草稿时编辑器挂载后会立刻点亮
    setEditing(true);
  };
  /** md 预览切换（浏览态：预览/原文；编辑态：编辑 → 预览，保留草稿实时切换） */
  const toggleMdPreview = () => {
    if (editing) {
      // 编辑 → 预览：不清草稿（自动保存的修改继续显示在预览里），按光标位置滚到对应章节
      const line = cursorLine ?? jumpLine ?? 1;
      if (line > 1) {
        let idx = -1;
        sourceTocItems.forEach((it, i) => {
          if (Number(it.id) <= line) idx = i;
        });
        mdExitScrollIdxRef.current = idx >= 0 ? idx : null;
      } else {
        mdExitScrollIdxRef.current = null;
      }
      setEditing(false);
      setMdPreview(true);
      return;
    }
    setMdPreview((v) => !v);
  };

  /** 编辑态「返回」：无未保存修改直接退出；有则先确认（保存并返回 / 不保存返回） */
  const leaveEdit = () => {
    // 编辑 → 预览：保持编辑时的位置（md 预览按最近的源码标题，原文按行）
    const line = cursorLine ?? jumpLine ?? 1;
    if (line > 1) {
      if (mdPreview) {
        let idx = -1;
        sourceTocItems.forEach((it, i) => {
          if (Number(it.id) <= line) idx = i;
        });
        mdExitScrollIdxRef.current = idx >= 0 ? idx : null;
      } else {
        setJumpLine(line); // 原文：jumpLine 的 effect 会滚动到该行
      }
    } else if (mdPreview) {
      mdExitScrollIdxRef.current = null; // 第一行之前：退出后回到顶部
    }
    // 退出编辑 = 放弃本地草稿（保存过的内容已写盘，草稿无需保留）
    if (props.repoRoot) clearFileDraft(props.repoRoot, target.rel);
    setEditing(false);
  };
  const onEditBack = () => {
    if (!editDirty) {
      leaveEdit();
      return;
    }
    setBackAsk(true);
  };
  /** 保存成功后再退出；保存失败留在编辑态（错误条已提示） */
  const saveAndBack = async () => {
    setBackAsk(false);
    const ok = await editorRef.current?.save();
    if (ok) leaveEdit();
  };

  /** md-render 容器点击：图片则放大查看；代码块的「复制」按钮则复制该块代码（事件代理——
   *  按钮由 renderMarkdown 输出的 HTML 生成，React 事件照样能冒泡到这里） */
  const onMdRenderClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (el.tagName === 'IMG') {
      setImgViewer((el as HTMLImageElement).src);
      return;
    }
    if (!el.classList.contains('md-copy')) return;
    const code = el.closest('pre')?.querySelector('code')?.textContent ?? '';
    void navigator.clipboard?.writeText(code).then(() => {
      // 就地反馈：按钮短暂变「已复制」，1.5 秒后复原
      el.textContent = t('fs.pv.copied');
      el.classList.add('copied');
      setTimeout(() => {
        el.textContent = t('fs.pv.copyCode');
        el.classList.remove('copied');
      }, 1500);
    });
  };
  useEffect(() => {
    if (!imgViewer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setImgViewer(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [imgViewer]);

  // 预览键盘（原来在 FsView 键盘 handler 的 preview 分支）：/ 开搜索 · 搜索中 Esc 关搜索 ·
  // Esc/←/Backspace 返回列表 · 其余键吞掉（预览打开时列表键盘不生效）
  const searchActiveRef = useRef(searchActive);
  searchActiveRef.current = searchActive;
  const fullRef = useRef(full);
  fullRef.current = full;
  const mdPopRef = useRef(mdThemePop);
  mdPopRef.current = mdThemePop;
  // 叠层顺序：图片灯箱 / 目录气泡 / 编辑态都各自有 Esc 语义，不能被下面的"返回列表"抢走
  const imgViewerRef = useRef(imgViewer);
  imgViewerRef.current = imgViewer;
  const tocPopRef = useRef(tocPop);
  tocPopRef.current = tocPop;
  const editingRef = useRef(editing);
  editingRef.current = editing;
  const editDirtyRef = useRef(editDirty);
  editDirtyRef.current = editDirty;
  /** Word 目录滚动跟随：当前阅读到的标题（最后一个越过滚动容器顶部的；滚到底归最后一节），
   *  与 md 目录同一套判定逻辑（use-md-toc 的 computeActive） */
  useEffect(() => {
    if (officeKind !== 'docx' || docxToc.length === 0) {
      setDocxActiveId(null);
      return;
    }
    const sc = diffRef.current;
    if (!sc) return;
    const heads = Array.from(sc.querySelectorAll<HTMLElement>('[id^="docx-h-"]'));
    if (heads.length === 0) return;
    const compute = (): void => {
      if (sc.clientHeight === 0) return; // 视图隐藏时不判（rect 全是 0 会误判）
      const limit = sc.getBoundingClientRect().top + 12; // 留一点余量：标题贴顶即算已到
      let act = heads[0]!;
      for (const h of heads) {
        if (h.getBoundingClientRect().top > limit) break;
        act = h;
      }
      if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 8) act = heads[heads.length - 1]!;
      setDocxActiveId(act.id);
    };
    let raf = 0;
    const onScroll = (): void => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        compute();
      });
    };
    compute();
    sc.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      sc.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, [officeKind, docxToc]);

  /** 页码浮层位置：跟随预览区域（.diff）底部中央（窗口缩放/目录栏开合导致区域变宽时重算） */
  const showPageIndicator = Boolean(officeKind && officePage);
  useEffect(() => {
    if (!showPageIndicator) return;
    const el = diffRef.current;
    if (!el) return;
    const update = (): void => {
      const r = el.getBoundingClientRect();
      setIndicatorPos({
        left: Math.round(r.left + r.width / 2),
        bottom: Math.round(window.innerHeight - r.bottom + 10),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener('resize', update);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [showPageIndicator]);

  /** 办公文档：键盘「/」搜索不适用（正文不是文本行） */
  const officeKindRef = useRef<OfficeFileKind | null>(null);
  officeKindRef.current = officeKind;
  const imageNavRef = useRef(props.imageNav);
  imageNavRef.current = props.imageNav;
  const targetImgRef = useRef(Boolean(target.img));
  targetImgRef.current = Boolean(target.img);
  useEffect(() => {
    if (!props.active) return; // 视图隐藏时键盘不响应（防止穿透到其他视图）
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return; // 输入框内不拦截（搜索框自身 onKeyDown 处理 Enter/Esc）
      // 图片放大有独立的 Esc 监听（只关灯箱）；这里先让位，否则一次 Esc 会把灯箱和预览一起关
      if (imgViewerRef.current) return;
      // 「返回」的未保存确认弹窗开着：Esc 交给弹窗自己处理，别再触发编辑态的提示
      if (backAskRef.current) return;
      if (mdPopRef.current) {
        if (e.key === 'Escape') setMdThemePop(null); // 气泡开着：Esc 只关气泡，不连预览一起关
        return;
      }
      if (tocPopRef.current) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setTocPop(null); // 目录气泡开着：Esc 只关气泡
        }
        return;
      }
      if (searchActiveRef.current) {
        if (e.key === 'Escape') setSearchActive(false);
        return;
      }
      // 全屏（浏览或编辑）：Esc 先退全屏（编辑态退全屏不影响草稿）
      if (fullRef.current && e.key === 'Escape') {
        e.preventDefault();
        toggleFull();
        return;
      }
      // 编辑态：Esc 不退出（避免静默丢草稿）；有改动时提示先保存或点「取消」
      if (editingRef.current) {
        if (e.key === 'Escape' && editDirtyRef.current) {
          e.preventDefault();
          // 有未保存的修改，先保存或点「取消」
          props.onError(t('fs.pv.unsavedEdit'));
        }
        return;
      }
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        props.onClose(); // Esc / Backspace 返回列表
        return;
      }
      // 图片预览：←/→ 切上一张/下一张（有同目录图片列表时）；Ctrl/⌘+← 始终返回列表
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (targetImgRef.current) {
          const mod = e.ctrlKey || e.metaKey;
          if (e.key === 'ArrowLeft' && mod) {
            e.preventDefault();
            props.onClose();
            return;
          }
          const nav = imageNavRef.current;
          if (nav) {
            e.preventDefault();
            const item = nav.items[nav.index + (e.key === 'ArrowRight' ? 1 : -1)];
            if (item) nav.onSelect(item);
            return; // 图片模式：到头也不返回列表
          }
          // 不可切换（图片不在当前目录列表）：← 保持旧行为返回列表
          if (e.key === 'ArrowLeft') {
            e.preventDefault();
            props.onClose();
          }
          return;
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          props.onClose(); // ← 返回列表
        }
        return;
      }
      if (e.key === '/') {
        if (officeKindRef.current) return;
        e.preventDefault();
        setSearchActive(true);
        setSearchQ('');
        setMatchIdx(0);
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props.active]); // eslint-disable-line react-hooks/exhaustive-deps -- 回调 setter 均稳定，无需重复绑定

  // ---------- 原文预览搜索 ----------
  const previewLines = useMemo(() => (displayText ?? '').split('\n'), [displayText]);

  // 内容搜索跳入：文本就绪后把定位行滚到视野中间。**不用 smooth**——行离得远时平滑滚动要滚很久，
  // 用户还会以为界面在卡；直接跳到位（block:'center'）更快也更明确
  useEffect(() => {
    if (jumpLine == null || text == null) return;
    previewRefs.current.get(jumpLine - 1)?.scrollIntoView({ block: 'center' });
  }, [jumpLine, text]);
  /** 大纲/定位跳行：复用上面那套（滚到中间 + .pv-jump 行高亮）。
   *  同一行连点两次时 jumpLine 不变、effect 不会再跑，这里手动补一次滚动 */
  const jumpToSourceLine = (line: number) => {
    if (line === jumpLine) previewRefs.current.get(line - 1)?.scrollIntoView({ block: 'center' });
    else setJumpLine(line);
  };
  /** 搜索源：编辑态搜**草稿**（InlineEditor 实时上报的 editTocText），浏览态搜当前显示文本。
   *  编辑态此前也能点搜索，但匹配的是保存前的内容、滚动目标又是预览行（编辑态没有那些 DOM），
   *  表现为"点了没反应"——现在两态共用这份匹配结果。 */
  const searchSource = editing ? editTocText : (displayText ?? '');
  const matches = useMemo(() => {
    if (!searchActive || !searchQ.trim()) return [] as { line: number; col: number }[];
    const q = searchQ.toLowerCase();
    const out: { line: number; col: number }[] = [];
    searchSource.split('\n').forEach((l, i) => {
      const col = l.toLowerCase().indexOf(q);
      if (col >= 0) out.push({ line: i, col });
    });
    return out;
  }, [searchSource, searchActive, searchQ]);

  const goNextMatch = useCallback(() => {
    if (matches.length === 0) return;
    const next = (matchIdx + 1) % matches.length;
    setMatchIdx(next);
    const m = matches[next]!;
    if (editingRef.current) {
      // 编辑态：选中草稿里的匹配词 + 滚动居中 + 行脉冲（见 InlineEditor.selectMatch）
      editorRef.current?.selectMatch(m.line + 1, m.col, searchQ.length);
      return;
    }
    const el = previewRefs.current.get(m.line);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [matches, matchIdx, searchQ]);
  /** 编辑态搜索高亮：命中行集合 + 当前行；词级高亮由 InlineEditor 的高亮层常亮显示
   *  （textarea 字形透明，不依赖焦点，跳到哪一行都一直看得到匹配词） */
  const editSearch = useMemo(() => {
    if (!searchActive || !searchQ.trim()) return undefined;
    return {
      query: searchQ,
      hitLines: new Set(matches.map((m) => m.line)),
      activeLine: matches[matchIdx]?.line ?? -1,
    };
  }, [searchActive, searchQ, matches, matchIdx]);

  /** 追溯（Blame）：逐行标注提交/作者 */
  const toggleBlame = useCallback(async () => {
    if (blameMode) {
      setBlameMode(false);
      return;
    }
    try {
      const r = await get.blame(target.rel);
      setBlameData(r.lines);
      setBlameMode(true);
    } catch (err) {
      props.onError((err as Error).message);
    }
    // 规则沿 target 追溯到 props 才报 missing 'props'；依赖里 target.rel / props.onError 已是精确字段。
    // 补 props 本身会让每次父渲染都重建本回调，故按字段声明。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blameMode, target.rel, props.onError]);

  return (
    <div className={full ? 'pv-full' : undefined} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* 办公文档悬浮页码（底部居中、半透明；滚动时跟随当前页更新） */}
      {showPageIndicator && indicatorPos && officePage ? (
        <div
          className="office-page-indicator"
          style={{ left: indicatorPos.left, bottom: indicatorPos.bottom }}
        >
          {t('fs.office.pageIndicator', { cur: officePage.cur, total: officePage.total })}
        </div>
      ) : null}
      <div className="row" style={{ marginBottom: full ? 0 : 8, flexWrap: 'wrap' }}>
        <span className="dim">{target.name}</span>
        {note && <span className="small" style={{ color: 'var(--accent)' }}>ℹ {note}</span>}
        {fileEnc && (
          // 该文件不是 UTF-8 编码，预览按此编码解码显示；保存时会按原编码写回
          <Tooltip content={t('fs.pv.encTip')}>
            <span className="small dim">
              {/* 🈚 按 {enc} 解码 */}
              {t('fs.pv.decodedAs', { enc: fileEnc.toUpperCase() })}
            </span>
          </Tooltip>
        )}
        {!officeKind && (searchActive ? (
          <span className="row" style={{ gap: 6 }}>
            <input
              autoFocus
              type="text"
              // 搜索代码…
              placeholder={t('fs.pv.searchPlaceholder')}
              value={searchQ}
              onChange={(e) => {
                setSearchQ(e.target.value);
                setMatchIdx(0);
              }}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') goNextMatch();
                if (e.key === 'Escape') setSearchActive(false);
              }}
              style={{ width: 200 }}
            />
            <span className="dim small">
              {/* 无匹配 */}
              {searchQ.trim() && matches.length > 0 ? `${matchIdx + 1}/${matches.length}` : searchQ.trim() ? t('fs.pv.noMatch') : ''}
            </span>
            {/* 下一个 ↓ */}
            <button className="mini" onClick={goNextMatch}>{t('fs.pv.next')}</button>
          </span>
        ) : (
          // 🔍 搜索 (/)
          <button className="mini" onClick={() => setSearchActive(true)}>{t('fs.pv.searchBtn')}</button>
        ))}
        {/* 编辑态「稍后看」：紧挨搜索按钮（与浏览态的位置习惯一致） */}
        {editing && (
          <Tooltip content={t('fs.pv.laterTip')}>
            <button className="mini" onClick={(e) => later({ x: e.clientX, y: e.clientY })}>{t('fs.pv.later')}</button>
          </Tooltip>
        )}
        {!editing && (
          <>
        {/* 代码大纲（非 md）：函数 / 类 / 方法，点一条滚到对应行 */}
        {!isMd && !target.img && !officeKind && outlineItems.length > 0 && (
          <Tooltip content={t('fs.pv.outlineTitle')}>
            <button
              className={`mini${outlinePop ? ' primary' : ''}`}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setOutlinePop((v) => (v ? null : { y: r.bottom + 4, x: r.left }));
              }}
            >
              {/* ☰ 大纲 ({n}) */}
              ☰ {t('fs.pv.outlineCount', { n: outlineItems.length })}
            </button>
          </Tooltip>
        )}
        {/* 追溯：只给有版本历史的文件。DIR 项目（无版本控制）以及未版本化（?）/ 忽略（I）
            的文件都没有提交记录，不显示这个入口（而不是显示一个禁用按钮——整目录都是灰按钮） */}
        {props.repoType !== 'dir' && target.code !== '?' && target.code !== 'I' && !officeKind && (
          <button
            className={`mini ${blameMode ? 'primary' : ''}`}
            onClick={() => void toggleBlame()}
            // 逐行标注提交/作者
            title={t('fs.pv.blameTitle')}
          >
            {/* 📜 追溯 */}
            {t('fs.pv.blame')}
          </button>
        )}
        {isMd && (
          // md 阅读主题：只改文档区配色，界面主题不受影响
          <Tooltip content={t('fs.pv.mdThemeTitle')}>
            <button
              className={`mini ${mdTheme !== 'follow' ? 'primary' : ''}`}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setMdThemePop({ x: r.left, y: r.bottom + 4 });
              }}
            >
              {/* 🎨 主题 / 🎨 主题 · {name} */}
              {mdTheme === 'follow' ? t('fs.pv.themeBtn') : t('fs.pv.themeBtnNamed', { name: mdThemeName(mdTheme) })}
            </button>
          </Tooltip>
        )}
        {/* 稍后看：把当前文件挂到右侧胶囊，回到列表 */}
        <Tooltip content={t('fs.pv.laterTip')}>
          <button className="mini" onClick={(e) => later({ x: e.clientX, y: e.clientY })}>{t('fs.pv.later')}</button>
        </Tooltip>
        {isMd && mdPreview && (
          // 正文布局（紧挨主题按钮，全屏也显示）：居中（默认，1280px 阅读列）/ 靠左（铺满）
          <Tooltip content={t('fs.pv.mdLayoutTitle')}>
            <button
              className="mini"
              onClick={() => {
                const next: MdLayout = viewLayout === 'center' ? 'left' : 'center';
                // 全屏与非全屏各记各的：全屏里改成居中，不影响退出全屏后的非全屏布局
                if (full) {
                  setMdFullLayout(next);
                  saveFullMdLayout(next);
                } else {
                  setMdLayout(next);
                  saveMdLayout(next);
                }
              }}
            >
              {viewLayout === 'center' ? t('fs.pv.mdLayoutLeft') : t('fs.pv.mdLayoutCenter')}
            </button>
          </Tooltip>
        )}
        {isMd && mdPreview && full && viewLayout === 'left' && !tocDockOpen && (
          // 全屏 + 靠左：右侧留白比例（满宽 / 1/5 / 1/4 / 1/3），给目录浮层腾地方；非全屏不提供。
          // 左侧目录栏展开时不需要（目录已在左边占位），按钮随之隐藏。
          <Tooltip content={t('fs.pv.mdGutterTitle')}>
            <button
              className="mini"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setGutterMenu({ x: r.left, y: r.bottom + 4 });
              }}
            >
              {/* ▥ 留白：点开菜单选比例（0 = 铺满） */}
              ▥ {t('fs.pv.mdGutterButton')}
            </button>
          </Tooltip>
        )}
        <span className="grow" />
        <Tooltip content={full ? t('fs.pv.exitFullTitle') : t('fs.pv.fullTitle')}>
          <button
            className={`mini ${full ? 'primary' : ''}`}
            onClick={toggleFull}
            // 退出全屏（Esc） / 铺满窗口阅读长文，Esc 退出
          >
            {/* 退出全屏 / 全屏浏览 */}
            ⛶ {full ? t('fs.pv.exitFull') : t('fs.pv.full')}
          </button>
        </Tooltip>
        {officeKind && !props.remote && (
          // 办公文档只读预览：用其他程序（WPS/Office 等）打开，菜单同「编辑」的外部程序选择
          <Tooltip content={t('fs.pv.openWithTitle')}>
            <button className="mini" onClick={(ev) => void openEditMenu(ev)}>
              <span className="row" style={{ gap: 4, alignItems: 'center' }}>
                <IconExternal size={14} />
                {t('fs.pv.openWith')}
              </span>
            </button>
          </Tooltip>
        )}
        {isMd && (
          // Markdown 渲染预览
          <Tooltip content={t('fs.pv.mdPreviewTitle')}>
            <button className="mini" onClick={toggleMdPreview}>
              {/* 编辑中 → 预览；预览中 → 查看原文；原文 → 预览（编辑 ↔ 预览实时切换） */}
              {editing ? t('fs.pv.previewToggle') : mdPreview ? t('fs.pv.viewRaw') : t('fs.pv.previewToggle')}
            </button>
          </Tooltip>
        )}
        {isMd && mdPreview && tocItems.length > 0 && (
          // 文档目录：全屏 = 开关左侧常驻栏（Word 导航窗格式）；非全屏 = 按钮下方浮层
          <Tooltip content={full ? (tocDockOpen ? t('fs.pv.tocDockHide') : t('fs.pv.tocDockShow')) : t('fs.pv.tocTitle')}>
            <button
              className={`mini ${(full ? tocDockOpen : Boolean(tocPop)) ? 'primary' : ''}${tocPop ? ' toc-anchor-on' : ''}`}
              onClick={(e) => {
                if (full) {
                  setMdTocDock(!tocDockOpen);
                  return;
                }
                const r = e.currentTarget.getBoundingClientRect();
                // 按钮底边 + 左边缘：浮层贴按钮正下方、左缘对齐向右展开（用户定稿：尽量靠右、不偏离按钮）
                setTocPop((v) => (v ? null : { y: r.bottom + 4, x: r.left }));
              }}
              // 右键：浮层展开后可固定 / 取消固定（未展开不提供）；全屏左栏不需要固定
              onContextMenu={(e) => {
                if (full) {
                  e.preventDefault();
                  return;
                }
                onTocButtonContext(e, Boolean(tocPop));
              }}
            >
              {/* ☰ 目录 ({n}) */}
              ☰ {t('fs.pv.tocCount', { n: tocItems.length })}
            </button>
          </Tooltip>
        )}
        {isMd && mdPreview && !editing && (
          // 预览态直接切编辑：紧挨目录按钮右侧（与编辑态「预览」按钮同一位置）
          <Tooltip content={t('fs.pv.editHere')}>
            <button className="mini" onClick={(ev) => void openEditMenu(ev)}>
              <span className="row" style={{ gap: 4, alignItems: 'center' }}>
                <IconRename size={14} />
                {t('fs.pv.edit')}
              </span>
            </button>
          </Tooltip>
        )}
        {officeKind === 'docx' && docxToc.length > 0 && (
          // Word 文档目录：开关左侧目录栏（同 md 全屏预览的目录栏）
          <Tooltip content={tocDockOpen ? t('fs.pv.tocDockHide') : t('fs.pv.tocDockShow')}>
            <button
              className={`mini${tocDockOpen ? ' primary' : ''}`}
              onClick={() => setMdTocDock(!tocDockOpen)}
            >
              ☰ {t('fs.pv.tocCount', { n: docxToc.length })}
            </button>
          </Tooltip>
        )}
        {/* 编辑：用系统默认程序打开（openWith 传空 exec = 默认程序）。
            **只给文本**：图片这类没有"文本编辑"的意义（二进制文档更进不到预览——双击时就被拦下了）。
            改完不回读内容：文件在别的程序手里、什么时候保存我们不知道；用户自己按「刷新」即可。
            **预览态不显示**（用户要求）：目录按钮占这个位置，且看渲染稿时想编辑本就该先切回原文。 */}
        {!target.img && !mdPreview && !officeKind && (
          // 选择用哪个程序打开来编辑这个文件；改完回到这里按「刷新」即可看到变更
          <Tooltip content={t('fs.pv.editTitle')}>
            <button
              className="mini"
              onClick={(ev) => void openEditMenu(ev)}
            >
              {/* ✎ 编辑：图标放左侧 */}
              <span className="row" style={{ gap: 4, alignItems: 'center' }}>
                <IconRename size={14} />
                {t('fs.pv.edit')}
              </span>
            </button>
          </Tooltip>
        )}
          </>
        )}
        {editing ? (
          <>
            <span className="dim small">
              {/* 编辑中 · 按 {enc} 保存 / 编辑中 */}
              {fileEnc ? t('fs.pv.editingEnc', { enc: fileEnc }) : t('fs.pv.editing')}
              {/* 保持 CRLF 行尾 */}
              {eolRef.current === '\r\n' ? ` · ${t('fs.pv.keepCrlf')}` : ''}
            </span>
            <span className="grow" />
            {/* 编辑态大纲（非 md）：条目来自草稿源码，点一条让编辑器跳到那一行 */}
            {!isMd && editOutlineItems.length > 0 && (
              <Tooltip content={t('fs.pv.outlineTitle')}>
                <button
                  className={`mini${editOutlinePop ? ' primary' : ''}`}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setEditOutlinePop((v) => (v ? null : { y: r.bottom + 4, x: r.left }));
                  }}
                >
                  {/* ☰ 大纲 ({n}) */}
                  ☰ {t('fs.pv.outlineCount', { n: editOutlineItems.length })}
                </button>
              </Tooltip>
            )}
            {/* 编辑态目录（md）：条目来自草稿源码，点一条让编辑器跳到那一行 */}
            {isMd && editTocItems.length > 0 && (
              <Tooltip content={t('fs.pv.tocTitle')}>
                <button
                  className={`mini${editTocPop ? ' primary' : ''}`}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setEditTocPop((v) => (v ? null : { y: r.bottom + 4, x: r.left }));
                  }}
                >
                  {/* ☰ 目录 ({n}) */}
                  ☰ {t('fs.pv.tocCount', { n: editTocItems.length })}
                </button>
              </Tooltip>
            )}
            {/* 编辑态「预览」：紧挨目录按钮右侧，与预览态的「编辑」按钮同一位置（实时切换、保留草稿） */}
            {isMd && (
              <Tooltip content={t('fs.pv.mdPreviewTitle')}>
                <button className="mini" onClick={toggleMdPreview}>{t('fs.pv.previewToggle')}</button>
              </Tooltip>
            )}
            {/* 编辑态全屏：与全屏浏览同一套（pv-full），铺满窗口写/看长文；Esc 退出 */}
            <Tooltip content={full ? t('fs.pv.exitFullTitle') : t('fs.pv.fullEditTitle')}>
              <button className={`mini ${full ? 'primary' : ''}`} onClick={toggleFull}>
                {/* ⛶ 退出全屏 / ⛶ 全屏编辑 */}
                ⛶ {full ? t('fs.pv.exitFull') : t('fs.pv.fullEdit')}
              </button>
            </Tooltip>
            {/* 💾 保存（有修改才点亮；保存成功后留在编辑态，按钮自动变灰） */}
            <button
              className={`mini${editDirty ? ' primary' : ''}`}
              disabled={!editDirty}
              onClick={() => editorRef.current?.save()}
            >
              {t('fs.pv.saveBtn')}
            </button>
            {/* 返回：有未保存修改时先问是否保存 */}
            <button className="mini" onClick={onEditBack}>{t('fs.pv.editBack')}</button>
          </>
        ) : (
          <>
            {/* Esc 退出全屏 ·  / ← 键返回列表 · / 搜索（图片可切换时提示改为 ← → 切换图片） */}
            <span className="dim small">
              {full ? t('fs.pv.hintFull') : ''}
              {target.img && props.imageNav ? t('fs.pv.hintImage') : t('fs.pv.hint')}
            </span>
            {/* ← 返回列表 */}
            <button className="mini" onClick={props.onClose}>{t('fs.pv.back')}</button>
          </>
        )}
        {editMenu && (
          /* mask：点菜单外面 = 不想编辑了，菜单关掉（用户实报：点其他地方菜单不消失） */
          <ContextMenu x={editMenu.x} y={editMenu.y} items={editMenu.items} onClose={() => setEditMenu(null)} mask />
        )}
        {/* 目录按钮右键菜单：固定后点正文/滚正文目录都不消失，并跟随当前章节 */}
        {tocPinMenu && (
          <ContextMenu
            x={tocPinMenu.x}
            y={tocPinMenu.y}
            mask
            zIndex={400}
            onClose={() => setTocPinMenu(null)}
            items={[
              {
                label: tocPinned ? t('fs.pv.tocUnpin') : t('fs.pv.tocPin'),
                action: () => setTocPinned(!tocPinned),
              },
            ]}
          />
        )}
        {/* 全屏靠左的右侧留白比例：满宽 / 1/5 / 1/4 / 1/3（当前项打勾） */}
        {gutterMenu && (
          <ContextMenu
            x={gutterMenu.x}
            y={gutterMenu.y}
            mask
            zIndex={400}
            onClose={() => setGutterMenu(null)}
            items={([
              { v: 0, label: t('fs.pv.mdGutterNone') },
              { v: 20, label: '1/5' },
              { v: 25, label: '1/4' },
              { v: 33, label: '1/3' },
            ] as { v: MdGutter; label: string }[]).map(({ v, label }) => ({
              // 当前项：左侧图标列打绿色 √（不拼进文字，保持各档对齐）
              icon: v === mdGutter ? <span style={{ color: 'var(--ok)' }}>✓</span> : undefined,
              label,
              action: () => {
                setMdGutter(v);
                saveMdGutter(v);
              },
            }))}
          />
        )}
        {/* 内容区右键：复制所选内容 / 复制全部内容 */}
        {copyMenu.menuElement}
        {/* 追溯行悬浮：版本/作者/日期 + 提交说明（说明按版本缓存、悬浮时才取） */}
        {blameMode && blameTip && (
          <div
            ref={blameTipEl}
            className="blame-tip"
            style={{
              left: Math.min(blameTip.x + 14, Math.max(8, window.innerWidth - 440)),
              top: Math.min(blameTip.y + 18, Math.max(8, window.innerHeight - 180)),
            }}
          >
            <div className="blame-tip-head">
              {blameTip.rev} · {blameTip.author}
              {blameTip.date ? ` · ${blameTip.date}` : ''}
            </div>
            <div className="blame-tip-msg">
              {blameTip.msg === undefined
                ? t('fs.pv.blameMsgLoading')
                : blameTip.msg || t('fs.pv.blameMsgEmpty')}
            </div>
          </div>
        )}
        {/* 编辑态「返回」：有未保存修改时确认 */}
        {backAsk && (
          <ConfirmModal
            title={t('fs.pv.unsavedTitle')}
            message={t('fs.pv.unsavedAsk')}
            confirmLabel={t('fs.pv.saveAndBack')}
            secondaryLabel={t('fs.pv.discardAndBack')}
            secondaryDanger
            onConfirm={() => void saveAndBack()}
            onSecondary={() => {
              setBackAsk(false);
              leaveEdit();
            }}
            onCancel={() => setBackAsk(false)}
          />
        )}
      </div>
      {/* 追溯的修改人筛选条：默认"全部"（不过滤）；点某个人只看他改的行，可多选叠加。
          只有一个修改人也显示（用户要在第一眼看到"这些行是谁改的"），只是点了也不过滤 */}
      {blameMode && blameData.length > 0 && !editing && (
        <div className="blame-filter">
          {/* 修改人 */}
          <span className="dim small">{t('fs.pv.blameAuthors')}</span>
          <button
            className={`mini${authorFilter.size === 0 ? ' primary' : ''}`}
            onClick={() => setAuthorFilter(new Set())}
            // 显示所有人的修改（不过滤）
            title={t('fs.pv.blameAllTip')}
          >
            {/* 全部 {n} */}
            {t('fs.pv.blameAll')} {blameData.length}
          </button>
          {blameAuthors.map(({ author, count }) => (
            <button
              key={author || '\u0000'}
              className={`mini${authorFilter.has(author) ? ' primary' : ''}`}
              onClick={() => toggleAuthor(author)}
              // 只显示 {name} 修改的 {n} 行（可多选）
              title={t('fs.pv.blameAuthorTip', { name: author || t('fs.pv.blameUnknownAuthor'), n: count })}
            >
              {author || t('fs.pv.blameUnknownAuthor')} {count}
            </button>
          ))}
          {authorFilter.size > 0 && (
            // 已筛选：显示 {shown} / {total} 行
            <span className="dim small">{t('fs.pv.blameFiltered', { shown: blameShownCount, total: blameData.length })}</span>
          )}
        </div>
      )}
      {/* md 阅读主题：变量 inline 打在这个滚动容器上，只作用其子树（工具栏/界面不受影响）。
          工具栏以下是左右分栏：全屏阅读时左侧可放常驻目录栏，正文占余下宽度 */}
      <div className="pv-body">
      {/* 全屏阅读的左侧目录栏（Word 导航窗格式）：默认开、可关；非全屏用右上角浮层。
          只在阅读态出现：编辑态正文是 textarea（没有渲染后的 DOM），目录走它自己的源码浮层 */}
      {!editing && full && mdPreview && tocDockOpen && tocItems.length > 0 && (
        <MdTocDock
          items={tocItems}
          activeId={tocActiveId}
          // 目录栏跟随 md 阅读主题（变量与正文那层同源）：背景保持栏的 panel 材质、文字用主题的 text
          style={mdVars ? { ...mdVars, background: 'var(--panel)' } : undefined}
          // 点目录跳转时作废「编辑→预览」的延迟定位，避免它稍后把位置拉回编辑前章节
          onJump={(id) => {
            mdExitScrollIdxRef.current = null;
            jumpToc(id);
          }}
          onClose={() => setMdTocDock(false)}
        />
      )}
      {/* Word 文档标题目录：同 md 全屏预览的左侧常驻目录栏（默认开、可关、点标题跳转、滚动跟随高亮） */}
      {!editing && officeKind === 'docx' && tocDockOpen && docxToc.length > 0 && (
        <MdTocDock
          items={docxToc}
          activeId={docxActiveId}
          onJump={scrollToDocxHeading}
          onClose={() => setMdTocDock(false)}
        />
      )}
      {editing ? (
        <InlineEditor
          // 强制按文件重挂载：即使 editing 因某个中间态多留一帧，草稿也必须来自新文件的 initialText
          key={`${target.rel}${target.worktree ? '#worktree' : ''}`}
          ref={editorRef}
          rel={target.rel}
          initialText={draftText ?? text ?? ''}
          // 脏检测基准仍是磁盘原文：有草稿时一进入编辑就显示「有修改」
          baselineText={text ?? undefined}
          eol={eolRef.current}
          fileName={target.name}
          jumpLine={jumpLine}
          onDirtyChange={setEditDirty}
          onDraftChange={(draft) => {
            setEditTocText(draft);
            setDraftText(draft); // 预览实时显示草稿（编辑 ↔ 预览切换不丢修改）
            // 所有编辑自动保存草稿（按项目 + 文件隔离）：切项目/刷新后仍能恢复
            if (props.repoRoot) saveFileDraft(props.repoRoot, target.rel, draft);
          }}
          onCursorLine={setCursorLine}
          search={editSearch}
          onSaved={(m, saved) => {
            // 保存后**保持编辑态**（编辑器内部已把基线前移，保存按钮变灰）；
            // 同步正文：之后切「查看原文/预览」或退出编辑时显示的是刚保存的内容。
            // 用回调带回的 saved（就是本次写盘内容），不要读 editTocText —— 闭包里的 state 可能还是旧值
            setText(saved);
            setDraftText(null); // 已写盘：不再显示草稿
            if (props.repoRoot) clearFileDraft(props.repoRoot, target.rel); // 已写盘：草稿清掉
            props.onSaved?.(m);
          }}
          onError={(m) => props.onError(m)}
        />
      ) : (
      // data-content-zoom：鼠标在这里时 Ctrl+滚轮只缩放文件内容（app.tsx 的全局监听按它区分）
      <div
        // 全屏 + 代码/追溯：标记 pv-code-full，靠左铺满（阅读列居中只留给 Markdown 正文）
        // md 预览「居中」布局：与全屏同一阅读列（1280px），靠左则不套这一层
        className={`diff${full && !mdPreview ? ' pv-code-full' : ''}${mdPreview && viewLayout === 'center' ? ' pv-md-center' : ''}`}
        ref={diffRef}
        onScroll={onDiffScroll}
        // 追溯视图：悬浮行显示提交说明（事件委托；其它模式里 handler 直接返回）
        onMouseMove={onBlameMove}
        onMouseLeave={hideBlameTip}
        data-content-zoom=""
        style={{
          flex: 1,
          overflow: 'auto',
          ...mdVars,
          // 全屏 + 靠左 + 留白：右侧按所选比例空出来给目录浮层（不压字）；
          // 左侧目录栏展开时目录已占左边，正文直接用满余下宽度
          ...(full && mdPreview && viewLayout === 'left' && mdGutter > 0 && !tocDockOpen
            ? { paddingRight: `max(14px, ${mdGutter}%)` }
            : null),
        }}
        // 图片/办公文档没有可复制的文本行，保留浏览器原生右键行为
        onContextMenu={target.img || officeKind ? undefined : copyMenu.openMenu}
        onMouseDownCapture={target.img || officeKind ? undefined : copyMenu.captureSelection}
      >
        {/* 办公文档预览（PDF / Word / Excel）：纯前端解析渲染，只读 */}
        {officeKind ? (
          <OfficeView
            key={target.rel}
            rel={target.rel}
            name={target.name}
            kind={officeKind}
            onDocxOutline={setDocxToc}
            onPage={setOfficePage}
          />
        ) : target.img ? (
          <ImageView
            rel={target.rel}
            name={target.name}
            active={props.active}
            nav={props.imageNav}
            onClose={props.onClose}
            onError={props.onError}
            onToast={props.onToast}
          />
        ) : text === null ? (
          // 文本读取中（旧实现读完才进入预览；抽组件后先挂载面板壳、内容异步加载，失败由 onOpenError 退回列表）
          <div className="loading">
            <div className="spinner" style={{ width: 24, height: 24 }} />
            {/* 正在加载… */}
            <div style={{ marginTop: 8 }}>{t('fs.loading')}</div>
          </div>
        ) : mdPreview && target.name.toLowerCase().endsWith('.md') ? (
          <div
            className="md-render"
            ref={mdBodyRef}
            onClick={onMdRenderClick}
            dangerouslySetInnerHTML={{
              __html: renderMarkdown(displayText ?? '', {
                baseDir: target.rel.includes('/') ? target.rel.slice(0, target.rel.lastIndexOf('/')) : '',
                copyBtn: true, // 代码块右上角带「复制」按钮（点击在 onMdRenderClick 代理处理）
              }),
            }}
          />
        ) : blameMode ? (
          // Blame 视图：行前缀显示 版本+作者（按修改人筛选后的可见行）
          blameVisible.map(({ b, i }, vi) => {
            const isHit = searchActive && matches.some((m) => m.line === i);
            const isCur = isHit && matches[matchIdx % Math.max(1, matches.length)]?.line === i;
            const isJump = jumpLine != null && i === jumpLine - 1;
            const prevDate = blameVisible[vi - 1]?.b.date;
            return (
              <div
                key={i}
                ref={(el) => {
                  if (el) previewRefs.current.set(i, el);
                }}
                className={`pv-line ${isHit ? 'pv-hit' : ''} ${isCur ? 'pv-cur' : ''} ${isJump ? 'pv-jump' : ''}`}
                data-blame-rev={b.rev}
                data-blame-author={b.author}
                data-blame-date={b.date || undefined}
              >
                {/* 日期列：同一批（同一天连着）只在第一行显示，其余留空保持对齐；
                    颜色按日期区分，同一天永远同色 */}
                <span className="blame-date" style={{ color: b.date ? blameDateColors.get(b.date) : undefined }}>
                  {b.date && prevDate !== b.date ? b.date : ''}
                </span>
                <span className="blame-meta" style={{ width: blameMetaWidth }}>{b.rev} {b.author}</span>
                {/* 行号紧挨代码（.blame-no 收窄了列宽，别在作者和代码间留一大条空白） */}
                <span className="sb-no blame-no">{b.line}</span>
                {/* pv-src：white-space: pre-wrap —— 不加这层类，溯源视图的缩进/连续空格会被 HTML 折叠 */}
                <span className="pv-src" dangerouslySetInnerHTML={{ __html: highlightLineCached(b.text, langOf(target.name)) }} />
              </div>
            );
          })
        ) : (
          previewLines.map((line, i) => {
            const isHit = searchActive && matches.some((m) => m.line === i);
            const isCur = isHit && matches[matchIdx % Math.max(1, matches.length)]?.line === i;
            const isJump = jumpLine != null && i === jumpLine - 1;
            return (
              <div
                key={i}
                ref={(el) => {
                  if (el) previewRefs.current.set(i, el);
                }}
                className={`pv-line ${isHit ? 'pv-hit' : ''} ${isCur ? 'pv-cur' : ''} ${isJump ? 'pv-jump' : ''}`}
              >
                <span className="sb-no">{i + 1}</span>
                <span className="pv-src" dangerouslySetInnerHTML={{ __html: highlightLineCached(line, langOf(target.name)) }} />
              </div>
            );
          })
        )}
      </div>
      )}
      </div>
      {/* 文档目录气泡：点条目跳到对应标题（不关气泡，方便连续跳）；点遮罩关闭。
          打开时按当前阅读位置定位并高亮那一节（用户实报：读到一半打开目录还停在开头）。
          全屏的目录是左侧常驻栏，这里只在非全屏出现（进全屏时浮层已收起） */}
      {tocPop && !full && (
        <MdTocPopover
          y={tocPop.y}
          x={tocPop.x}
          items={tocItems}
          activeId={tocActiveId}
          // 只有文件浏览的阅读目录可固定（编辑态 / diff 的目录保持原行为）
          pinnable
          // 点目录跳转时作废「编辑→预览」的延迟定位，避免它稍后把位置拉回编辑前章节
          onJump={(id) => {
            mdExitScrollIdxRef.current = null;
            jumpToc(id);
          }}
          onClose={() => setTocPop(null)}
        />
      )}
      {/* 代码大纲气泡（浏览态）：条目 id = 源码行号，点一条滚到那一行并高亮 */}
      {outlinePop && (
        <MdTocPopover
          y={outlinePop.y}
          x={outlinePop.x}
          items={outlineItems}
          onJump={(id) => {
            const line = Number(id);
            if (line > 0) jumpToSourceLine(line);
          }}
          onClose={() => setOutlinePop(null)}
        />
      )}
      {/* 代码大纲气泡（编辑态）：点一条让编辑器光标落到那一行 */}
      {editOutlinePop && (
        <MdTocPopover
          y={editOutlinePop.y}
          x={editOutlinePop.x}
          items={editOutlineItems}
          onJump={(id) => {
            const line = Number(id);
            if (line > 0) editorRef.current?.gotoLine(line);
          }}
          onClose={() => setEditOutlinePop(null)}
        />
      )}
      {/* 编辑态目录气泡：条目的 id 是源码行号，点一条让编辑器光标落到那一行 */}
      {editTocPop && (
        <MdTocPopover
          y={editTocPop.y}
          x={editTocPop.x}
          items={editTocItems}
          onJump={(id) => {
            const line = Number(id);
            if (line > 0) editorRef.current?.gotoLine(line);
          }}
          onClose={() => setEditTocPop(null)}
        />
      )}
      {/* md 阅读主题气泡：选完接着看（不关气泡，可连续试）；Esc / 点遮罩只关气泡，预览留着 */}
      {mdThemePop && (
        <MdThemePopover
          x={mdThemePop.x}
          y={mdThemePop.y}
          current={mdTheme}
          onPick={(k) => {
            setMdTheme(k);
            saveMdTheme(k);
          }}
          onClose={() => setMdThemePop(null)}
        />
      )}
      {/* 图片放大查看：全屏深色遮罩 + 原图自适应，点击遮罩 / ESC 关闭 */}
      {imgViewer && (
        <Tooltip content={t('fs.pv.clickClose')}>
          <div
            className="modal-mask"
            style={{
              background: 'rgba(0,0,0,.78)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              cursor: 'zoom-out',
              zIndex: 500,
            }}
            onClick={() => setImgViewer(null)}
            // 点击关闭（ESC）
          >
            <img
              src={imgViewer}
              style={{ maxWidth: '92vw', maxHeight: '92vh', objectFit: 'contain', borderRadius: 8, boxShadow: '0 12px 48px rgba(0,0,0,.55)' }}
              onClick={(e) => e.stopPropagation()}
            />
          </div>
        </Tooltip>
      )}
    </div>
  );
}
