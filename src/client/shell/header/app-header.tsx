/** 顶部工具栏：仓库信息 + 版本管理操作（可定制：拖拽重排 / 拖入拖出 ⋯ 菜单，localStorage 持久化）+ 主题/字号 + 打开项目/登录/退出。
 *  实现按职责拆分在 header/ 下：主题清单 themes.ts、网络灯 net-light、身份徽标 github-identity-badge、
 *  可定制项注册表 menu/（按功能分组）、布局拖拽 use-toolbar-layout、任务/通知面板各自独立。 */
import React, { useEffect, useRef, useState } from 'react';
import { get, post, type RepoInfo } from '../../shared/api.js';
import { useTasks, cancelTask } from '../../shared/tasks.js';
import { useNotices } from '../../shared/notices.js';
import { TaskDetailModal } from '../task-detail.js';
import { CancelCheckoutConfirm } from '../../repo/checkout-task.js';
import { AboutModal } from '../about.js';
import { ContextMenu } from '../../ui/context-menu.js';
import { Tooltip } from '../../ui/tooltip.js';
import { parseGithub } from '../../../shared/github.js';
import { type Modal } from '../modal-types.js';
import { type View } from '../sidebar.js';
import { useLang } from '../../shared/use-lang.js';
import { t } from '../../../shared/i18n/index.js';
import { IconServer, IconHourglassRun, IconBell, IconOk, IconErr, IconGear, IconShare, IconRename } from '../../ui/icons.js';
import { GitHubAvatar } from '../../ui/github-avatar.js';
import { GithubIdentityBadge } from './github-identity-badge.js';
import { NetLight } from './net-light.js';
import { SystemStats } from './system-stats.js';
import { TaskPopover } from './task-popover.js';
import { NoticePopover } from './notice-popover.js';
import { ToolBtn } from './tool-button.js';
import { TOOLS } from './menu/index.js';
import { isSepItem, newSepId } from './menu/layout.js';
import type { ToolCtx } from './menu/types.js';
// 固定菜单项（⋯ 菜单里不参与拖拽定制的项）
import { shareConfigEntry } from './menu/tools/share-config.js';
import { migrateEntries } from './menu/tools/migrate.js';
import { accountsEntry } from './menu/tools/accounts.js';
import { projectGitAuthEntry } from './menu/tools/project-auth.js';
import { systemAppMenuEntry } from './menu/tools/system-app-menu.js';
import { environmentCheckEntry } from './menu/tools/environment-check.js';
import { separatorEntry } from './menu/application/separator.js';
import { resetLayoutEntry } from './menu/application/reset-layout.js';
import { languageEntry } from './menu/application/language.js';
import { aboutEntry } from './menu/application/about.js';
import { useToolbarLayout } from './use-toolbar-layout.js';
import { useShareStatus, useShareSession } from '../../share/share-context.js';
import { ShareOnlineBadge } from '../../share/online-viewers-panel.js';
import { remoteBadgeLabel, scopeNote } from '../../share/share-labels.js';

/** 文件夹项目（无版本控制）下保留的顶栏项：刷新/打开项目/终端/代码统计/字体/退出。
 *  key 是布局持久化的标识（见 menu/types.ts），改名会丢用户布局。 */
const FOLDER_TOOL_KEYS = new Set(['refresh', 'open', 'get', 'create', 'terminal', 'code-stats', 'font', 'exit']);

export function AppHeader(props: {
  view: View;
  repo: RepoInfo | null;
  conflictCount: number;
  configUser: string;
  /** git 凭据里的 GitHub 用户名（Fork 菜单可见性判断用） */
  gitUser?: string;
  onRefresh: () => void;
  setModal: (m: Modal) => void;
  onToast: (m: string, err?: boolean) => void;
  /** 打开「重命名标签页」弹窗（顶栏 logo 双击 / ⋯ 菜单） */
  onRenameTab: () => void;
  /** 推送（含进度窗口与认证引导） */
  onPush: () => void;
  /** 更新/拉取（git=pull, svn=update；后台任务——任务面板可取消，完成走铃铛气泡通知） */
  onUpdate: () => void;
  /** 未推送提交数（git；null=未知/svn 不显示角标） */
  unpushedCount?: number | null;
  /** 顶栏「浏览仓库」快捷入口（仅 SVN 项目；点击 = 打开当前项目的仓库浏览器，与右键菜单同一功能） */
  onBrowseRepo?: () => void;
  /** stash 条数（角标；git 仓库有效，未加载/异常为 null 不显示） */
  stashCount?: number | null;
  /** 工作区是否有可 stash 的改动（无改动时 Stash 按钮置灰） */
  canStash?: boolean;
}) {
  const repo = props.repo;
  /** 界面语言：切换即整树重渲染（订阅见 shared/use-lang.ts） */
  const { lang, changeLang } = useLang();
  // 「⋯」更多菜单（低频操作 + 工具栏定制）定位
  const [moreMenu, setMoreMenu] = useState<{ x: number; y: number } | null>(null);

  // 工具栏布局与拖拽定制（布局条目来自 menu/index 的 TOOLS）
  const { layout, resetLayout, dragKey, dragPos, dropBefore, dropMenuBefore, moreDrop, beginDrag } =
    useToolbarLayout(() => setMoreMenu(null));

  // 系统应用菜单集成状态（AppImage 方式下有「安装/卸载」入口；源码/浏览器运行不显示）
  const [appMenuState, setAppMenuState] = useState<{ appImage: boolean; installed: boolean }>({ appImage: false, installed: false });
  /** 有新版时在 ⋯ 上点一个小圆点（主进程启动 5 秒后静默检查；点击进「关于」升级） */
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  /** 共享访问状态：远程只读/可写标记；本机才请求系统菜单等本机专属能力 */
  const share = useShareStatus();
  const shareSession = useShareSession();
  const shareLocal = share?.local ?? true;
  // 关于弹窗（版本 + 构建日期 + 构建提交；打开时拉取 /api/info）
  const [aboutOpen, setAboutOpen] = useState(false);
  const [aboutInfo, setAboutInfo] = useState<{
    version: string;
    buildDate: string;
    commit: string;
    dirty: boolean;
    author?: string;
    authorUrl?: string;
    homepage?: string;
    license?: string;
  }>({
    version: '',
    buildDate: '',
    commit: '',
    dirty: false,
  });
  const openAbout = () => {
    setMoreMenu(null);
    setAboutInfo({ version: '', buildDate: '', commit: '', dirty: false });
    void get
      .info()
      .then((r) =>
        setAboutInfo({
          version: r.version ?? '',
          buildDate: r.buildDate ?? '',
          commit: r.commit ?? '',
          dirty: r.dirty === true,
          author: r.author,
          authorUrl: r.authorUrl,
          homepage: r.homepage,
          license: r.license,
        }),
      )
      .catch(() => {});
    setAboutOpen(true);
  };
  useEffect(() => {
    // 系统应用菜单只在本机有意义；远程请求会被门禁 403
    if (!shareLocal) return;
    get
      .appMenu()
      .then((r) => setAppMenuState({ appImage: r.appImage, installed: r.installed }))
      .catch(() => {});
  }, [shareLocal]);
  useEffect(() => {
    // 在线升级提示只对本机有意义；远程共享会话不显示
    if (!shareLocal) return;
    let alive = true;
    const load = () => {
      get
        .appUpdateStatus()
        .then((s) => {
          if (!alive) return;
          setUpdateVersion(s.supported && (s.phase === 'available' || s.phase === 'downloaded') ? (s.version ?? '') : null);
        })
        .catch(() => {});
    };
    // 主进程启动 5 秒后才自动检查：6 秒先取一次，之后每 15 秒刷新
    // （本地接口，开销很小；比只轮询一次可靠，不会因为检查慢于首次请求而漏掉红点）
    const first = window.setTimeout(load, 6000);
    const timer = window.setInterval(load, 15_000);
    return () => {
      alive = false;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [shareLocal]);
  // 后台任务：指示器 + 面板（进行中列表 + 取消；完成结果归铃铛——见下方 notices）
  const bgTasks = useTasks();
  const runningCount = bgTasks.filter((tk) => tk.status === 'running').length;
  const finishedCount = bgTasks.filter((tk) => tk.status !== 'running').length;
  const hasRunning = runningCount > 0;
  const [taskPop, setTaskPop] = useState<{ x: number; y: number } | null>(null);
  /** 打开中的任务详情弹窗（点任务面板条目；面板先关再去开它） */
  const [taskDetailId, setTaskDetailId] = useState<number | null>(null);
  /** 待确认取消的检出任务（半截目录会被清理——面板先关，确认窗由本层渲染） */
  const [cancelConfirmId, setCancelConfirmId] = useState<number | null>(null);
  const taskBtnRef = useRef<HTMLButtonElement | null>(null);
  const openTaskPop = () => {
    const r = taskBtnRef.current?.getBoundingClientRect();
    if (r) setTaskPop({ x: r.right, y: r.bottom + 6 });
  };
  // 任务通知：铃铛（有通知才存在）+ 未读红点 + 到货轻摆一下
  const notices = useNotices();
  const unreadCount = notices.filter((n) => !n.read).length;
  const [noticePop, setNoticePop] = useState<{ x: number; y: number } | null>(null);
  const bellBtnRef = useRef<HTMLButtonElement | null>(null);
  const openNoticePop = () => {
    const r = bellBtnRef.current?.getBoundingClientRect();
    if (r) setNoticePop({ x: r.right, y: r.bottom + 6 });
    // 气泡（z 450）与面板同位重叠、会挡住面板顶部几行的点击——开面板即收气泡
    setBubble(null);
  };
  // 通知到货：铃铛轻摆 + 铃铛正下方弹出小气泡（约 3.5 秒；无人点击播放"收回"动画消失——
  // 内容在铃铛里已留档；点击气泡 = 打开通知面板）。连续到达时后一条顶替前一条并重新计时
  const [bellBounce, setBellBounce] = useState(false);
  const [bubbleOut, setBubbleOut] = useState(false);
  const [bubble, setBubble] = useState<{ id: number; title: string; message: string; err: boolean; x: number; y: number } | null>(null);
  const lastNoticeIdRef = useRef(0);
  useEffect(() => {
    const latest = notices[0];
    // **id 单调递增**：只认"比上次弹过的更大"的 id 才算新通知。
    // 不能用 "!= 上次的 id" —— 删掉头部通知后，列表新头是旧通知（id 更小），
    // 会被误判为"新到货"再弹一次气泡（用户实报：多条时点 × 会弹一条消息出来）
    if (!latest || latest.id <= lastNoticeIdRef.current) return;
    lastNoticeIdRef.current = latest.id;
    setBellBounce(true);
    const hb = window.setTimeout(() => setBellBounce(false), 700);
    // 气泡锚定铃铛（本帧铃铛随 notices 一起渲染，ref 已就绪；取不到就兜到右上角）
    const r = bellBtnRef.current?.getBoundingClientRect();
    setBubbleOut(false);
    setBubble({
      id: latest.id,
      title: latest.title,
      message: latest.message,
      err: latest.err,
      x: r?.right ?? window.innerWidth - 24,
      y: (r?.bottom ?? 44) + 6,
    });
    // 无人点击 → 进"收回"动画（动画结束由 onAnimationEnd 移除）
    const hOut = window.setTimeout(() => setBubbleOut(true), 3500);
    return () => {
      window.clearTimeout(hb);
      window.clearTimeout(hOut);
    };
  }, [notices]);

  /** 退出确认：先智能收集当前状态（未提交修改/未跟踪文件/未推送提交），在确认框里如实提示；
   *  查询失败不阻塞退出（仅少展示提示）——改动都在磁盘，退出不丢数据，提示是"别忘了提交/推送" */
  const exitConfirm = async () => {
    let changed = 0;
    let untracked = 0;
    let unpushed = 0;
    try {
      const [st, lg] = await Promise.all([
        get.status(),
        props.repo?.type === 'git' ? get.log(undefined, 1) : Promise.resolve(null),
      ]);
      const items = st.items ?? [];
      changed = items.filter((i) => i.code && i.code !== ' ' && i.code !== 'I' && i.code !== 'X').length;
      untracked = items.filter((i) => i.code === '?').length;
      unpushed = lg?.unpushed?.length ?? 0;
    } catch {
      /* 忽略：查询失败按 0 提示 */
    }
    // 将关闭本地服务并退出应用（页面将无法访问）。
    const lines: string[] = [t('shell.exit.lead')];
    const warns: string[] = [];
    // {n} 个未提交的修改 / （含 {n} 个未跟踪）
    if (changed > 0) warns.push(`${t('shell.exit.changed', { n: changed })}${untracked > 0 ? t('shell.exit.changedUntracked', { n: untracked }) : ''}`);
    // {n} 个提交未推送到远程
    if (unpushed > 0) warns.push(t('shell.exit.unpushed', { n: unpushed }));
    // \n⚠ 当前有 {list}。 / 、
    if (warns.length > 0) lines.push(t('shell.exit.warnLine', { list: warns.join(t('shell.listSep')) }));
    // 确认退出应用？
    lines.push(t('shell.exit.confirmQ'));
    props.setModal({
      type: 'confirm',
      // 退出应用
      title: t('shell.exit.title'),
      message: lines.join(''),
      // 退出应用
      confirmLabel: t('shell.exit.btn'),
      danger: true,
      action: () => {
        void post
          .shutdown()
          .then(() => {
            // 先替换为提示页，再尝试关闭标签：关闭成功则页面瞬间消失；被浏览器拦截则提示页已就位
            document.body.innerHTML =
              '<div style="display:flex;align-items:center;justify-content:center;height:100vh;flex-direction:column;gap:10px;font-family:sans-serif;background:#0d1117;color:#e6edf3">' +
              // ✅ 服务已退出
              '<div style="font-size:20px">' + t('shell.exit.pageDone') + '</div>' +
              // 本地服务已关闭，此页面已无法使用，请手动关闭本标签页
              '<div style="color:#8b949e">' + t('shell.exit.pageHint') + '</div>' +
              '</div>';
            window.close();
          })
          // 退出失败: {msg}
          .catch((e: Error) => props.onToast(t('shell.exit.fail', { msg: e.message }), true));
      },
    });
  };

  // 当前仓库类型下实际渲染的按钮定义
  const ctx: ToolCtx = {
    repoRoot: repo?.root ?? null,
    startRel: repo?.startRel ?? null,
    canRelease: repo?.canRelease ?? false,
    canLocalBuild: repo?.canLocalBuild ?? false,
    repoType: repo?.type ?? null,
    // 远程访问：本机专属入口（终端等）按分享开关决定显隐
    remote: !shareLocal,
    allowRemoteTerminal: share?.allowRemoteTerminal ?? false,
    readOnly: share?.readOnly ?? false,
    repoUrl: repo?.url ?? null,
    conflictCount: props.conflictCount,
    unpushedCount: props.unpushedCount,
    stashCount: props.stashCount,
    canStash: props.canStash,
    configUser: props.configUser,
    gitUser: props.gitUser,
    onRefresh: props.onRefresh,
    setModal: props.setModal,
    onToast: props.onToast,
    onPush: props.onPush,
    onUpdate: props.onUpdate,
    onExit: () => void exitConfirm(),
    // 远程「离开」：先同步尝试关闭标签页（浏览器多会拒绝），失败则由会话状态切到「已退出」页
    onLeaveShared: () => {
      window.close();
      shareSession?.leave();
    },
  };
  const defs = TOOLS.filter((d) => {
    // 文件夹项目（无版本控制）：只留与版本无关的入口（刷新/打开项目/终端/代码统计/字体/退出）。
    // 集中在这里拦一道，各个工具的 visible 不用各自认识 dir。
    if (ctx.repoType === 'dir') return FOLDER_TOOL_KEYS.has(d.key);
    return d.visible?.(ctx) ?? true;
  });
  /** tool 序列（含分隔符；过滤：按钮需可见 defs 且非 exit——exit 单独固定在末尾）
   *  未进入仓库时不渲染任何按钮与分隔符（分隔符是给按钮分组用的，无按钮无意义） */
  const shownList = ctx.repoType
    ? layout.shown.filter((k) => isSepItem(k) || (defs.some((d) => d.key === k) && k !== 'exit'))
    : [];
  const shownKeys = layout.shown.filter((k) => defs.some((d) => d.key === k));
  const hiddenSet = new Set(layout.hidden);
  // font（字体设置）不再作为顶层可拖拽项：固定收进「设置」子菜单（key 仍保留在 TOOLS/布局里，
  // 已被拖到工具栏 shown 时照常显示按钮）。其余工具项维持原有拖拽定制。
  const menuKeys = [
    ...layout.hidden.filter((k) => defs.some((d) => d.key === k) && k !== 'exit' && k !== 'font'),
    ...defs
      .map((d) => d.key)
      .filter((k) => !shownKeys.includes(k) && !hiddenSet.has(k) && k !== 'exit' && k !== 'font'),
  ];
  const defOf = (k: string) => TOOLS.find((d) => d.key === k);

  /** 我的 GitHub 仓库图标可见性：origin 指向 github.com 的 git 项目（与 TOOLS 的判定同源） */
  const githubRepo = parseGithub(repo?.url ?? '');
  /** 顶栏 GitHub 入口图标显示当前账号头像（取当前仓库凭据对应的 GitHub 用户；服务端有 30 分钟缓存） */
  const [githubAvatar, setGithubAvatar] = useState('');
  const githubRepoKey = githubRepo ? `${githubRepo.owner}/${githubRepo.repo}`.toLowerCase() : '';
  useEffect(() => {
    if (repo?.type !== 'git' || !githubRepoKey) {
      setGithubAvatar('');
      return;
    }
    let cancelled = false;
    get
      .githubIdentity()
      .then((r) => {
        if (!cancelled && r.ok) setGithubAvatar(r.avatarUrl ?? '');
      })
      .catch(() => {
        /* 查不到：显示默认头像 */
      });
    return () => {
      cancelled = true;
    };
  }, [repo?.type, githubRepoKey]);

  /** 字体设置：取 TOOLS 里的定义渲染成普通子菜单项（点击打开字体弹窗） */
  const fontEntry = (() => {
    const d = defOf('font');
    if (!d) return null;
    const b = d.render(ctx);
    return {
      icon: b.icon,
      label: typeof b.label === 'string' ? b.label : t('shell.tool.font'),
      title: b.title,
      action: () => b.onClick(),
    };
  })();
  /** 迁移与共享子菜单：导出/导入迁移文件 + 局域网共享配置（均仅本机可用） */
  const migrateShareItems = shareLocal
    ? [
        ...migrateEntries({
          closeMenu: () => setMoreMenu(null),
          openExport: () => props.setModal({ type: 'migrate-export' }),
          openImport: () => props.setModal({ type: 'migrate-import' }),
        }),
        shareConfigEntry({ closeMenu: () => setMoreMenu(null), openShare: () => props.setModal({ type: 'share' }) }),
      ]
    : [];
  /** 设置子菜单：账户配置 / 项目 Git 凭据 / 字体设置 / 环境检测 / 恢复默认布局 */
  const settingsItems = [
    ...(shareLocal
      ? [accountsEntry({ closeMenu: () => setMoreMenu(null), open: () => props.setModal({ type: 'accounts' }) })]
      : []),
    ...(ctx.repoType === 'git'
      ? [
          projectGitAuthEntry({
            closeMenu: () => setMoreMenu(null),
            open: () => props.setModal({ type: 'project-git-auth' }),
          }),
        ]
      : []),
    ...(fontEntry ? [fontEntry] : []),
    environmentCheckEntry({ closeMenu: () => setMoreMenu(null), openEnvironment: () => props.setModal({ type: 'env' }) }),
    resetLayoutEntry({ closeMenu: () => setMoreMenu(null), resetLayout, onToast: props.onToast }),
  ];

  return (
    <div className="header" style={{ display: props.view === 'diff' ? 'none' : undefined }}>
      {/* svn-git 文件版本管理（双击重命名当前浏览器标签页） */}
      <Tooltip content={t('shell.tabTitle.logoTip')}>
        <span className="logo" style={{ display: 'flex', alignItems: 'center' }} onDoubleClick={props.onRenameTab}>
          <img src="/icon.png" width="26" height="26" alt="logo" style={{ borderRadius: 6 }} />
        </span>
      </Tooltip>
      {repo?.type ? <span className={`badge ${repo.type}`}>{repo.type.toUpperCase()}</span> : null}
      {/* 当前打开位置：大仓库按子项目打开时显示完整子项目路径（不只仓库根） */}
      <span className="path">
        {repo
          ? `${repo.root?.replace(/[\\/]+$/, '') ?? ''}${repo.startRel ? `/${repo.startRel.replace(/\\/g, '/')}` : ''}`
          : t('shell.header.noRepo')}
      </span>
      {repo?.url ? <span className="dim small nowrap">{repo.url}</span> : null}
      {repo?.revOrBranch ? <span className="dim small nowrap">[{repo.revOrBranch}]</span> : null}
      {repo?.url ? <NetLight hostCheckKey={repo.url + repo.revOrBranch} /> : null}
      {/* GitHub 身份徽标（origin 指向 github.com 且配了凭据、查到身份时才出现）：
          自己的仓库 / 协作者 / 只读 / 无法访问；点击打开「GitHub 仓库信息」弹窗 */}
      <GithubIdentityBadge repo={repo} onOpen={() => props.setModal({ type: 'github-repo' })} />
      {/* 浏览仓库（仅 SVN）：点一下直接打开仓库浏览器（与最近项目右键「浏览仓库」同功能）；
          无边框纯图标按钮（用户定稿），悬浮出淡背景 */}
      {repo?.type === 'svn' && props.onBrowseRepo && (
        <Tooltip content={t('repo.browse.entryTip')}>
          <button className="header-icon-btn" onClick={props.onBrowseRepo}>
            <IconServer size={14} />
          </button>
        </Tooltip>
      )}
      {/* 我的 GitHub 仓库（仅 origin 指向 github.com 的 git 项目）：点一下打开仓库列表，选中即克隆。
          与 SVN 的「浏览仓库」图标同位同款式（入口对齐）；git 本身没有"直连浏览远程"的语义，
          这里给的是**我名下的仓库清单**——列表里再选定具体那个 */}
      {repo?.type === 'git' && githubRepo && (
        <Tooltip content={t('repo.githubMyRepos.entryTip')}>
          <button className="header-icon-btn" onClick={() => props.setModal({ type: 'github-my-repos' })}>
            <GitHubAvatar url={githubAvatar} size={18} />
          </button>
        </Tooltip>
      )}
      {/* 后台任务指示器：有任务就显示（运行中沙漏 + 数量；全部完成显示 ✓ + 已完成数量），
          点击展开任务面板（进行中 + 已完成 + 清除）。data-task-anchor：魔法飞行线的落点锚
          （锚点随按钮生灭——magic-flight 启动时轮询等它出现） */}
      {bgTasks.length > 0 && (
        <Tooltip
          content={
            hasRunning
              ? t('shell.tasks.indicatorTip', { n: runningCount })
              : t('shell.tasks.indicatorDoneTip', { n: finishedCount })
          }
        >
          <button
            ref={taskBtnRef}
            data-task-anchor
            className="header-icon-btn"
            onClick={() => (taskPop ? setTaskPop(null) : openTaskPop())}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              {hasRunning ? <IconHourglassRun size={15} /> : <IconOk size={15} />}
              <span style={{ fontSize: 11, fontWeight: 600, color: hasRunning ? 'var(--accent)' : 'var(--ok)' }}>
                {hasRunning ? runningCount : finishedCount}
              </span>
            </span>
          </button>
        </Tooltip>
      )}
      {/* 任务通知铃铛：有通知才存在（全关掉即消失）；未读红点；点开面板（打开即已读） */}
      {notices.length > 0 && (
        <Tooltip content={t('shell.notify.tip')}>
          <button
            ref={bellBtnRef}
            data-notice-anchor="true"
            className={`header-icon-btn${bellBounce ? ' bell-bounce' : ''}`}
            onClick={() => (noticePop ? setNoticePop(null) : openNoticePop())}
          >
            <span style={{ position: 'relative', display: 'inline-flex' }}>
              <IconBell size={15} />
              {unreadCount > 0 && <span className="bell-dot" />}
            </span>
          </button>
        </Tooltip>
      )}
      <span className="spacer" />
      {/* 远程访问：应用所在环境的 CPU / 内存实时状态（本机不显示） */}
      <SystemStats />
      {/* 本机开启局域网共享：点击打开在线访问者管理面板（踢出 / 拉黑 / 解除拉黑） */}
      {share && share.local && share.mode !== 'local' && (
        <ShareOnlineBadge share={share} onToast={props.onToast} />
      )}
      {/* 远程访问标记：按访问模式显示文案（局域网 / 自定义 IP / 密码访问）；悬浮显示范围、权限与在线 IP */}
      {share && !share.local && (
        <Tooltip
          content={
            <>
              <div className="tip-text">{scopeNote(share.mode)}</div>
              <div className="tip-text" style={{ marginTop: 4 }}>
                {share.readOnly ? t('share.permNoteReadOnly') : t('share.permNoteReadWrite')}
              </div>
              <div className="tip-text" style={{ marginTop: 6 }}>
                <span className="dim">{t('share.onlineIps')}</span>
                {(share.viewerIps?.length ?? 0) > 0 ? (
                  share.viewerIps!.map((ip) => (
                    <div key={ip} className="mono">{ip}</div>
                  ))
                ) : (
                  <div className="dim">{t('share.noOnlineIps')}</div>
                )}
              </div>
            </>
          }
        >
          <span className="share-badge">
            {remoteBadgeLabel(share.mode)}
            {share.max > 0 ? ` · ${t('share.online', { n: share.viewers, max: share.max })}` : ''}
          </span>
        </Tooltip>
      )}
      {/* 可定制工具栏按钮 + 可拖拽分隔符（顺序 = 用户布局 shown；退出应用固定末尾不在此区） */}
      <span
        data-tool-bar
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}
      >
        {shownList.map((item) => {
          const line = dragKey !== null && dropBefore === item ? <span className="tool-drop-line" /> : null;
          if (isSepItem(item)) {
            return (
              <React.Fragment key={item}>
                {line}
                <span
                  className="header-sep"
                  data-item-key={item}
                  // 按住拖动：移动分隔位置 / 拖到 ⋯ 删除
                  title={t('shell.toolbar.sepTitle')}
                  style={{ cursor: 'grab', opacity: dragKey === item ? 0.4 : undefined }}
                  onMouseDown={beginDrag(item)}
                />
              </React.Fragment>
            );
          }
          const d = defOf(item);
          if (!d) return null;
          const b = d.render(ctx);
          return (
            <React.Fragment key={item}>
              {line}
              <ToolBtn
                dndKey={item}
                itemKey={item}
                isDragging={dragKey === item}
                onMouseDown={beginDrag(item)}
                {...b}
              />
            </React.Fragment>
          );
        })}
        {dragKey !== null && dropBefore === null && <span className="tool-drop-line" />}
      </span>
      {/* 低频操作收进「⋯」菜单（可拖入/拖出；含恢复默认布局） */}
      <Tooltip
        content={
          updateVersion !== null
            ? t('shell.about.updateAvailable', { version: updateVersion })
            : t('shell.toolbar.moreTitle')
        }
      >
        <button
          className="mini tool-btn"
          style={{ position: 'relative', ...(moreDrop ? { boxShadow: '0 0 0 2px var(--accent) inset' } : {}) }}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMoreMenu({ x: Math.max(8, r.right - 180), y: r.bottom + 4 });
          }}
        >
          ⋯
          {/* 有新版本：右上角小圆点（不占按钮宽度） */}
          {updateVersion !== null && (
            <span
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: 2,
                right: 2,
                width: 6,
                height: 6,
                borderRadius: '50%',
                background: 'var(--err)',
                pointerEvents: 'none',
              }}
            />
          )}
        </button>
      </Tooltip>
      {moreMenu && (
        <ContextMenu
          x={moreMenu.x}
          y={moreMenu.y}
          mask
          onClose={() => setMoreMenu(null)}
          items={[
            ...menuKeys.map((k) => {
              const d = defOf(k);
              if (!d) return { sep: true } as const;
              const b = d.render(ctx);
              return {
                icon: b.icon,
                label: d.menuLabelKey ? t(d.menuLabelKey) : (typeof b.label === 'string' ? b.label : ''),
                title: b.title,
                dndKey: k,
                dropTop: dropMenuBefore === k,
                onMouseDown: beginDrag(k),
                action: () => {
                  setMoreMenu(null);
                  b.onClick();
                },
              } as const;
            }),
            { sep: true } as const,
            // 系统应用菜单集成：固定项（分隔符上方，不参与拖拽定制；仅 AppImage 显示）
            ...(appMenuState.appImage
              ? [systemAppMenuEntry({
                  closeMenu: () => setMoreMenu(null),
                  installed: appMenuState.installed,
                  onToast: props.onToast,
                  onChanged: () => {
                    get.appMenu().then((r) => setAppMenuState({ appImage: r.appImage, installed: r.installed })).catch(() => {});
                  },
                })]
              : []),
            separatorEntry({ closeMenu: () => setMoreMenu(null), newSeparatorId: newSepId, beginDrag, onToast: props.onToast }),
            // 迁移与共享：导出/导入迁移文件 + 局域网共享配置（均仅本机）
            ...(migrateShareItems.length
              ? [
                  {
                    icon: <IconShare size={14} />,
                    label: t('shell.menu.migrateShare'),
                    submenu: migrateShareItems,
                  },
                ]
              : []),
            // 设置：账户配置 / 项目 Git 凭据 / 字体设置 / 环境检测 / 恢复默认布局
            ...(settingsItems.length
              ? [
                  {
                    icon: <IconGear size={14} />,
                    label: t('shell.menu.settings'),
                    submenu: settingsItems,
                  },
                ]
              : []),
            languageEntry({ lang, changeLang }),
            // 重命名当前标签页（只对本标签页生效；留空保存恢复自动跟随项目名）
            {
              icon: <IconRename size={14} />,
              label: t('shell.tabTitle.renameMenu'),
              action: () => {
                setMoreMenu(null);
                props.onRenameTab();
              },
            },
            aboutEntry({ updateVersion, openAbout }),
          ]}
        />
      )}
      {aboutOpen && (
        <AboutModal
          version={aboutInfo.version}
          buildDate={aboutInfo.buildDate}
          commit={aboutInfo.commit}
          dirty={aboutInfo.dirty}
          author={aboutInfo.author}
          authorUrl={aboutInfo.authorUrl}
          homepage={aboutInfo.homepage}
          license={aboutInfo.license}
          local={shareLocal}
          onClose={() => setAboutOpen(false)}
        />
      )}
      {/* 退出应用：固定在 ⋯ 左侧的最右位（不纳入拖拽定制，防误移/误隐藏） */}
      {shownKeys.includes('exit') &&
        (() => {
          const d = defOf('exit');
          if (!d) return null;
          const b = d.render(ctx);
          return <ToolBtn key="exit" {...b} />;
        })()}
      {/* 拖拽 ghost：跟随鼠标的半透明按钮预览 */}
      {dragKey && dragPos && (
        <span
          className="tool-drag-ghost"
          style={{ left: dragPos.x + 8, top: dragPos.y + 8 }}
        >
          {(() => {
            if (isSepItem(dragKey ?? '')) {
              return (
                <>
                  {/* 分隔符 */}
                  <span style={{ color: 'var(--accent)' }}>|</span> {t('shell.toolbar.sep')}
                </>
              );
            }
            const d = defOf(dragKey);
            const b = d?.render(ctx);
            return b ? (
              <>
                {b.icon} {b.label}
              </>
            ) : null;
          })()}
        </span>
      )}
      {/* 后台任务面板（贴指示器展开；fixed 定位，在 header 内渲染不影响布局） */}
      {taskPop && (
        <TaskPopover
          x={taskPop.x}
          y={taskPop.y}
          onClose={() => setTaskPop(null)}
          onOpenDetail={(id) => {
            setTaskPop(null);
            setTaskDetailId(id);
          }}
          onRequestCancel={(id) => {
            setTaskPop(null);
            setCancelConfirmId(id);
          }}
        />
      )}
      {/* 任务详情弹窗（点任务面板条目打开；面板先关——其层级 299/300 会压住 modal 的 100） */}
      {taskDetailId !== null && <TaskDetailModal taskId={taskDetailId} onClose={() => setTaskDetailId(null)} />}
      {/* 取消检出二次确认（从任务面板发起；面板已关——它层级更高会压住弹窗） */}
      {cancelConfirmId !== null && (
        <CancelCheckoutConfirm
          onKeep={() => setCancelConfirmId(null)}
          onCancel={() => {
            cancelTask(cancelConfirmId);
            setCancelConfirmId(null);
          }}
        />
      )}
      {/* 通知气泡（铃铛正下方弹出；无人点击 3.5s 播放"收回"动画——见上方 effect）：
          点击 = 打开通知面板（气泡本身不留档，内容在铃铛里） */}
      {bubble && (
        <div
          key={bubble.id}
          className={`notice-bubble${bubbleOut ? ' out' : ''}`}
          style={{ right: Math.max(8, window.innerWidth - bubble.x), top: bubble.y }}
          onClick={() => {
            setBubble(null);
            openNoticePop();
          }}
          onAnimationEnd={() => {
            if (bubbleOut) setBubble(null);
          }}
        >
          <span style={{ flexShrink: 0, display: 'inline-flex', marginTop: 2, color: bubble.err ? 'var(--err)' : 'var(--ok)' }}>
            {bubble.err ? <IconErr /> : <IconOk />}
          </span>
          <span style={{ flex: 1, minWidth: 0 }}>
            <div className="small" style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={bubble.title}>{bubble.title}</div>
            {bubble.message && (
              // 气泡消息同样**最多两行**（与通知列表一致——气泡高度稳定，细节点开看）
              <div
                className={bubble.err ? 'small' : 'dim small'}
                style={{
                  color: bubble.err ? 'var(--err)' : undefined,
                  marginTop: 1,
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                  wordBreak: 'break-all',
                }}
              >
                {bubble.message}
              </div>
            )}
          </span>
        </div>
      )}
      {noticePop && <NoticePopover x={noticePop.x} y={noticePop.y} onClose={() => setNoticePop(null)} onOpenTaskDetail={(id) => { setNoticePop(null); setTaskDetailId(id); }} />}
    </div>
  );
}
