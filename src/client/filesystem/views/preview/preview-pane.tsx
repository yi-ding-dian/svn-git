/** 文件预览面板：文本语法高亮 / 图片 / Markdown 渲染 / 追溯(Blame)，含预览内搜索（/ 激活）。
 *  从 fs.tsx FsView 抽出（保持原行为不变，本组件不依赖文件列表状态）：
 *  - 开关由父级控制：FsView 写入预览目标（每次打开都是新对象）→ 本组件挂载并自行加载内容
 *    （get.cat / get.blame），目标变化即重置 md/blame/搜索/图片放大等内部模式并重新读取。
 *  - 键盘：预览打开期间的按键由本组件处理（/ 开搜索、搜索中 Esc 关搜索、Esc/←/Backspace 返回列表、
 *    其余键吞掉不让列表响应），与列表联动的焦点/滚动/跨行跳转定位逻辑保留在 FsView。
 *  - 错误分两级回调：文本读取失败（致命，退回列表）与展示类错误（图片加载失败，仅红条提示）。 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { t } from '../../../../shared/i18n/index.js';
import { get, post } from '../../../shared/api.js';
import { rawTabPath } from '../../../shared/tab-context.js';
import { detectHtmlPreviewIssue, type HtmlPreviewIssue } from '../../../../shared/html-preview.js';
import { isImeComposing } from '../../../shared/utils.js';
import { ContextMenu, type CtxMenuItem } from '../../../ui/context-menu.js';
import { ConfirmModal } from '../../../ui/prompt.js';
import { Tooltip } from '../../../ui/tooltip.js';
import { IconExternal, IconRename } from '../../../ui/icons.js';
import { InlineEditor, type InlineEditorHandle } from '../../../ui/inline-editor.js';
import { useContentCopyMenu } from '../../../ui/content-copy.js';
import { MdThemePopover } from '../../../ui/md-theme-popover.js';
import { loadMdTheme, saveMdTheme, mdThemeVars, mdThemeName } from '../../../shared/md-theme.js';
import { loadMdLayout, saveMdLayout, loadFullMdLayout, saveFullMdLayout, loadMdGutter, saveMdGutter, type MdLayout, type MdGutter } from '../../../shared/md-layout.js';
import { MdTocPopover } from '../../../ui/md-toc.js';
import { MdTocDock, setMdTocDock, useMdTocDock } from '../../../ui/md-toc-dock.js';
import type { TocItem } from '../../../ui/md-toc.js';
import { officeKindOf, type OfficeFileKind } from '../../../shared/utils.js';
import { OfficeView } from './office/office-view.js';
import { ImageView, type ImageNav } from './image-view.js';
import { MediaView } from './media-view.js';
import { ArchiveView } from './archive-view.js';
import { MarkdownPreview } from './markdown-preview.js';
import { TextLines } from './text-lines.js';
import { BlameLines } from './blame-lines.js';
import { ImageLightbox } from './image-lightbox.js';
import { useBlame } from './use-blame.js';
import { usePreviewSearch } from './use-preview-search.js';
import { useOpenWithMenu } from './use-open-with-menu.js';
import { useMdToc } from '../../../ui/use-md-toc.js';
import { useSourceToc } from '../../../ui/use-source-toc.js';
import { useSourceOutline } from '../../../ui/use-source-outline.js';
import { useTocPinned, setTocPinned } from '../../../ui/use-toc-pinned.js';
import { flyToSessionPill } from '../../../animations/index.js';
import {
  loadFileDraft,
  saveFileDraft,
  clearFileDraft,
  setActiveSession,
  patchActiveSession,
  addSession,
  captureActiveSession,
  type MediaState,
} from '../../../shared/file-sessions.js';

/** 预览目标：{文件名, 相对路径, 状态码?, 是否图片?}；文本内容由面板自行加载 */
export interface PreviewTarget {
  name: string;
  rel: string;
  /** 条目状态码：'?'=未版本化 / 'I'=忽略 → 无提交历史（追溯按钮禁用 + 顶部说明文案） */
  code?: string;
  /** 图片文件：直接显示原图（不经文本读取/diff） */
  img?: boolean;
  /** 音视频文件：原生 audio/video 播放（不经文本读取/diff） */
  media?: 'audio' | 'video';
  /** 压缩包：只读浏览条目（不经文本读取/diff） */
  archive?: boolean;
  /** 内容搜索跳入的定位行（1-based）：文本就绪后滚动居中并高亮该行（独立于预览内搜索的高亮） */
  line?: number;
  /** 内容搜索跳入：读**工作区**版本（搜的是工作区内容，打开的必须同一份；否则行号对不上） */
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

/** 是否 HTML 文件（.html / .htm）：默认进渲染预览 */
const isHtmlName = (name: string): boolean => /\.html?$/i.test(name);

export function PreviewPane(props: Props) {
  const { target } = props;
  /** 办公文档预览类型（PDF / Word .docx / Excel .xlsx；null = 非办公文件）。
   *  按扩展名判定：双击进入专用预览，不走文本读取（二进制会失败）也不再拦截 */
  const officeKind: OfficeFileKind | null = officeKindOf(target.name);
  /** 原文内容（null = 加载中；img 目标不使用） */
  const [text, setText] = useState<string | null>(null);
  /** 当前 text 对应的 rel（避免切换文件时用上一个文件的内容做判断） */
  const [textRel, setTextRel] = useState<string | null>(null);
  /** 内容搜索跳入的定位行（1-based；渲染高亮 + 文本就绪后滚动居中） */
  const [jumpLine, setJumpLine] = useState<number | undefined>(target.line);
  // md 文件渲染预览模式（预览按钮切换；false=原文高亮，true=Markdown 渲染）
  // md 文件默认进入渲染预览（带行号跳入 / 胶囊恢复 raw 或 editing 时仍走原文/编辑）
  const [mdPreview, setMdPreview] = useState(
    () =>
      props.target.name.toLowerCase().endsWith('.md') &&
      props.target.line == null &&
      (!props.target.restore || props.target.restore.mode === 'md'),
  );
  // HTML 渲染预览模式：iframe 沙箱加载 /api/raw/<rel>（相对 css/js/图片正常解析）；
  // 默认进入预览（带行号跳入 / 胶囊恢复 raw 或 editing 时仍原文/编辑）
  const [htmlPreview, setHtmlPreview] = useState(
    () =>
      isHtmlName(props.target.name) &&
      props.target.line == null &&
      (!props.target.restore || props.target.restore.mode === 'html'),
  );
  /** 追溯（Blame）：状态、按修改人筛选、悬浮提交说明（hook 管理数据与交互） */
  const {
    blameMode,
    blameData,
    blameTip,
    blameTipEl,
    authorFilter,
    setAuthorFilter,
    blameDateColors,
    blameAuthors,
    blameVisible,
    blameShownCount,
    blameMetaWidth,
    toggleAuthor,
    onBlameMove,
    hideBlameTip,
    toggleBlame,
  } = useBlame({ rel: target.rel, onError: props.onError });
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
  /** 原文的行尾风格：**textarea 会把 CRLF 规范化成 LF**（浏览器行为），保存前得按这个还原，
   *  否则 CRLF 文件存一次就变成整文件 diff —— 用户会以为工具把他的文件改乱了 */
  const eolRef = useRef<'\n' | '\r\n'>('\n');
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
      // 追溯中不切：全屏要继续看追溯（渲染预览会盖掉追溯逐行视图）
      if (isMd && !editing && !blameMode) setMdPreview(true);
      // HTML 进全屏同样默认进渲染预览（与 md 一致）
      // 追溯中不切：全屏要继续看追溯（渲染预览会盖掉追溯逐行视图）
      if (isHtml && !editing && !blameMode) setHtmlPreview(true);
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
  /** 办公文档目录（Word 标题目录 / PDF 内置书签；由 OfficeView 解析并上报；用于左侧目录栏） */
  const [officeToc, setOfficeToc] = useState<TocItem[]>([]);
  /** 当前阅读到的目录项（Word：滚动跟随计算；PDF：PdfView 按当前页上报） */
  const [officeActiveId, setOfficeActiveId] = useState<string | null>(null);
  /** 办公文档当前页/总页数（预览区底部中央悬浮页码指示；null = 不显示） */
  const [officePage, setOfficePage] = useState<{ cur: number; total: number } | null>(null);
  const [indicatorPos, setIndicatorPos] = useState<{ left: number; bottom: number } | null>(null);
  /** PDF 页码跳转函数（PdfView 注册；仅 PDF 时底部悬浮页码可点击输入跳转，目录书签可带页内位置 yRatio） */
  const pdfJumpRef = useRef<((page: number, yRatio?: number) => void) | null>(null);
  const [pdfCanJump, setPdfCanJump] = useState(false);
  const [pageIndicatorEdit, setPageIndicatorEdit] = useState<string | null>(null);
  const registerPdfJump = useCallback((fn: ((page: number, yRatio?: number) => void) | null) => {
    pdfJumpRef.current = fn;
    setPdfCanJump(Boolean(fn));
  }, []);
  useEffect(() => {
    setPageIndicatorEdit(null);
  }, [target.rel]);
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

  /** 搜索源：编辑态搜**草稿**（InlineEditor 实时上报的 editTocText），浏览态搜当前显示文本。
   *  编辑态此前也能点搜索，但匹配的是保存前的内容、滚动目标又是预览行（编辑态没有那些 DOM），
   *  表现为"点了没反应"——现在两态共用这份匹配结果。 */
  const searchSource = editing ? editTocText : (displayText ?? '');
  const {
    searchQ,
    setSearchQ,
    searchActive,
    setSearchActive,
    matchIdx,
    setMatchIdx,
    matches,
    goNextMatch,
    editSearch,
  } = usePreviewSearch({ rel: target.rel, source: searchSource, editing, editorRef, previewRefs });

  /** 顶部说明文案（与旧 openFile 打开时生成的 note 一致；img 目标无说明） */
  // 未版本化文件（原文） / 无差异 — 文件原文
  const note = target.img || target.media || target.archive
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
  const isHtml = isHtmlName(target.name);
  /** 渲染型正文（Markdown 渲染预览 / Word / Excel）的 DOM 搜索命中数：由对应预览组件上报，
   *  与源码行匹配数可能不同（这些正文不是按源码行渲染的） */
  const [domSearchHits, setDomSearchHits] = useState(0);
  const mdRenderView = !editing && mdPreview && isMd;
  const htmlRenderView = !editing && htmlPreview && isHtml;
  /** 追溯逐行视图只在原文里显示：进入渲染预览（md/html）时自动退出追溯，
   *  避免追溯按钮还亮着、正文却被渲染预览盖住（看不到追溯信息） */

  useEffect(() => {
    if (blameMode && (mdRenderView || htmlRenderView)) void toggleBlame();
  }, [blameMode, mdRenderView, htmlRenderView, toggleBlame]);
  /** 点「追溯」：md/html 渲染预览下先自动切回原文，再进入追溯（追溯按源码行标注） */
  const onToggleBlame = () => {
    if (!blameMode && mdPreview) setMdPreview(false);
    if (!blameMode && htmlPreview) setHtmlPreview(false);
    void toggleBlame();
  };
  /** 无法在站内 iframe 预览的 HTML（依赖构建工具/开发服务器入口）：用于自动切原文并给出提示 */
  const htmlPreviewIssue: HtmlPreviewIssue | null = useMemo(
    () => (isHtml && text && textRel === target.rel ? detectHtmlPreviewIssue(text) : null),
    [isHtml, text, textRel, target.rel],
  );
  const htmlPreviewIssueKey = htmlPreviewIssue
    ? `${target.rel}|${htmlPreviewIssue.kind}|${htmlPreviewIssue.detail}`
    : null;
  // 每个文件只自动切一次原文：之后用户手动点「预览」时保留预览态（改为展示不可预览提示，不白屏）
  const htmlAutoRawKeyRef = useRef<string | null>(null);
  useEffect(() => {
    htmlAutoRawKeyRef.current = null;
  }, [target.rel]);
  useEffect(() => {
    if (!htmlPreviewIssueKey || !htmlPreview) return;
    if (htmlAutoRawKeyRef.current === htmlPreviewIssueKey) return;
    htmlAutoRawKeyRef.current = htmlPreviewIssueKey;
    setHtmlPreview(false);
  }, [htmlPreviewIssueKey, htmlPreview]);
  /** Word / Excel 办公预览可搜索（PDF 是 canvas，暂不支持预览内搜索） */
  const officeSearchable = officeKind === 'docx' || officeKind === 'xlsx';
  const domSearchView = mdRenderView || officeSearchable;
  useEffect(() => {
    setDomSearchHits(0);
  }, [target.rel]);
  /** 搜索「下一个」：DOM 搜索视图按命中数循环；其余走原有原文行/编辑器逻辑 */
  const nextSearchMatch = (): void => {
    if (domSearchView) {
      if (domSearchHits > 0) setMatchIdx((i) => (i + 1) % domSearchHits);
      return;
    }
    goNextMatch();
  };
  /** 代码大纲（非 md）：浏览态与编辑态各一份——编辑态按草稿防抖解析，点条目让编辑器跳行 */
  const outlineItems = useSourceOutline(displayText ?? '', target.name, !editing && !isMd);
  const editOutlineItems = useSourceOutline(editing ? editTocText : '', target.name, editing && !isMd);
  /** md 阅读主题的 inline 变量（只打给 md 的预览容器；「跟随界面」为 undefined 不覆盖） */
  const mdVars = isMd ? mdThemeVars(mdTheme) : undefined;

  /** 预览工具栏自适应：窄窗口放不下时把低频按钮收进「⋯ 更多」，主操作常驻一行（宽屏仍平铺，
   *  不出现「更多」按钮）。此前整排 flexWrap 换行，窗口小一点就会把「返回列表」单独挤到下一行 */
  const barRef = useRef<HTMLDivElement | null>(null);
  const [compactBar, setCompactBar] = useState(false);
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(null);
  /** 展开态工具栏的自然宽度：收起后靠它判断窗口变宽了没有（够宽就恢复平铺） */
  const barFullWRef = useRef(0);
  /** 工具栏内容签名：换文件/切模式后按钮集合变了 → 先把收起态复位，再按展开态重新量一次 */
  const barSig = [
    target.rel, editing, isMd, mdPreview, htmlRenderView, full, blameMode, officeKind ?? '',
    fileEnc, Boolean(target.img), Boolean(target.media), Boolean(target.archive),
    outlineItems.length, tocItems.length, editOutlineItems.length, editTocItems.length, officeToc.length,
  ].join('|');
  const barSigRef = useRef(barSig);
  useEffect(() => {
    const el = barRef.current;
    if (!el) return;
    const sigChanged = barSigRef.current !== barSig;
    barSigRef.current = barSig;
    if (compactBar && sigChanged) {
      setCompactBar(false); // 按钮集合变了：先恢复平铺，下一轮 effect 重新量
      return;
    }
    const measure = () => {
      // 所需宽度 = 各子项自然宽之和（文件名/提示被省略号截断时 scrollWidth 仍是全文宽）+ 间距；
      // 不能用 scrollWidth（文件名/提示可收缩，溢不出容器，永远判成"放得下"）
      const gap = parseFloat(getComputedStyle(el).columnGap || getComputedStyle(el).gap || '0') || 0;
      let need = 0;
      let count = 0;
      for (const k of Array.from(el.children) as HTMLElement[]) {
        const cs = getComputedStyle(k);
        if (cs.position === 'fixed' || cs.display === 'none') continue; // 菜单浮层不算占位
        count++;
        // 说明/键盘提示（可省略、可隐藏）不算必需宽度：优先截断它们，别为一段提示把按钮收进菜单
        if (k.classList.contains('pv-hint') || (k.classList.contains('dim') && k.classList.contains('small'))) continue;
        need += Math.max(k.scrollWidth, k.offsetWidth);
      }
      need += gap * Math.max(0, count - 1);
      if (!compactBar) {
        barFullWRef.current = need;
        if (need > el.clientWidth + 1) setCompactBar(true);
        return;
      }
      if (barFullWRef.current > 0 && el.clientWidth >= barFullWRef.current) setCompactBar(false);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compactBar, barSig]);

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
    // md 文件默认进入渲染预览；带行号跳入（内容搜索等）保持原文以定位行；
    // 从胶囊恢复时按会话模式：md=预览、raw/editing=原文/编辑（不抢快照模式）
    setMdPreview(
      target.name.toLowerCase().endsWith('.md') &&
        target.line == null &&
        (!target.restore || target.restore.mode === 'md'),
    );
    setHtmlPreview(
      isHtmlName(target.name) &&
        target.line == null &&
        (!target.restore || target.restore.mode === 'html'),
    );
    setFull(Boolean(target.full)); // 重新打开文件按目标设置全屏（对比视图「全屏」复用）
    setMdThemePop(null); // 关掉可能开着的 md 主题气泡（主题本身是持久偏好，不重置）
    // 换文件必须退出内联编辑：InlineEditor 的草稿只在挂载时取初值，不退出的话，
    // 编辑 A 时切到 B，点保存会把 A 的内容写进 B（数据损坏）。编辑菜单同理，闭包里是旧文件。
    setEditing(false);
    setEditDirty(false);
    setJumpLine(target.line); // 内容搜索跳入的定位行（普通打开为 undefined）
    // 本文件的未保存草稿（所有编辑自动保存；切项目/刷新后仍能恢复）
    const draft = props.repoRoot ? loadFileDraft(props.repoRoot, target.rel) : null;
    setDraftText(draft);
    setCursorLine(undefined);
    restoreDone.current = false;
    setImgViewer(null);
    setOfficeToc([]);
    setOfficeActiveId(null);
    setOfficePage(null);
    if (target.img || officeKind || target.media || target.archive) {
      setText(null);
      setTextRel(null);
      return;
    }
    let cancelled = false;
    setText(null); // 进入加载态
    setTextRel(null);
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
        setTextRel(target.rel);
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
      else if (r.mode === 'raw') setMdPreview(false);
      if (r.mode === 'html') setHtmlPreview(true);
      else if (r.mode === 'raw') setHtmlPreview(false);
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

  /** 办公文档从会话恢复阅读位置：PDF 按页码、Word/Excel 按滚动位置。
   *  这些类型的 text 恒为 null（不走上面的文本恢复），要等文档加载/渲染出对应 DOM 后再应用（最多等 15 秒） */
  useEffect(() => {
    const r = target.restore;
    if (!officeKind || !r || restoreDone.current) return;
    if (r.page == null && r.scrollTop == null && r.scrollLeft == null) return;
    let cancelled = false;
    let raf = 0;
    let lastDocxH = -1;
    const deadline = Date.now() + 15_000;
    const tick = (): void => {
      if (cancelled || restoreDone.current) return;
      const host = diffRef.current;
      const wait = (): void => {
        if (Date.now() < deadline) raf = requestAnimationFrame(tick);
      };
      if (!host) {
        wait();
        return;
      }
      if (officeKind === 'pdf') {
        // 用页码定位：未渲染的占位页按首页尺寸铺，页面尺寸不一致时按像素恢复会偏
        if (r.page != null) {
          const el = host.querySelector<HTMLElement>(`.pdf-page[data-page="${r.page}"]`);
          if (!el) {
            wait();
            return;
          }
          restoreDone.current = true;
          host.scrollTop += el.getBoundingClientRect().top - host.getBoundingClientRect().top - 8;
          return;
        }
        if (!host.querySelector('.pdf-page')) {
          wait();
          return;
        }
        restoreDone.current = true;
        host.scrollTop = r.scrollTop ?? 0;
        return;
      }
      if (officeKind === 'docx') {
        // docx-preview 全部渲染完 + 适应宽度 zoom 生效（onPage 上报）后，再等滚动高度连续两帧稳定
        if (!host.querySelector('section.docx') || !officePage) {
          wait();
          return;
        }
        if (lastDocxH !== host.scrollHeight) {
          lastDocxH = host.scrollHeight;
          raf = requestAnimationFrame(tick);
          return;
        }
        restoreDone.current = true;
        host.scrollTop = r.scrollTop ?? 0;
        return;
      }
      // Excel：滚动在表格自己的 .xlsx-scroll 里
      const sc = host.querySelector<HTMLElement>('.xlsx-scroll');
      if (!sc || !sc.querySelector('.xlsx-table')) {
        wait();
        return;
      }
      restoreDone.current = true;
      sc.scrollTop = r.scrollTop ?? 0;
      sc.scrollLeft = r.scrollLeft ?? 0;
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [officeKind, target, officePage]);

  /** Excel 预览的滚动在表格内部 .xlsx-scroll（不冒泡到外层 .diff）：捕获阶段监听，持续写入会话快照 */
  useEffect(() => {
    if (officeKind !== 'xlsx') return;
    const host = diffRef.current;
    if (!host) return;
    const onScroll = (e: Event): void => {
      const el = e.target;
      if (!(el instanceof HTMLElement) || !el.classList.contains('xlsx-scroll')) return;
      patchActiveSession({ scrollTop: el.scrollTop, scrollLeft: el.scrollLeft });
    };
    host.addEventListener('scroll', onScroll, true);
    return () => host.removeEventListener('scroll', onScroll, true);
  }, [officeKind, target]);

  /** 媒体播放现场（音视频预览实时上报）：高频更新只写 ref + patchActiveSession，不触发渲染 */
  const mediaStateRef = useRef<MediaState>({ time: 0, duration: 0, playing: false, volume: 1, muted: false, rate: 1 });
  const lastMediaRelRef = useRef('');
  const onMediaState = useCallback((s: MediaState) => {
    mediaStateRef.current = s;
    patchActiveSession({
      time: s.time,
      playing: s.playing,
      volume: s.volume,
      muted: s.muted,
      rate: s.rate,
      // 时长在 metadata 就绪前是 0：不把它写回去覆盖已记下的总时长
      ...(s.duration > 0 ? { duration: s.duration } : null),
    });
  }, []);

  /** 把当前预览状态报到会话模块：切换项目时 capture 成右侧悬浮胶囊（diff 等视图不经过这里） */
  useEffect(() => {
    if (!props.repoRoot || !props.repoType || target.img || target.archive) return;
    // 音视频：带上进度/播放状态/音量/静音/倍速（从胶囊恢复时先用 restore 里的值，
    // 等播放器 loadedmetadata 后再被实际状态覆盖，避免还没加载完就关闭把旧进度冲成 0）
    if (target.media) {
      if (lastMediaRelRef.current !== target.rel) {
        lastMediaRelRef.current = target.rel;
        const r = target.restore;
        mediaStateRef.current = {
          time: r?.time ?? 0,
          duration: 0,
          playing: r?.playing ?? false,
          volume: r?.volume ?? 1,
          muted: r?.muted ?? false,
          rate: r?.rate ?? 1,
        };
      }
      const m = mediaStateRef.current;
      setActiveSession({
        root: props.repoRoot,
        type: props.repoType,
        rel: target.rel,
        name: target.name,
        ...(target.code !== undefined ? { code: target.code } : null),
        mode: 'raw',
        time: m.time,
        ...(m.duration > 0 ? { duration: m.duration } : null),
        playing: m.playing,
        volume: m.volume,
        muted: m.muted,
        rate: m.rate,
        ts: Date.now(),
      });
      return;
    }
    const mode = editing ? 'editing' : mdPreview ? 'md' : htmlPreview && isHtml ? 'html' : 'raw';
    // 办公文档滚动容器不同：Excel 在表格内部 .xlsx-scroll，PDF/Word 在外层 .diff
    const xlsxScroller = officeKind === 'xlsx' ? diffRef.current?.querySelector<HTMLElement>('.xlsx-scroll') : null;
    setActiveSession({
      root: props.repoRoot,
      type: props.repoType,
      rel: target.rel,
      name: target.name,
      ...(target.code !== undefined ? { code: target.code } : null),
      mode,
      dirty: editing ? editDirty : Boolean(draftText && text !== null && draftText !== text),
      line: editing ? cursorLine : jumpLine,
      scrollTop: officeKind === 'xlsx' ? (xlsxScroller?.scrollTop ?? 0) : diffRef.current?.scrollTop,
      // PDF 记页码（懒渲染下按像素恢复不准）；Excel 额外记横向滚动
      ...(officeKind === 'pdf' && officePage ? { page: officePage.cur } : null),
      ...(officeKind === 'xlsx' ? { scrollLeft: xlsxScroller?.scrollLeft ?? 0 } : null),
      ts: Date.now(),
    });
  }, [
    target,
    editing,
    mdPreview,
    htmlPreview,
    isHtml,
    editDirty,
    cursorLine,
    jumpLine,
    draftText,
    text,
    props.repoRoot,
    props.repoType,
    officeKind,
    officePage,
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
  /** 内容区右键菜单：无选区只有「复制全部内容」，有选区再加「复制所选内容」（复制全文用原文，不含行号）。
   *  可内联编辑的文本文件在无选区时额外给「编辑」项（位于复制全部内容上方），点击直接进入编辑；
   *  办公文档/图片/音视频/压缩包/非 UTF-8/超限文件没有这一项。 */
  const canContextEdit =
    !editing &&
    !officeKind &&
    !target.img &&
    !target.media &&
    !target.archive &&
    !fileEnc &&
    !fileTruncated &&
    text !== null;
  const copyMenu = useContentCopyMenu(
    () => text ?? '',
    props.onToast,
    canContextEdit ? { icon: <IconRename size={14} />, label: t('fs.pv.edit'), action: startEdit } : undefined,
  );
  const { editMenu, setEditMenu, openEditMenu } = useOpenWithMenu({
    rel: target.rel,
    name: target.name,
    officeKind,
    fileEnc,
    fileTruncated,
    remote: props.remote,
    onError: props.onError,
    startEdit,
  });
  /** md 预览切换（浏览态：预览/原文；编辑态：编辑 → 预览，保留草稿实时切换） */
  /** HTML 预览切换（非编辑态）：预览 → 查看原文 / 原文 → 预览；进预览时收起搜索 */
  const toggleHtmlPreview = () => {
    setHtmlPreview((v) => {
      const next = !v;
      if (next) setSearchActive(false);
      return next;
    });
  };
  const openHtmlInBrowser = () => {
    void post
      .openInBrowser(target.rel)
      .then((x) => {
        if (!x.ok) props.onError(x.error || x.message || t('fs.pv.openFailedShort'));
      })
      .catch((e: Error) => props.onError(t('fs.menu.openFailed', { msg: e.message })));
  };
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
    setDraftText(null); // 预览改回显示磁盘正文（不清的话放弃的草稿还会留在预览里，用户实报）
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
  /** 办公文档目录滚动跟随（Word）：当前阅读到的标题（最后一个越过滚动容器顶部的；滚到底归最后一节），
   *  与 md 目录同一套判定逻辑（use-md-toc 的 computeActive）；PDF 的高亮由 PdfView 按当前页上报 */
  useEffect(() => {
    if (officeKind !== 'docx' || officeToc.length === 0) return;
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
      setOfficeActiveId(act.id);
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
  }, [officeKind, officeToc]);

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
  const htmlPreviewRef = useRef(false);
  htmlPreviewRef.current = htmlRenderView;
  const imageNavRef = useRef(props.imageNav);
  imageNavRef.current = props.imageNav;
  const targetImgRef = useRef(Boolean(target.img));
  targetImgRef.current = Boolean(target.img);
  const mediaPreviewRef = useRef(Boolean(target.media));
  mediaPreviewRef.current = Boolean(target.media);
  const archivePreviewRef = useRef(Boolean(target.archive));
  archivePreviewRef.current = Boolean(target.archive);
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
        if (officeKindRef.current || mediaPreviewRef.current || archivePreviewRef.current || htmlPreviewRef.current) return;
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

  /** md 正文布局切换（居中 / 靠左）：全屏与非全屏各记各的 */
  const toggleMdLayout = () => {
    const next: MdLayout = viewLayout === 'center' ? 'left' : 'center';
    if (full) {
      setMdFullLayout(next);
      saveFullMdLayout(next);
    } else {
      setMdLayout(next);
      saveMdLayout(next);
    }
  };
  /** 工具栏「更多」菜单（仅窄窗口收起时）：低频操作收进来，主操作仍常驻工具栏 */
  const moreItems: CtxMenuItem[] = [];
  if (!editing) {
    if (!isMd && !target.img && !target.media && !target.archive && !officeKind && !htmlRenderView && outlineItems.length > 0) {
      moreItems.push({
        label: `☰ ${t('fs.pv.outlineCount', { n: outlineItems.length })}`,
        title: t('fs.pv.outlineTitle'),
        action: (e) => setOutlinePop({ x: e?.clientX ?? 0, y: (e?.clientY ?? 0) + 4 }),
      });
    }
    if (isMd) {
      moreItems.push({
        label: mdTheme === 'follow' ? t('fs.pv.themeBtn') : t('fs.pv.themeBtnNamed', { name: mdThemeName(mdTheme) }),
        title: t('fs.pv.mdThemeTitle'),
        action: (e) => setMdThemePop({ x: e?.clientX ?? 0, y: (e?.clientY ?? 0) + 4 }),
      });
    }
    moreItems.push({
      label: t('fs.pv.later'),
      title: t('fs.pv.laterTip'),
      action: (e) => later({ x: e?.clientX ?? 0, y: e?.clientY ?? 0 }),
    });
    if (isMd && mdPreview) {
      moreItems.push({
        label: viewLayout === 'center' ? t('fs.pv.mdLayoutLeft') : t('fs.pv.mdLayoutCenter'),
        title: t('fs.pv.mdLayoutTitle'),
        action: () => toggleMdLayout(),
      });
    }
    if (isMd && mdPreview && full && viewLayout === 'left' && !tocDockOpen) {
      moreItems.push({
        label: `▥ ${t('fs.pv.mdGutterButton')}`,
        title: t('fs.pv.mdGutterTitle'),
        action: (e) => setGutterMenu({ x: e?.clientX ?? 0, y: (e?.clientY ?? 0) + 4 }),
      });
    }
    if (officeKind && !props.remote) {
      moreItems.push({
        label: t('fs.pv.openWith'),
        title: t('fs.pv.openWithTitle'),
        action: (e) => {
          if (e) void openEditMenu(e);
        },
      });
    }
    if (isHtml && !props.remote) {
      moreItems.push({
        label: `🌐 ${t('fs.pv.openInBrowser')}`,
        title: t('fs.pv.openInBrowserTitle'),
        action: () => openHtmlInBrowser(),
      });
    }
    if ((officeKind === 'docx' || officeKind === 'pdf') && officeToc.length > 0) {
      moreItems.push({
        label: `☰ ${t('fs.pv.tocCount', { n: officeToc.length })}`,
        title: tocDockOpen ? t('fs.pv.tocDockHide') : t('fs.pv.tocDockShow'),
        action: () => setMdTocDock(!tocDockOpen),
      });
    }
  } else {
    // 编辑态：主操作「预览 / 全屏编辑 / 保存 / 返回」常驻，其余收进「更多」
    moreItems.push({
      label: t('fs.pv.later'),
      title: t('fs.pv.laterTip'),
      action: (e) => later({ x: e?.clientX ?? 0, y: e?.clientY ?? 0 }),
    });
    if (!isMd && editOutlineItems.length > 0) {
      moreItems.push({
        label: `☰ ${t('fs.pv.outlineCount', { n: editOutlineItems.length })}`,
        title: t('fs.pv.outlineTitle'),
        action: (e) => setEditOutlinePop({ x: e?.clientX ?? 0, y: (e?.clientY ?? 0) + 4 }),
      });
    }
    if (isMd && editTocItems.length > 0) {
      moreItems.push({
        label: `☰ ${t('fs.pv.tocCount', { n: editTocItems.length })}`,
        title: t('fs.pv.tocTitle'),
        action: (e) => setEditTocPop({ x: e?.clientX ?? 0, y: (e?.clientY ?? 0) + 4 }),
      });
    }
  }
  /** 窄窗口工具栏的「⋯ 更多」按钮（宽屏不渲染；没有可收起的项也不渲染） */
  const moreButton =
    compactBar && moreItems.length > 0 ? (
      <button
        className={`mini${moreMenu ? ' primary' : ''}`}
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMoreMenu((v) => (v ? null : { x: r.left, y: r.bottom + 4 }));
        }}
      >
        {t('fs.pv.more')}
      </button>
    ) : null;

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

  return (
    <div className={full ? 'pv-full' : undefined} style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {/* 办公文档悬浮页码（底部居中、半透明；滚动时跟随当前页更新；PDF 可点击输入页码跳转） */}
      {showPageIndicator && indicatorPos && officePage ? (
        <div
          className={`office-page-indicator${pdfCanJump ? ' clickable' : ''}`}
          style={{ left: indicatorPos.left, bottom: indicatorPos.bottom }}
        >
          {pdfCanJump ? (
            pageIndicatorEdit !== null ? (
              <input
                className="pdf-page-input office-page-indicator-input"
                autoFocus
                inputMode="numeric"
                aria-label={t('fs.office.pageJumpTip')}
                value={pageIndicatorEdit}
                onChange={(e) => setPageIndicatorEdit(e.target.value.replace(/[^\d]/g, ''))}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    const n = Number(pageIndicatorEdit);
                    setPageIndicatorEdit(null);
                    if (Number.isFinite(n) && n >= 1) pdfJumpRef.current?.(n);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setPageIndicatorEdit(null);
                  }
                }}
                onBlur={() => setPageIndicatorEdit(null)}
              />
            ) : (
              <button
                type="button"
                className="office-page-indicator-btn"
                title={t('fs.office.pageJumpTip')}
                onClick={() => setPageIndicatorEdit(String(officePage.cur))}
              >
                {t('fs.office.pageIndicator', { cur: officePage.cur, total: officePage.total })}
              </button>
            )
          ) : (
            t('fs.office.pageIndicator', { cur: officePage.cur, total: officePage.total })
          )}
        </div>
      ) : null}
      <div
        className="row pv-toolbar"
        ref={barRef}
        data-compact={compactBar ? '1' : undefined}
        style={{ marginBottom: full ? 0 : 8, flexWrap: 'nowrap' }}
      >
        <span className="dim pv-fname" title={target.name}>{target.name}</span>
        {note && !compactBar && <span className="small pv-hint" style={{ color: 'var(--accent)' }}>ℹ {note}</span>}
        {fileEnc && !compactBar && (
          // 该文件不是 UTF-8 编码，预览按此编码解码显示；保存时会按原编码写回
          <Tooltip content={t('fs.pv.encTip')}>
            <span className="small dim">
              {/* 🈚 按 {enc} 解码 */}
              {t('fs.pv.decodedAs', { enc: fileEnc.toUpperCase() })}
            </span>
          </Tooltip>
        )}
        {(!officeKind || officeSearchable) && !target.media && !target.archive && !htmlRenderView && (searchActive ? (
          <span className="row" style={{ gap: 6 }}>
            <input
              autoFocus
              type="text"
              // 搜索…
              placeholder={t('fs.pv.searchPlaceholder')}
              value={searchQ}
              onChange={(e) => {
                setSearchQ(e.target.value);
                setMatchIdx(0);
              }}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') nextSearchMatch();
                if (e.key === 'Escape') setSearchActive(false);
              }}
              style={{ width: 200 }}
            />
            <span className="dim small">
              {/* 无匹配 */}
              {!searchQ.trim()
                ? ''
                : domSearchView
                  ? domSearchHits > 0
                    ? `${(matchIdx % domSearchHits) + 1}/${domSearchHits}`
                    : t('fs.pv.noMatch')
                  : matches.length > 0
                    ? `${(matchIdx % matches.length) + 1}/${matches.length}`
                    : t('fs.pv.noMatch')}
            </span>
            {/* 下一个 ↓ */}
            <button className="mini" onClick={nextSearchMatch}>{t('fs.pv.next')}</button>
          </span>
        ) : (
          // 🔍 搜索 (/)
          <button className="mini" onClick={() => setSearchActive(true)}>{t('fs.pv.searchBtn')}</button>
        ))}
        {/* 编辑态「稍后看」：紧挨搜索按钮（与浏览态的位置习惯一致） */}
        {editing && !compactBar && (
          <Tooltip content={t('fs.pv.laterTip')}>
            <button className="mini pv-sec" onClick={(e) => later({ x: e.clientX, y: e.clientY })}>{t('fs.pv.later')}</button>

          </Tooltip>
        )}
        {!editing && (
          <>
        {/* 代码大纲（非 md）：函数 / 类 / 方法，点一条滚到对应行 */}
        {!compactBar && !isMd && !target.img && !target.media && !target.archive && !officeKind && !htmlRenderView && outlineItems.length > 0 && (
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
            的文件都没有提交记录，不显示这个入口（而不是显示一个禁用按钮——整目录都是灰按钮）。
            code 未知（内容搜索跳入等场景）也不显示，避免对未版本化文件发出必然失败的 blame 请求 */}
        {props.repoType !== 'dir' &&
          target.code !== undefined &&
          target.code !== '?' &&
          target.code !== 'I' &&
          !officeKind &&
          !htmlRenderView &&
          !target.media &&
          !target.archive && (
          <button
            className={`mini ${blameMode ? 'primary' : ''}`}
            onClick={onToggleBlame}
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
              className={`mini pv-sec ${mdTheme !== 'follow' ? 'primary' : ''}`}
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
          <button className="mini pv-sec" onClick={(e) => later({ x: e.clientX, y: e.clientY })}>{t('fs.pv.later')}</button>
        </Tooltip>
        {!compactBar && isMd && mdPreview && (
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
        {!compactBar && isMd && mdPreview && full && viewLayout === 'left' && !tocDockOpen && (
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
        {!compactBar && officeKind && !props.remote && (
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
        {isHtml && (
          // HTML 渲染预览 / 查看原文切换（脚本在无同源权限的沙箱中运行）
          <Tooltip content={t('fs.pv.htmlPreviewTitle')}>
            <button className="mini" onClick={toggleHtmlPreview}>
              {htmlPreview ? t('fs.pv.viewRaw') : t('fs.pv.previewToggle')}
            </button>
          </Tooltip>
        )}
        {!compactBar && isHtml && !props.remote && (
          // 沙箱预览有交互限制（外链 / 同源存储 / 弹窗等）：完整交互或调试用系统浏览器打开
          <Tooltip content={t('fs.pv.openInBrowserTitle')}>
            <button className="mini" onClick={openHtmlInBrowser}>
              🌐 {t('fs.pv.openInBrowser')}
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
        {!compactBar && (officeKind === 'docx' || officeKind === 'pdf') && officeToc.length > 0 && (
          // 办公文档目录（Word 标题 / PDF 内置书签）：开关左侧目录栏（同 md 全屏预览的目录栏）
          <Tooltip content={tocDockOpen ? t('fs.pv.tocDockHide') : t('fs.pv.tocDockShow')}>
            <button
              className={`mini${tocDockOpen ? ' primary' : ''}`}
              onClick={() => setMdTocDock(!tocDockOpen)}
            >
              ☰ {t('fs.pv.tocCount', { n: officeToc.length })}
            </button>
          </Tooltip>
        )}
        {/* 编辑：用系统默认程序打开（openWith 传空 exec = 默认程序）。
            **只给文本**：图片这类没有"文本编辑"的意义（二进制文档更进不到预览——双击时就被拦下了）。
            改完不回读内容：文件在别的程序手里、什么时候保存我们不知道；用户自己按「刷新」即可。
            **预览态不显示**（用户要求）：目录按钮占这个位置，且看渲染稿时想编辑本就该先切回原文。 */}
        {moreButton}
        {!target.img && !mdPreview && !officeKind && !target.media && !target.archive && (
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
            {!compactBar && !isMd && editOutlineItems.length > 0 && (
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
            {!compactBar && isMd && editTocItems.length > 0 && (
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
            {moreButton}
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
              {!compactBar && full ? t('fs.pv.hintFull') : ''}
              {!compactBar && (target.img && props.imageNav ? t('fs.pv.hintImage') : t('fs.pv.hint'))}
            </span>
            {/* ← 返回列表 */}
            <button className="mini" onClick={props.onClose}>{t('fs.pv.back')}</button>
          </>
        )}
        {editMenu && (
          /* mask：点菜单外面 = 不想编辑了，菜单关掉（用户实报：点其他地方菜单不消失） */
          <ContextMenu x={editMenu.x} y={editMenu.y} items={editMenu.items} onClose={() => setEditMenu(null)} mask />
        )}
        {/* 工具栏「更多」菜单（窄窗口收起低频按钮时） */}
        {moreMenu && (
          <ContextMenu x={moreMenu.x} y={moreMenu.y} items={moreItems} onClose={() => setMoreMenu(null)} mask />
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
      {/* 办公文档目录（Word 标题目录 / PDF 内置书签）：同 md 全屏预览的左侧常驻目录栏（默认开、可关、点击跳转、当前位置高亮） */}
      {!editing && (officeKind === 'docx' || officeKind === 'pdf') && tocDockOpen && officeToc.length > 0 && (
        <MdTocDock
          items={officeToc}
          activeId={officeActiveId}
          onJump={(id) => {
            if (officeKind === 'pdf') {
              const item = officeToc.find((x) => x.id === id);
              if (item?.page != null) pdfJumpRef.current?.(item.page, item.yRatio);
            } else {
              scrollToDocxHeading(id);
            }
          }}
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
            if (draft === text) {
              // 未改动（进入编辑时的初始草稿 = 磁盘正文）：不更新 draftText，避免多一次整页重渲染；
              // 之前残留的等值草稿也清掉
              setDraftText(null);
              if (props.repoRoot) clearFileDraft(props.repoRoot, target.rel);
            } else {
              setDraftText(draft); // 预览实时显示草稿（编辑 ↔ 预览切换不丢修改）
              // 有修改才自动保存草稿（按项目 + 文件隔离）：切项目/刷新后仍能恢复；
              // 进入编辑尚未改动时同步写 localStorage 大文件会明显卡顿（用户实报）
              if (props.repoRoot) saveFileDraft(props.repoRoot, target.rel, draft);
            }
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
        className={`diff${full && !mdPreview && !htmlRenderView ? ' pv-code-full' : ''}${mdPreview && viewLayout === 'center' ? ' pv-md-center' : ''}${htmlRenderView ? ' html-preview-host' : ''}`}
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
        onContextMenu={target.img || target.media || target.archive || officeKind ? undefined : copyMenu.openMenu}
        onMouseDownCapture={target.img || target.media || target.archive || officeKind ? undefined : copyMenu.captureSelection}
      >
        {/* 无法在站内预览的 HTML：已自动切到原文，给横幅说明原因并提供浏览器打开入口 */}
        {htmlPreviewIssue && !editing && !htmlRenderView && text !== null && (
          <div className="html-preview-warn" role="status">
            <div className="html-preview-warn-text">
              <strong>{t('fs.pv.htmlUnpreviewableTitle')}</strong>
              <span>{t('fs.pv.htmlUnpreviewableSwitched', { detail: htmlPreviewIssue.detail })}</span>
            </div>
            {!props.remote && (
              <button className="mini" onClick={openHtmlInBrowser} title={t('fs.pv.openInBrowserTitle')}>
                🌐 {t('fs.pv.openInBrowser')}
              </button>
            )}
          </div>
        )}
        {/* 办公文档预览（PDF / Word / Excel）：纯前端解析渲染，只读 */}
        {officeKind ? (
          <OfficeView
            key={target.rel}
            rel={target.rel}
            name={target.name}
            kind={officeKind}
            onOutline={setOfficeToc}
            onOutlineActive={setOfficeActiveId}
            onPage={setOfficePage}
            onPageJumpReady={registerPdfJump}
            searchQuery={searchActive ? searchQ : ''}
            searchActive={searchActive ? matchIdx : 0}
            onSearchHits={setDomSearchHits}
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
        ) : target.media ? (
          <MediaView
            kind={target.media}
            rel={target.rel}
            name={target.name}
            restore={target.restore}
            onState={onMediaState}
            onError={props.onError}
          />
        ) : target.archive ? (
          <ArchiveView rel={target.rel} name={target.name} onError={props.onError} />
        ) : text === null ? (
          // 文本读取中（旧实现读完才进入预览；抽组件后先挂载面板壳、内容异步加载，失败由 onOpenError 退回列表）
          <div className="loading">
            <div className="spinner" style={{ width: 24, height: 24 }} />
            {/* 正在加载… */}
            <div style={{ marginTop: 8 }}>{t('fs.loading')}</div>
          </div>
        ) : mdPreview && target.name.toLowerCase().endsWith('.md') ? (
          <MarkdownPreview
            text={displayText ?? ''}
            rel={target.rel}
            bodyRef={mdBodyRef}
            onImageClick={setImgViewer}
            searchQuery={searchActive ? searchQ : ''}
            searchActive={searchActive ? matchIdx : 0}
            onSearchHits={setDomSearchHits}
          />
        ) : htmlRenderView && htmlPreviewIssue ? (
          // 用户手动切回预览时也不要白屏：直接说明无法预览并给出查看原文 / 浏览器打开入口
          <div className="html-preview-unavailable" role="status">
            <div className="html-preview-unavailable-icon">🚫</div>
            <div className="html-preview-unavailable-title">{t('fs.pv.htmlUnpreviewableTitle')}</div>
            <div className="html-preview-unavailable-body">
              {t('fs.pv.htmlUnpreviewableBody', { detail: htmlPreviewIssue.detail })}
            </div>
            <div className="html-preview-unavailable-actions">
              <button className="mini" onClick={() => setHtmlPreview(false)}>
                {t('fs.pv.viewRaw')}
              </button>
              {!props.remote && (
                <button className="mini" onClick={openHtmlInBrowser} title={t('fs.pv.openInBrowserTitle')}>
                  🌐 {t('fs.pv.openInBrowser')}
                </button>
              )}
            </div>
          </div>
        ) : htmlRenderView ? (
          <iframe
            className="html-preview-frame"
            title={target.name}
            // 路径式 URL，首段 tab-<id> 是标签页会话（见 tab-context.ts）：HTML 里的相对 css/js/图片
            // 按同目录 URL 解析时会自动继承该前缀；sandbox 只给 allow-scripts（不给 same-origin /
            // forms / popups / top-navigation）：脚本能跑，但拿不到应用同源权限、不能跳转顶层页面
            src={rawTabPath(target.rel)}
            sandbox="allow-scripts"
          />
        ) : blameMode ? (
          <BlameLines
            visible={blameVisible}
            fileName={target.name}
            dateColors={blameDateColors}
            metaWidth={blameMetaWidth}
            searchActive={searchActive}
            matches={matches}
            matchIdx={matchIdx}
            jumpLine={jumpLine}
            previewRefs={previewRefs}
          />
        ) : (
          <TextLines
            lines={previewLines}
            fileName={target.name}
            searchActive={searchActive}
            matches={matches}
            matchIdx={matchIdx}
            jumpLine={jumpLine}
            previewRefs={previewRefs}
          />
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
      {/* 图片放大查看（md 内嵌图片点击）：全屏深色遮罩 + 原图自适应，点击遮罩 / ESC 关闭 */}
      {imgViewer && <ImageLightbox src={imgViewer} onClose={() => setImgViewer(null)} />}
    </div>
  );
}
