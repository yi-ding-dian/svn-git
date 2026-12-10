/** 中文语言包 · 外壳域（client/shell）：顶栏工具栏 / 侧边栏 / 关于 / 退出 / 全局横幅与遮罩。
 *  key 前缀 `shell.`；规范见 docs/i18n-搬运规范.md。
 *
 *  ⚠️ 两处**模块级常量表**的取值都只存 key、渲染时才 `t()`（模块顶层求值会冻在首次语言）：
 *  - `shell.theme.*`：header.tsx 的 THEMES 存 `nameKey`（侧边栏圆点 / 主题气泡的 chip 显示）
 *  - `shell.busy.*`：app.tsx 的 OP_BUSY_KEY 存 `I18nKey`（短操作进行中提示条）
 */
export const shell = {
  // ---- 应用名与通用 ----
  'shell.appName': 'svn-git 文件版本管理',
  'shell.viewDiff': '查看对比',
  'shell.dblClickDiff': '双击查看差异',
  /** 列表拼接分隔符（文件行号、退出前警告项……） */
  'shell.listSep': '、',
  'shell.unknownError': '未知错误',
  /** 缩放提示（Ctrl+滚轮 / Ctrl+0）：界面文字 / 文件内容两套 */
  'shell.zoomTip': '缩放 {pct}%',
  'shell.zoomTipContent': '内容缩放 {pct}%',

  // ---- 顶栏：仓库信息 ----
  'shell.header.noRepo': '未选择仓库',

  // ---- 顶栏：GitHub 身份徽标（**只在不是自己名下的仓库出现**——自己的仓库是默认状态不占地方；
  //      点开「GitHub 仓库信息」）。自己仓库的身份/权限在那个弹窗里看 ----
  'shell.header.githubCollaborator': '协作者',
  'shell.header.githubRead': '只读',
  'shell.header.githubBlocked': '无法访问',
  'shell.header.githubTipCollaborator': '你是该仓库的协作者（{login}，有推送权限）',
  'shell.header.githubTipRead': '你对该仓库只有只读权限（{login}）',
  'shell.header.githubTipBlocked': '无法访问该仓库：不存在，或当前凭据没有权限',
  'shell.header.githubPrivateNote': '（私有仓库）',
  'shell.header.githubTipClick': ' · 点击查看仓库信息',

  // ---- 顶栏：任务面板的传输进度（阶段文案如实反映 git 在干什么；"检出文件""等待服务器"两段 git 完全静默）----
  // 措辞中性：同一行"统计对象"在推送时是本地、在克隆时是远端，写死"服务端"就是错的
  'shell.tasks.projectMigrate': '项目迁移 · {name}',
  'shell.tasks.phaseCounting': '正在统计对象…',
  'shell.tasks.phaseCompressing': '正在压缩对象…',
  'shell.tasks.phaseReceiving': '正在下载…',
  'shell.tasks.phaseUploading': '正在上传…',
  'shell.tasks.phaseWaiting': '正在等待服务器…',
  'shell.tasks.phaseResolving': '正在解包…',
  'shell.tasks.phaseCheckout': '正在检出文件…',
  'shell.tasks.phaseSwitch': '正在切换分支…',
  'shell.tasks.phaseArchive': '正在压缩 / 解压…',
  'shell.tasks.progressOf': '{done} / {total}',
  // 拉取没有总字节（git 不报），总量是估算，标「约」
  'shell.tasks.progressOfEst': '{done} / 约 {total}',
  'shell.tasks.progressSpeed': '{speed}/s',
  // 对象数：拉取进度条就是按对象个数画的
  'shell.tasks.progressObjects': '{done}/{total} 个对象',
  'shell.tasks.downloaded': '已下载 {done}',
  'shell.tasks.uploaded': '已上传 {done}',
  'shell.tasks.etaMin': '还需约 {n} 分钟',
  'shell.tasks.etaSec': '还需不到 1 分钟',

  // ---- 顶栏：网络状态灯 ----
  'shell.net.checking': '检测中…',
  'shell.net.ok': '远程网络正常',
  'shell.net.down': '远程网络断开',
  'shell.net.unstable': '远程网络不稳定（近期检测有成功有失败）',
  'shell.net.checkFailed': '检测请求失败',
  'shell.net.tipAgo': '最近检测 {n} 秒前',
  'shell.net.tipReason': '（{reason}）',
  'shell.net.tipClick': '点击立即检测',
  'shell.net.tipNoResult': '网络状态检测中…',

  // ---- 顶栏：工具栏按钮（TOOLS 注册表，render 时求值）----
  'shell.tool.conflicts': '解决冲突',
  'shell.tool.conflictsTitle': '解决冲突文件',
  'shell.tool.pull': '拉取',
  'shell.tool.pullTitle': '拉取远程更新（可取消）',
  'shell.tool.update': '更新',
  'shell.tool.updateTitle': '更新工作副本（svn update，可取消）',
  'shell.tool.push': '推送',
  'shell.tool.pushNothing': '没有待推送的提交（未推送数为 0）',
  'shell.tool.pushTitle': '推送 {n} 个未推送提交（含进度与认证引导）',
  'shell.tool.stash': 'Stash',
  'shell.tool.stashTitleCount': 'Stash 储藏（{n} 条）',
  'shell.tool.stashViewOnly': 'Stash 储藏（{n} 条；工作区无改动，可查看/恢复已有储藏）',
  'shell.tool.stashTitle': 'Stash 储藏',
  'shell.tool.stashDisabled': '工作区没有改动可储藏（先修改文件，储藏才有东西可收）',
  'shell.tool.branch': '分支',
  'shell.tool.branchTitle': '分支管理',
  'shell.tool.clean': '清理',
  'shell.tool.cleanSvnTitle': '清理工作副本的锁与中断残留（不删除任何文件）',
  'shell.tool.cleanConfirm': '执行 svn cleanup（清理中断操作遗留的锁）？',
  'shell.tool.cleanConfirmBtn': '执行',
  'shell.tool.cleanGitTitle': '清理未跟踪文件',
  'shell.tool.refreshTitle': '重新扫描本地状态（不联网）',
  'shell.tool.exit': '退出',
  'shell.tool.exitTitle': '关闭服务并退出应用（点击后需确认）',
  'shell.tool.leaveShared': '离开',
  'shell.tool.leaveSharedTitle': '结束共享访问并释放在线名额',
  'shell.tool.open': '打开项目',
  'shell.tool.create': '新建仓库',
  'shell.tool.get': '获取仓库',
  'shell.tool.tags': '标签',
  'shell.tool.terminal': '终端',
  'shell.tool.terminalTitle': '在仓库目录下执行 git / svn 命令（Ctrl+` 也可打开）。只支持非交互命令：不支持管道/重定向，需要 TTY 的命令请用系统终端',
  'shell.tool.font': '字体设置',
  'shell.tool.gitInfo': 'Git 信息与配置',
  // GitHub 新建仓库（⋯ 菜单；git 项目且 origin 尚未指向 github.com 才出现——与「GitHub 仓库信息」互补）
  'shell.tool.githubCreate': 'GitHub 新建仓库',
  'shell.tool.githubCreateTitle': '在当前 GitHub 账号下新建远程仓库，并把 origin 指向它',
  // GitHub 仓库信息（⋯ 菜单；origin 指向 github.com 的 git 项目才出现）
  'shell.tool.githubRepo': 'GitHub 仓库信息',
  'shell.tool.githubRepoTitle': '查看远程 GitHub 仓库信息（描述、Star、语言构成等）',
  'shell.tool.release': '发布',
  'shell.tool.releaseTitle': '查看发布历史与产物下载地址，或发布新版本',
  // GitHub 删除仓库（⋯ 菜单；与「GitHub 仓库信息」同条件显示）
  'shell.tool.githubDelete': 'GitHub 删除仓库',
  'shell.tool.githubDeleteTitle': '永久删除 origin 指向的 GitHub 远程仓库（不可恢复，需输入仓库名确认）',
  // Fork 到自己账号（⋯ 菜单；origin 是 github 且非本人账号的仓库才出现——贡献开源入口）
  'shell.tool.githubFork': 'Fork 到自己账号',
  'shell.tool.githubForkTitle': '把该仓库 Fork 到你的 GitHub 账号（给开源项目贡献代码前需要先 Fork）',
  'shell.tool.envCheck': '环境检测',
  'shell.tool.envCheckTitle': '查看 SVN / Git 的安装状态与版本；缺失时可一键安装',
  'shell.tool.svnInfo': 'SVN 信息',

  // ---- 后台任务（顶栏沙漏指示器：**仅运行中显示**，进行中列表 + 取消；完成结果归铃铛通知）----
  'shell.tasks.indicatorTip': '后台任务：{n} 个进行中（点击查看）',
  'shell.tasks.indicatorDoneTip': '已完成任务：{n} 个（点击查看）',
  'shell.tasks.running': '进行中',
  'shell.tasks.finished': '已完成',
  'shell.tasks.clearFinished': '清除已完成',
  'shell.tasks.totalTime': '总耗时 {time}',
  'shell.tasks.completedAt': '完成于 {time}',
  'shell.tasks.detail': '详情',
  'shell.tasks.expandSteps': '展开阶段',
  'shell.tasks.collapseSteps': '收起阶段',
  'shell.tasks.elapsed': '已用 {n} 秒',
  // —— 任务详情弹窗与检出进度 ——
  'shell.tasks.clickDetail': '点击查看任务详情',
  'shell.tasks.detailTitle': '任务详情',
  'shell.tasks.detailTask': '任务',
  'shell.tasks.detailStatus': '状态',
  'shell.tasks.detailRunning': '进行中 · 已用 {n} 秒',
  'shell.tasks.detailDone': '已完成',
  'shell.tasks.detailCancelled': '已取消',
  'shell.tasks.detailError': '失败',
  // ⚠ 错误详情（原文输出，可滚动）
  'shell.tasks.detailErrorDetail': '⚠ 错误详情（原文输出）',
  'shell.tasks.detailTarget': '目标',
  // 已检出 {n} 个文件 · {size}
  'shell.tasks.checkoutFiles': '已检出 {n} 个文件 · {size}',
  // 字节数还没扫到（检出早期）：只显示文件数，避免 "0.0 MB"
  'shell.tasks.checkoutFilesNoSize': '已检出 {n} 个文件',
  'shell.tasks.switchFiles': '已处理 {n} 个文件',
  // ---- 拉取前预扫描的更新清单（GitHub 远端；git 协议不提供文件名与单文件进度）----
  'shell.tasks.manifestSummary': '本次更新 {n} 个文件 · {size}',
  'shell.tasks.manifestTitle': '本次更新文件（{n} 个 · {size}）',
  'shell.tasks.manifestNote': '下载前预扫描：大小是文件未压缩大小，不等于传输字节；git 不提供单文件实时进度',
  'shell.tasks.manifestTruncated': '（仅显示前 {n} 条）',
  // 检出文件（共 {n} 个）
  'shell.tasks.detailFiles': '检出文件（共 {n} 个）',
  // （仅显示前 {m} 条）
  'shell.tasks.detailFilesMore': '（仅显示前 {m} 条）',
  // ⚠ svn 警告/错误（{n} 条）
  'shell.tasks.detailWarnings': '⚠ svn 警告/错误（{n} 条）',
  // 推送后台任务标题（顺序=项目名 · 分支名 · 操作——用户定稿；{repo} = 项目名、{branch} = 当前分支名）
  'shell.tasks.pushTitle': '{repo} · {branch} · 推送',
  'shell.tasks.pushBusy': '已有推送正在进行中，可在顶栏沙漏里查看或取消',
  // 更新后台任务标题（同推送顺序；右键子目录更新时由代码在标题后追加「 · 目录」）
  'shell.tasks.updateTitle': '{repo} · {branch} · 更新',
  'shell.tasks.updateBusy': '已有更新正在进行中，可在顶栏沙漏里查看或取消',
  // 侧栏 ⬇ 拉取任务的"操作"词（标题由代码拼：项目名 · 分支 · 拉取——同检出标题的拼接先例）
  'shell.tasks.pullAction': '拉取',
  // 分支操作任务标题（3 秒未完成自动转后台时显示在沙漏/通知里；{name}=分支名）
  'shell.tasks.branchCreate': '创建分支 · {name}',
  'shell.tasks.branchSwitch': '切换分支 · {name}',
  'shell.tasks.branchDelete': '删除分支 · {name}',
  'shell.tasks.branchMerge': '合并分支 · {name}',
  'shell.tasks.branchPush': '推送分支 · {name}',
  'shell.tasks.branchFetch': '获取远程更新',
  'shell.tasks.branchUpdate': '更新分支 · {name}',
  'shell.tasks.branchRemoteDelete': '删除远程分支 · {name}',
  // SVN 清理任务标题
  'shell.tasks.cleanupTitle': '{repo} · 清理',
  // 操作超过 3 秒自动转入后台时的提示（{title}=任务标题）
  'shell.tasks.backgrounded': '{title} 已转入后台运行，完成后会通知您',
  // 任务通知（铃铛：有通知才显示，点开查看 / 逐条关闭，全关掉即消失）
  'shell.notify.tip': '任务通知（点击查看）',
  'shell.notify.removeTip': '关闭这条通知',
  // 通知行悬浮提示（消息两行截断后，点行弹窗看完整内容）
  'shell.notify.detail': '详情',
  'shell.notify.detailTip': '点击查看详情',
  // 失败任务的「重试」：用同一组参数把这次任务再跑一遍
  'shell.notify.retry': '重试',
  'shell.notify.retryTip': '用原来的参数重新执行这次任务',
  // 发布失败通知的「查看日志」：打开该次 GitHub Actions 运行页面
  'shell.notify.viewLog': '查看日志',

  // ---- 顶栏：工具栏拖拽定制（分隔符 / ⋯ 菜单 / 恢复默认）----
  'shell.toolbar.sep': '分隔符',
  'shell.toolbar.sepTitle': '按住拖动：移动分隔位置 / 拖到 ⋯ 删除',
  'shell.toolbar.sepInsertTitle': '按住拖到工具栏任意位置插入分隔线；已插入的分隔符也可拖动/拖到 ⋯ 删除',
  'shell.toolbar.sepHint': '按住「分隔符」拖到工具栏即可插入',
  'shell.toolbar.reset': '恢复默认布局',
  'shell.toolbar.resetTitle': '重置工具栏布局（按钮重新按默认顺序显示）',
  'shell.toolbar.resetDone': '已恢复默认布局',
  'shell.toolbar.moreTitle': '更多操作（可把常用按钮拖入此菜单，或从这里拖回工具栏）',

  // ---- 顶栏：系统应用菜单集成（AppImage 方式才有）----
  'shell.appMenu.install': '安装到系统应用菜单…',
  'shell.appMenu.uninstall': '卸载系统应用菜单',
  'shell.appMenu.installTitle': '生成系统应用菜单条目（.desktop + 图标），之后可从系统左上角菜单直接启动本工具（可卸载）',
  'shell.appMenu.uninstallTitle': '撤销集成：删除系统应用菜单里本工具条目（.desktop 与图标）',

  // ---- 主题名（THEMES 的 nameKey；显示在侧边栏圆点与主题气泡 chip 上）----
  'shell.theme.light': '浅白',
  'shell.theme.warm': '暖白',
  'shell.theme.cool': '冷白',
  'shell.theme.lavender': '淡紫',
  'shell.theme.mint': '薄荷',
  'shell.theme.rose': '玫瑰',
  'shell.theme.cream': '米黄',
  'shell.theme.sky': '天青',
  'shell.theme.matcha': '抹茶',
  'shell.theme.lotus': '藕荷',
  'shell.theme.mist': '雾灰',
  'shell.theme.night': '暗夜',
  'shell.theme.deepsea': '深海',
  'shell.theme.forest': '墨林',
  'shell.theme.violet': '夜紫',
  'shell.theme.charcoal': '炭棕',

  // ---- 关于弹窗 ----
  'shell.about.title': '关于',
  'shell.about.menuTitle': '版本号与构建日期',
  'shell.about.tagline': 'SVN / Git 双引擎图形化版本管理工具',
  'shell.about.version': '版本：',
  'shell.about.versionFailed': '（读取失败）',
  'shell.about.buildDate': '构建日期：',
  'shell.about.buildDateMissing': '（未生成，npm run build 后更新）',
  'shell.about.author': '作者：',
  'shell.about.repository': 'GitHub 仓库',
  'shell.about.dirty': '构建时工作区有未提交的改动（这个包不对应任何一次提交）',
  'shell.about.updateLabel': '更新：',
  'shell.about.updateReading': '读取中…',
  'shell.about.updateIdle': '尚未检查',
  'shell.about.updateCheck': '检查更新',
  'shell.about.updateChecking': '正在检查…',
  'shell.about.updateCheckingBtn': '检查中…',
  'shell.about.updateConnecting': '正在连接…',
  'shell.about.updateLatest': '已是最新版本',
  'shell.about.updateAvailable': '发现新版本 v{version}',
  'shell.about.updateNotes': '发布日志：',
  'shell.about.updateDownloading': '正在下载 {percent}%',
  'shell.about.updateDownloaded': '新版本已下载，重启后生效',
  'shell.about.updateDownloadedNode': '新版本已下载，点「立即重启」安装并重启服务',
  'shell.about.updateError': '更新失败：{msg}',
  'shell.about.updateRetry': '重试',
  'shell.about.updateDownload': '立即更新',
  'shell.about.updateInstall': '立即重启',
  'shell.about.updateReleasePage': '查看发布页',
  'shell.about.updatePortable': '免安装版不能自动替换，请到发布页下载新版',
  'shell.about.updateUnpacked': '当前不是 AppImage 运行方式，无法自动替换',
  'shell.about.updateBrowser': '当前以浏览器方式启动，请在窗口版中检查更新',
  'shell.about.updateNode': '当前 Node 运行方式不提供在线升级（只有发行包支持）',
  'shell.about.updateSource': '源码运行不提供在线升级',
  'shell.about.updateUnsupported': '当前运行方式不支持在线升级',
  'shell.about.updateNotDownloaded': '新版本还没下载完',
  'shell.about.updateReadOnly': '安装目录不可写，无法自动更新；请把包放到可写目录后重试',
  'shell.about.updateProxy': '下载加速',
  'shell.about.updateProxyPlaceholder': 'https://gh-proxy.com/',
  'shell.about.updateProxyRisk': '更新包会经过第三方服务器；公开仓库一般没问题。检查更新失败时会自动尝试直连 GitHub。',

  // ---- 退出应用（确认框 + 退出后的提示页）----
  'shell.exit.title': '退出应用',
  'shell.exit.btn': '退出应用',
  'shell.exit.lead': '将关闭本地服务并退出应用（页面将无法访问）。',
  'shell.exit.changed': '{n} 个未提交的修改',
  'shell.exit.changedUntracked': '（含 {n} 个未跟踪）',
  'shell.exit.unpushed': '{n} 个提交未推送到远程',
  'shell.exit.warnLine': '\n⚠ 当前有 {list}。',
  'shell.exit.confirmQ': '确认退出应用？',
  'shell.exit.pageDone': '✅ 服务已退出',
  'shell.exit.pageHint': '本地服务已关闭，此页面已无法使用，请手动关闭本标签页',
  'shell.exit.fail': '退出失败: {msg}',

  // ---- 侧边栏：导航与相对时间 ----
  'shell.nav.history': '历史',
  'shell.sidebarResize': '拖动调整侧栏宽度（双击恢复默认）',
  'shell.sidebarHideHint': '松开隐藏侧栏',
  'shell.sidebarExpand': '展开侧栏',
  'shell.nav.files': '文件夹',
  'shell.time.justNow': '刚刚',
  'shell.time.minutesAgo': '{n} 分钟前',
  'shell.time.today': '今天 {time}',
  'shell.time.yesterday': '昨天 {time}',
  'shell.time.daysAgo': '{n} 天前',
  // GitHub 信息弹窗的"最近推送"相对时间用（最近项目只用得到 天 一档）
  'shell.time.hoursAgo': '{n} 小时前',
  'shell.time.monthsAgo': '{n} 个月前',
  'shell.time.yearsAgo': '{n} 年前',
  'shell.theme.more': '更多主题 · 自定义配色',

  // ---- 侧边栏：最近项目 ----
  'shell.recent.title': '最近项目',
  'shell.recent.invalid': '{path}（打不开，目录已删除或不是工作副本）',
  'shell.recent.tipRemark': '备注：{remark}',
  'shell.recent.tipCurrent': '（当前操作的项目）',
  'shell.recent.tipFav': '（常用项目）',
  'shell.recent.tipClick': '点击打开 · 右键设常用/备注/删除',
  // ---- 最近项目仪表盘（状态短行 + 悬浮明细）----
  'shell.recent.tipBranch': '当前分支：{b}',
  'shell.recent.tipSvnLoc': '工作副本位置：{b}',
  'shell.recent.tipAhead': '未推送：{n} 个提交',
  // 待拉取（基于本地记录的远端状态——上次拉取/获取之后别人的新推送；不联网实时查）
  'shell.recent.tipBehind': '待拉取：{n} 个提交（基于上次获取）',
  // 待拉取（当前项目：preflight 远程实时检查的结果）
  'shell.recent.tipBehindLive': '待拉取：{n} 个提交（远程检查）',
  // 远程检查失败（网络不通 / 凭据问题）：如实标注，别让人以为"没有远程更新"
  'shell.recent.remoteFailed': '远程检查失败（网络或凭据问题）',
  // 点 ⬇ 徽标就地更新该项目
  'shell.recent.pullTip': '点击更新该项目（拉取远程新提交）',
  // 拒绝就地更新（脏工作区）：避免在没打开的项目里拉出合并冲突
  'shell.recent.pullDirty': '该项目有未提交的改动，请先打开处理',
  // 有本地改动但预检发现与服务器更新有交集：这些文件更新会冲突
  'shell.recent.pullOverlap': '这些文件本地有改动、服务器也有更新，更新会冲突，请先打开项目处理：{list}',
  'shell.recent.tipChanged': '未提交：{n} 个文件',
  'shell.recent.tipUntracked': '未跟踪：{n} 个文件',
  'shell.recent.tipConflict': '冲突：{n} 个文件',
  'shell.recent.probeUnavailable': '状态不可用（目录不存在或已不是工作副本）',
  // 状态行显隐开关（「最近项目」标题右侧的眼睛）
  'shell.recent.hideStatus': '隐藏状态信息',
  'shell.recent.showStatus': '显示状态信息',
  'shell.recent.favStar': '常用项目（启动时优先打开）',
  'shell.recent.removeInvalid': '该项目已打不开，点击从最近项目中移除',
  'shell.recent.removeAria': '移除 {path}',
  'shell.recent.moreTitle': '还有 {n} 个最近项目',
  'shell.recent.moreDots': '…（{n} 条）',
  'shell.recent.setFav': '设为常用',
  'shell.recent.unsetFav': '取消常用',
  'shell.recent.remark': '备注',
  'shell.recent.editRemark': '编辑备注',
  'shell.recent.openOther': '打开其它项目（选择目录）',
  'shell.recent.open': '＋ 打开项目',

  // ---- 仓库打开 / 新建引导 ----
  'shell.repo.notWC': '「{path}」不是工作副本（目录可能已被删除或改名）。已打开它所属的仓库：{root}',
  'shell.repo.openFailed': '打开失败：未识别为仓库',
  'shell.repo.opened': '已打开仓库: {root}',
  'shell.repo.createOpenFailed': '创建完成，但打开失败: {msg}',
  'shell.repo.fetchOpenFailed': '获取完成，但打开失败: {msg}',
  'shell.onboard.svn': '✅ 已创建并打开 SVN 仓库：版本库 {repo}（存储），工作副本 {wc}（已打开，日常操作都在这里）。下一步：在文件列表右键「添加到版本库」→「提交」。',
  'shell.onboard.git': '✅ 已创建 Git 仓库并打开：{root}。下一步：添加文件到版本库 → 提交 → 推送。',

  // ---- 短操作进行中提示（OP_BUSY_KEY，值只存 key）----
  'shell.busy.add': '正在添加到版本库…',
  'shell.busy.commit': '正在提交…',
  'shell.busy.update': '正在更新…',
  'shell.busy.revert': '正在还原…',
  'shell.busy.delete': '正在删除…',
  'shell.busy.fsDelete': '正在移到回收站…',
  'shell.busy.push': '正在推送…',
  'shell.busy.move': '正在重命名…',
  'shell.busy.fsMove': '正在重命名磁盘文件…',

  // ---- 操作失败 / 提交结果 ----
  'shell.op.failed': '操作失败',
  'shell.commit.failed': '提交失败',
  'shell.commit.failMsg': '提交失败: {msg}',
  'shell.commit.aheadLead': '被他人领先提交（{n} 项）：',

  // ---- 还原确认（fallback 三分支）----
  'shell.revert.cancelAddTitle': '取消添加确认',
  'shell.revert.undoDeleteTitle': '撤销删除确认',
  'shell.revert.title': '还原确认',
  'shell.revert.lead': '将',
  'shell.revert.cancelAddBold': '取消添加到版本库',
  'shell.revert.undoDeleteBold': '撤销删除',
  /** 中文冒号 / 英文按语序为空 —— 半角/全角标点差异的占位 */
  'shell.revert.sep': '：',
  'shell.revert.cancelAddTail': ' 变回未版本化（?），磁盘文件保留。确认？',
  'shell.revert.undoDeleteTail': ' 回到版本库内容。确认？',
  'shell.revert.discardLead': '将放弃对 ',
  'shell.revert.discardTail': ' 的本地修改，不可恢复。确认还原？',
  'shell.revert.selectedCount': '选择的 {n} 项',

  // ---- 提交勾选弹窗（app.tsx 的提示）----
  'shell.commitSelect.noChangedWithUnversioned': '当前目录下没有已版本化的变更；有 {n} 个未版本化文件（?），需先右键「添加到版本库」才能提交',
  'shell.commitSelect.onlyExternals': '当前目录下只有外部引用（{n} 个，链环图标）——它里面是另一个仓库路径的内容，请到那个目录提交',
  'shell.commitSelect.noChanges': '当前目录下没有变更文件',
  'shell.commitSelect.nestedWc': '该目录下有独立工作副本（{dirs}），其内部修改请进入对应目录提交',
  'shell.commitSelect.readFailed': '读取变更失败: {msg}',

  // ---- 移到回收站 / 从版本库移除（确认框）----
  'shell.fsDelete.title': '移到回收站',
  'shell.fsDelete.confirm': '移到回收站',
  'shell.fsDelete.lead': '将把',
  'shell.fsDelete.bold': '移到系统回收站',
  'shell.fsDelete.tail': ' {n} 项（不在版本库中的文件）。',
  'shell.fsDelete.warn': '可从回收站恢复，确认移入？',
  // ---- 回收站不可用 → 二次确认直接删除（fs-delete 返回 trashUnavailable 时）----
  'shell.fsDelete.noTrash.title': '系统回收站不可用',
  'shell.fsDelete.noTrash.body': '系统回收站命令不可用，{n} 项未能移入回收站。是否直接从磁盘删除？',
  'shell.fsDelete.noTrash.reason': '原因：{msg}',
  'shell.fsDelete.noTrash.warn': '此操作不可恢复！',
  'shell.fsDelete.noTrash.confirm': '直接删除',
  'shell.remove.title': '从版本库移除',
  'shell.remove.confirm': '从版本库移除',
  'shell.remove.lead': '将',
  'shell.remove.bold': '从版本库移除',
  'shell.remove.tail': ' {n} 项（',
  'shell.remove.bold2': '磁盘文件不受影响',
  'shell.remove.tail2': '；提交后从版本库删除）。',
  'shell.remove.note': '· 提交前可右键「还原」取消移除；版本库历史保留',

  // ---- 提交前安全检查（行冲突 / 远程更新）----
  'shell.commitCheck.incompleteTitle': '⚠ 冲突检查未完成',
  'shell.commitCheck.incLead': '提交前的冲突检查',
  'shell.commitCheck.incBold': '未能完成',
  'shell.commitCheck.incMid': '（{msg}）。本次提交将',
  'shell.commitCheck.incBold2': '不经过行级冲突拦截',
  'shell.commitCheck.incTail': '：',
  'shell.commitCheck.incWarn': '若服务器上有他人修改与你的修改冲突，提交可能失败或覆盖对方修改。请先更新后再提交。',
  'shell.commitCheck.submitAnyway': '仍然提交',
  'shell.commitCheck.clashTitle': '⚠ 存在行冲突，禁止提交',
  'shell.commitCheck.clashLeadA': '以下文件与服务器版本存在',
  'shell.commitCheck.clashLeadBold': '行冲突',
  'shell.commitCheck.clashLeadB': '，请先手动处理后再提交：',
  'shell.commitCheck.clashRow': '⚠ {path}：{lines} 冲突',
  'shell.commitCheck.fileStart': '文件开头',
  'shell.commitCheck.line': '第 {n} 行',
  'shell.commitCheck.stepsLead': '处理步骤：',
  'shell.commitCheck.step1': '1. 点「查看对比」确认对方改了哪里、你改了哪里',
  'shell.commitCheck.step2Lead': '2. ',
  'shell.commitCheck.step2Bold': '先备份你的修改',
  'shell.commitCheck.step2Tail': '（复制内容保存到本地）',
  'shell.commitCheck.step3': '3. 删除该文件，再点「更新」获取服务器最新版本',
  'shell.commitCheck.step4': '4. 按冲突位置手动合并两边内容 → 重新提交',
  'shell.commitCheck.serverNewTitle': '⚠ 服务器有新版本',
  'shell.commitCheck.serverNewA': '服务器有 ',
  'shell.commitCheck.serverNewB': ' 个新提交，以下 ',
  'shell.commitCheck.serverNewC': ' 个待提交文件服务器也有新版本，',
  'shell.commitCheck.serverNewBold': '可能冲突',
  'shell.commitCheck.serverNewD': '（双击查看差异）：',
  'shell.commitCheck.continueSubmit': '继续提交',
  'shell.commitCheck.updateFirst': '先更新',

  // ---- 二进制文件 ----
  'shell.diff.binary': '二进制文件，不支持文本对比',

  // ---- 远程更新提示条 ----
  'shell.remote.riskBold': '有 {n} 个文件你和对方改了同一处，更新时会冲突',
  'shell.remote.riskSuffixA': '（远程 {n} 个新提交',
  'shell.remote.riskSuffixB': ' · 共 {n} 个文件）',
  'shell.remote.newA': '🔔 远程有 ',
  'shell.remote.newB': ' 个新提交 · 共 ',
  'shell.remote.newC': ' 个文件',
  'shell.remote.titleA': '远程有 {n} 个新提交',
  'shell.remote.titleB': ' · 共 {n} 个文件',
  'shell.remote.lockedSuffix': ' · {n} 个文件被他人锁定',
  'shell.remote.noFiles': '（无法获取文件列表）',

  // ---- 环境缺失横幅 ----
  'shell.env.missingBoth': '⚠ 未检测到 SVN 和 Git，无法操作任何版本库',
  'shell.env.missingSvn': '⚠ 未检测到 SVN，无法操作 SVN 仓库（使用 Git 不受影响）',
  'shell.env.missingGit': '⚠ 未检测到 Git，无法操作 Git 仓库（使用 SVN 不受影响）',
  'shell.env.guide': '查看指引',

  // ---- 提交勾选弹窗的二次确认（modal-host）----
  'shell.commit.confirmTitle': '提交确认',
  'shell.commit.confirmMsgA': '确认提交以下 ',
  'shell.commit.confirmMsgB': ' 个文件？',
  'shell.commit.confirmStaged': '其中 {n} 个只提交选中的部分改动',
  'shell.commit.confirmBtn': '确认提交',
  'shell.commit.backBtn': '返回修改',

  // ---- 远程访问：应用所在环境的资源状态（顶栏）----
  'shell.sysStats.cpu': 'CPU {p}%',
  'shell.sysStats.mem': '内存 {p}%',
  'shell.sysStats.memWithSize': '内存 {p}%（{used} / {total}）',
  'shell.sysStats.tipCpu': 'CPU {cores} 核',
  'shell.sysStats.tipModel': '型号 {model}',
  'shell.sysStats.tipLoad': '负载 {a} / {b} / {c}',
  'shell.sysStats.tipMem': '内存 {used} / {total}',
  'shell.sysStats.noteWsl': 'WSL 虚拟机（上限由 .wslconfig 配置）',
  'shell.sysStats.noteHost': '资源上限由系统分配',
  'shell.sysStats.netTipRate': '网络 ↓ {rx} ↑ {tx}',
  'shell.sysStats.netTipTotal': '网络累计 ↓ {rx} · ↑ {tx}',
  'shell.sysStats.netTipIface': '{name} ↓ {rx} ↑ {tx}',
  // ---- 进程排行（顶栏资源浮层，只读）----
  'shell.processes.openTip': '点击查看进程排行',
  'shell.processes.title': '进程排行',
  'shell.processes.note': '应用所在环境 · 2 秒刷新',
  'shell.processes.colProcess': '进程',
  'shell.processes.colCpu': 'CPU（单核）',
  'shell.processes.colMemory': '内存',
  'shell.processes.colElapsed': '运行',
  'shell.processes.cpuTip': '单核百分比：100% 表示占满一个核心',
  'shell.processes.cpuValue': '{p}% · 占满 {cores} 个核（整机约 {total}%）',
  'shell.processes.loading': '正在采样…',
  'shell.processes.failed': '读取失败，稍后自动重试',
  'shell.processes.empty': '暂无进程数据',
  'shell.processes.unsupported': '当前平台暂不支持进程明细（仅 Linux / WSL）',
  'shell.processes.fromTerminal': '本应用终端',
  'shell.processes.user': '用户 {user}',
  'shell.processes.cwd': '目录 {cwd}',
  // ---- CPU 高负载提醒（所有在线人员）----
  'shell.sysLoad.banner': '⚠ 当前 CPU 占用 {p}%，处于高负载状态；构建、终端等操作可能变慢',
  'shell.sysLoad.bannerWith': '⚠ 当前 CPU 占用 {p}%，主要是 {name}（PID {pid}）；构建、终端等操作可能变慢',
} as const;
