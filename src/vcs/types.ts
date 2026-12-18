/** VCS 统一类型定义 */

/** 仓库类型：svn / git；'dir' = 文件夹项目（普通目录当项目打开，没有版本控制）。
 *  dir 由 vcs/folder.ts 的 FolderVcs 承接：版本控制操作统一返回"不是版本库"。 */
export type RepoType = 'svn' | 'git' | 'dir';

export interface RepoInfo {
  type: RepoType;
  /** 工作副本/仓库根目录绝对路径 */
  root: string;
  /** 当前浏览的绝对路径 */
  cwd: string;
  /** 仓库 URL（svn 为版本库 URL，git 为 remote origin） */
  url?: string;
  /** svn: 当前所在版本的 revision；git: 当前分支 */
  revOrBranch?: string;
}

/** 状态条目（svn status / git status 统一化） */
export interface FileStatus {
  /** 相对仓库根的路径 */
  path: string;
  /** 仅重命名（code='R'）有值：**从哪个路径移过来的**。
   *  提交时原路径的删除记录必须一起带上，否则一次提交只提交得了新增那半
   *  （见 git.ts 的 withRenameOrigins）；前端也用它提示"从哪移来的"。 */
  origPath?: string;
  /** 主状态码：M A D ? ! C R X I U ~（svn 语义为主，git 映射） */
  code: string;
  /** git porcelain 两列原文，svn 下为空 */
  porcelain?: string;
  /** git: 第二列工作区状态码 */
  wcCode?: string;
  /** svn: 该条目被工作副本锁定（wc-status@wc-locked）——常见于上次操作被中断 */
  locked?: boolean;
  /** svn: 工作副本不完整（item=incomplete）——上次操作中途失败，需 svn cleanup 修复 */
  incomplete?: boolean;
  /** svn: 树冲突（tree-conflicted="true"）——本地添加/修改 与 服务器删除/移动 相撞 */
  treeConflicted?: boolean;
  /** svn: 树冲突条目的来源（从哪个版本复制来的）——来自 status --xml 的 commit 节点，无需另跑 log */
  copyFrom?: { rev: string; author: string; date: string };
  isDir: boolean;
  absPath: string;
}

/** 提交/版本记录 */
export interface LogEntry {
  /** svn: r123；git: 短 hash abc1234 */
  rev: string;
  author: string;
  date: string;
  msg: string;
  /** 变更文件（svn: svn log -v；git: --name-status）。
   *  kind：svn 的 <path kind="dir"> 能列出目录项（整目录新增/删除），界面据此走"目录还原"；
   *  git 只列文件，恒为 file/undefined */
  changed: { action: string; path: string; kind?: 'file' | 'dir' }[];
  /** 是否为合并提交（git 多父；svn 恒无）。合并提交自身无文件变更（changed 恒为空），
   *  改动都记在两侧的提交上 —— 界面据此显示「合并」而不是「0 文件」 */
  isMerge?: boolean;
  /** 是否为根提交（无父提交；仅 git 可能）。历史详情弹窗据此用空树作为"前一版本" */
  isRoot?: boolean;
}

/** 还原前预检结果：目标版本 vs 当前工作区。
 *  - 文件：added/removed 是"还原后会新增/删除的行数"（相对当前工作区）
 *  - 目录：files 是"还原后会修改/找回/删除的文件数"
 *  - 二进制文件无法逐行比较，只给 binary=true */
export interface RestorePreview {
  kind: 'file' | 'dir';
  /** 完全一致：还原不会产生任何变化 */
  same: boolean;
  /** 文件当前在工作区里缺失（磁盘上没有）：还原会把它找回；此时没有右栏可对比 */
  missing?: boolean;
  binary?: boolean;
  added?: number;
  removed?: number;
  files?: { modify: number; restore: number; remove: number };
}

export interface DiffResult {
  ok: boolean;
  output: string;
  error?: string;
}

export interface VcsResult {
  ok: boolean;
  message: string;
  stderr?: string;
  /** 结构化错误分类：AUTH=认证失败（服务层据 code 透传 authError,不再靠正则匹配中文文案）；
   *  NO_IDENTITY=git 身份未配置（user.name/email 缺失，commit 被 git 拒绝）——前端据此弹「设置身份」窗，
   *  而不是把 git 的原始报错糊给用户 */
  code?: 'AUTH' | 'ABORTED' | 'NO_CHANGES' | 'NO_IDENTITY' | 'TIMEOUT';
  /** 该远程地址会被全局 insteadOf 改写成 SSH（HTTPS 令牌不生效）：前端据此明确提示并给一键关闭 */
  sshRewrite?: { insteadOf: string; base: string };
  /** SSH 身份与仓库 owner 不一致（Permission to owner/repo denied to user）：前端提示切换密钥/加协作者 */
  sshIdentityMismatch?: { repo: string; user: string };
  /** 命令输出的警告行（如 svn W205011 外部定义失败），原样保留，便于界面展示 */
  warnings?: string[];
}

/** 保存 SVN 凭据前的验证结果：skipped=无需验证（用户名留空/本地仓库视为可保存）；
 *  code 区分认证/权限/代理/网络，前端据此决定「阻止保存」还是「确认后可保存」 */
export interface CredentialVerifyResult {
  ok: boolean;
  skipped?: boolean;
  code?: 'AUTH' | 'AUTHZ' | 'PROXY' | 'NET';
  message?: string;
}

// 状态码说明（i18n，取值时按当前语言算）定义收敛于 src/shared/types.ts（前后端单一来源）
export { CODE_DESC } from '../shared/types.js';

/** 忽略预案（svn）：这条「加入忽略」最终会写成什么——供弹窗在确认前如实展示，避免「填了 A 却写入 B」 */
export interface IgnorePlan {
  /** 规则写进哪个目录（相对仓库根，'' 表示仓库根） */
  target: string;
  /** 建议的规则内容（弹窗预填，用户可改写；svn 表达不了子路径时是退化成的那一段目录名） */
  rule: string;
  /** 因 svn 忽略规则不能带路径而退化成「忽略整段」（如忽略 dist/bundle.js → 忽略整个 dist） */
  degraded: boolean;
}

/** SVN 仓库布局探测：标准布局 trunk/branches/tags 目录是否存在 */
export interface SvnLayout {
  trunk: boolean;
  branches: boolean;
  tags: boolean;
}

/** 合回主干预检：源工作副本、主干对应路径、本地主干工作副本状态 */
export interface MainlinePlan {
  sourceUrl: string;
  /** 由 copyfrom 推断的主干对应 URL（如 trunk/src）；null=无法推断 */
  mainlineUrl: string | null;
  mainlineRelative?: string;
  targetDir: string;
  /** 推荐的目标工作副本目录（目标目录缺失时前端预填） */
  suggestion: string;
  targetState: 'missing' | 'not-wc' | 'wrong-url' | 'dirty' | 'ready';
  targetUrl?: string;
  error?: string;
}

/** preflight 返回：git/svn 字段略有差异（ahead/lockedByOthers），统一可选化 */
export interface PreflightResult {
  remoteHasUpdate: boolean;
  behind: number;
  ahead?: number;
  /** 行级冲突风险文件（与 BASE 的行冲突） */
  conflictRisk: string[];
  /** svn: 被他人锁定的文件 */
  lockedByOthers?: string[];
  updatedFiles: string[];
  remoteLogs: LogEntry[];
  /** 当前分支在远端不存在（首次推送会在远端创建它）；svn 不返回 */
  newBranch?: boolean;
  /** svn: 远程检查失败（status -u 失败且拿不到可用输出）；behind/updatedFiles 为降级空值，
   *  不代表“没有更新”——auth=未登录/凭据/权限问题，network=连接失败。调用方据此提示 */
  remoteCheckFailed?: 'auth' | 'network';
}

/** branchList 返回：svn 多 layout 字段 */
export interface BranchListResult {
  current: string;
  /** svn：当前工作副本在项目布局中的位置（trunk/branches/tags/其他） */
  currentKind?: 'trunk' | 'branch' | 'tag' | 'other';
  /** svn：当前工作副本 URL 与识别出的项目根 URL（项目迁移弹窗展示来源/目标用） */
  currentUrl?: string;
  projectRoot?: string;
  /** svn：版本库根 URL（命令预览把完整 URL 简写成 ^/…） */
  reposRootUrl?: string;
  /** svn：由 copyfrom 推断出的主干对应 URL（如 tags/SCA_HB → trunk/src）与相对路径 */
  mainlineUrl?: string;
  mainlineRelative?: string;
  /** svn：主干来源仍在后台追溯（列表已返回；查到后前端重拉补齐 trunk 行） */
  mainlinePending?: boolean;
  /** 分支时间信息仍在后台查询（列表已返回；查到后前端重拉补齐悬浮提示） */
  timesPending?: boolean;
  branches: {
    name: string;
    remote: boolean;
    /** git：本地分支相对上游的领先提交数（无 upstream 时缺省）——分支列表 ↑N 徽标 */
    ahead?: number;
    /** git：本地分支相对上游的落后提交数（无 upstream 时缺省）——分支列表 ↓N 徽标 */
    behind?: number;
    /** git：上游分支名（如 origin/main；无 upstream 时缺省）——徽标悬浮提示里说清和谁比 */
    upstream?: string;
    /** 分支创建时间（svn：copy 提交时间；git：本地分支 reflog 最早记录，远程分支无） */
    createdAt?: string;
    /** 创建人（svn 有；git 无） */
    createdBy?: string;
    /** 分支内最后一次提交的时间 / 作者 / 版本标识（svn rNNN、git 短 sha） */
    lastCommitAt?: string;
    lastCommitBy?: string;
    lastCommitRef?: string;
  }[];
  layout?: SvnLayout;
}

/** 删除分支前的风险信息（svn 专有；git 不实现）。弹窗据此提示"删掉会丢什么" */
export interface BranchDeleteCheck {
  /** 分支的完整 URL */
  url?: string;
  /** 最后一次提交：版本号 / 作者 / 时间（ISO） */
  lastRev?: string;
  lastAuthor?: string;
  lastDate?: string;
  /** 该分支还有多少版本没合并到当前分支；null/缺省 = 无法判断（不在 trunk/branches、无 mergeinfo、查询失败） */
  unmerged?: number | null;
  /** 未合并统计的对照分支名（当前所在主干/分支），null 时前端不展示 */
  compareWith?: string;
  /** 当前保存的 SVN 账号：有值时前端才提供"验证密码"选项（匿名访问无法用此方式确认） */
  username?: string;
  /** 传了 password 时的验证结果：true=服务器认可；false=失败，原因在 error */
  passwordOk?: boolean;
  error?: string;
}

/** 单条提交摘要（远程 URL 的最后一次提交；SVN 标签详情补提交信息用） */
export interface CommitSummary {
  rev: string;
  /** 提交信息第一行 */
  subject: string;
  author?: string;
  date?: string;
}

/** Git 工作树（git worktree list --porcelain） */
export interface WorktreeInfo {
  path: string;
  head: string;
  /** 分支短名（detached 时为空） */
  branch?: string;
  detached: boolean;
  bare: boolean;
  /** 主工作树（当前仓库根） */
  main: boolean;
  /** 当前打开的工作副本（可能本身就是一个 worktree；不能移除自己） */
  current: boolean;
  /** 目录已不存在，只剩记录 */
  prunable: boolean;
  /** 锁定原因（git worktree lock） */
  locked?: string;
}

/** Git 标签详情（tagListDetailed）：
 *  hash/subject/author/date 描述**标签指向的提交**（最后提交）；
 *  tagAuthor/tagDate 描述附注标签自身的创建者/创建时间（轻量标签为空）；
 *  source = 克隆来源（origin；无 origin 时本地仓库路径）。 */
export interface TagDetail {
  name: string;
  hash: string;
  /** 提交信息第一行 */
  subject?: string;
  /** 提交作者 */
  author?: string;
  /** 提交时间（author date，与 git log 默认显示一致） */
  date?: string;
  /** 附注标签：打标签的人 */
  tagAuthor?: string;
  /** 附注标签：打标签的时间 */
  tagDate?: string;
  /** 附注标签的说明正文（git tag -a -m 写进去的那段，通常就是发布说明）；轻量标签没有，为 undefined */
  message?: string;
  source: string;
  /** 来源是本地路径（仓库没有 origin） */
  localSource: boolean;
}

/** 统一 VCS 操作接口：公共方法两实现均实现（必选），平台独有能力可选——server 层按 repo.type 分支或 ?. 调用。 */
export interface Vcs {
  status(pathRel?: string): Promise<FileStatus[]>;
  /** 浅状态：只查目标目录直接子项（svn status -N），供目录轮询用；git 无此能力，调用方回退 status */
  statusShallow?(pathRel?: string): Promise<FileStatus[]>;
  /** 某个路径所属工作副本的根（不在任何工作副本里 → null）。
   *  用于识别"嵌套/独立检出的工作副本"：返回它自己的根，而不是父工作副本根。 */
  wcRootOf?(absPath: string): Promise<string | null>;
  /** 在指定工作副本根下查状态（嵌套工作副本用；父 WC 的 status 不会进入别人的工作副本）。
   *  返回的 path 相对 rootAbs；shallow=true 只列直接子项。 */
  statusAt?(rootAbs: string, pathRel?: string, shallow?: boolean, signal?: AbortSignal): Promise<FileStatus[]>;
  /** 是否已判定为超大工作副本（svn 专有：降级为浅扫描后为 true，调用方据此按目录查询、隐藏聚合角标） */
  isHugeWc?(): boolean;
  /** 分页拉取：offset=跳过前 N 条（git --skip）；afterRev=从该版本之后继续拉（svn -r rev-1:1，0=从头）。limit<=0=全量 */
  log(limit?: number, pathRel?: string, offset?: number, afterRev?: string): Promise<LogEntry[]>;
  /** 提交总数（轻量探测：git rev-list --count 秒级精确；svn 上限 601 条探测——exact=false 表示超过上限未测全）
   *  供历史视图"已加载/总数"显示与"更多"档位决策 */
  logTotal?(pathRel?: string): Promise<{ count: number; exact: boolean }>;
  diff(a?: string, b?: string, pathRel?: string): Promise<DiffResult>;
  ls(dir: string): Promise<{ name: string; isDir: boolean }[]>;
  add(relPaths: string[]): Promise<VcsResult>;
  /** 提交。stagedOnly：已在 hunk 弹窗里部分暂存过的文件，提交时跳过整文件 add（否则会覆盖用户选中的块） */
  commit(relPaths: string[], msg: string, stagedOnly?: string[]): Promise<VcsResult>;
  /** 保存 SVN 凭据前验证（账号密码 + 读取权限）；git 不实现。
   *  用户名留空/本地仓库时返回 skipped=true（视为可保存） */
  verifyCredential?(username: string, password: string, trustServerCert?: boolean): Promise<CredentialVerifyResult>;
  restoreMissing(): Promise<string[]>;
  revert(relPaths: string[]): Promise<VcsResult>;
  /** 还原前预检：目标版本与当前工作区差多少（只读，不改文件）。
   *  same=true 表示内容已完全一致，界面据此拦下无意义的还原。 */
  restorePreview?(relPath: string, rev: string): Promise<VcsResult & { preview?: RestorePreview }>;
  /** 还原到指定历史版本（只改工作区，可再提交）：
   *  - 文件：git checkout REV -- path；svn cat -r REV 字节写回
   *  - 目录：git checkout REV -- dir + 删除该版本之后新增的文件；svn 反向合并（revert -R 后 merge）
   *  conflicts：目录还原可能产生冲突（svn），由界面提示并交给冲突视图处理 */
  restoreToRev?(relPath: string, rev: string): Promise<VcsResult & { conflicts?: string[] }>;
  remove(relPaths: string[]): Promise<VcsResult>;
  /** 仅从版本库移除（磁盘保留：git rm --cached / svn delete --keep-local） */
  removeKeep(relPaths: string[]): Promise<VcsResult>;
  /** 重命名/移动（git mv / svn move，本地调度，提交后生效） */
  move(from: string, to: string): Promise<VcsResult>;
  /** 远程预检。pathRel：只检查该子项目范围（大工作副本按子项目打开时避免全仓库扫描） */
  preflight(pathRel?: string): Promise<PreflightResult>;
  /** 失效 preflight 缓存（svn 有 60s 缓存；更新/拉取等改变工作副本基准的操作后调用——
   *  否则紧接着的重查会命中旧 behind，"更新完成 ⬇/横条消失"滞后最多 1 分钟）。git 无缓存不实现 */
  invalidatePreflight?(): void;
  branchList(): Promise<BranchListResult>;
  switchCheck(branch: string): Promise<{ changed: number; tracked: number; untracked: number; conflicts: string[] }>;
  /** 合并预检：
   *  git：switchCheck 文件级交集（工作区脏必拒）+ lineConflicts（merge-tree 三方试算：两边已提交改动重叠、提交后再合并仍冲突的文件）
   *  svn：改动统计 + outdated 检测（WC 落后标记，null=无法检测）；pathRel 限定只检查该目录/文件
   *  svn 无 lineConflicts（返回不带该字段） */
  mergeCheck?(branch: string, pathRel?: string): Promise<{
    changed: number;
    tracked: number;
    untracked: number;
    conflicts: string[];
    lineConflicts?: string[];
    outdated?: { wcRev: string; headRev: string } | null;
  }>;
  /** 创建分支（git 可选基点 base：git branch <名> [基点]；svn：base='current' 从当前工作副本目录复制，
   *  缺省从项目根 trunk 复制）。
   *  signal：取消/转后台（前端断开 → 后端杀掉在跑的子进程） */
  branchCreate(name: string, base?: string, signal?: AbortSignal, message?: string): Promise<VcsResult>;
  branchSwitch(name: string, signal?: AbortSignal, chan?: string): Promise<VcsResult>;
  /** 切换前的结构差异摘要（svn / git）：目标分支相对当前版本的新增/删除/更新数，
   *  以及会被本地未跟踪文件挡住的路径（obstructed）、目标删除目录里的未跟踪文件。
   *  失败返回全 0。 */
  switchPlan?(branch: string): Promise<{
    added: number;
    deleted: number;
    modified: number;
    obstructed: string[];
    /** 目标分支会删除的目录/文件里存在的本地未跟踪文件（SVN 切换会产生树冲突） */
    untrackedInDeleted: string[];
  }>;
  branchDelete(name: string, force?: boolean, signal?: AbortSignal, password?: string, message?: string, username?: string): Promise<VcsResult>;
  /** 删除分支前的风险信息（svn 专有：最后提交 + 未合并版本数）；git 不实现。
   *  传 password/username 时顺带向服务器验证该账号（弹窗内即时提示错误，不用等删除请求） */
  branchDeleteCheck?(name: string, password?: string, username?: string): Promise<BranchDeleteCheck>;
  /** 合并分支（svn 可选 pathRel：只合并分支下某个目录/文件；空=整树）。
   *  signal：取消/转后台（前端断开 → 后端杀掉在跑的子进程） */
  merge(name: string, pathRel?: string, signal?: AbortSignal): Promise<VcsResult>;
  /** 中止进行中的合并（git 独有：merge --abort；svn 无对应物） */
  mergeAbort?(): Promise<VcsResult>;
  /** 推送指定本地分支到远程（git 独有；首次推送自动 git push -u origin <名字> 建立上游） */
  branchPush?(name: string, signal?: AbortSignal): Promise<VcsResult & { authType?: 'github' | 'server' | 'ssh' }>;
  /** 获取远程更新（git 独有）：git fetch --all --prune——只更新远程跟踪引用/分支列表，
   *  不改工作区、不改本地分支。分支管理「获取远程」按钮用。 */
  fetchRemote?(signal?: AbortSignal): Promise<VcsResult>;
  /** 快进更新指定本地分支到上游（git 独有）：当前分支 fetch + merge --ff-only；
   *  非当前分支 fetch origin <名>:<名>。ahead>0（分叉）时应由调用方拦截，后端仍由 git 拒绝非快进。 */
  branchUpdate?(name: string, ahead: number, behind: number, signal?: AbortSignal): Promise<VcsResult>;
  /** 删除远程分支（git push --delete，name 为 origin/xxx 形式；最终仅在 reflog/push 后可恢复）。svn 无本地/远程之分，不实现 */
  branchRemoteDelete?(name: string, signal?: AbortSignal): Promise<VcsResult & { authType?: 'github' | 'server' | 'ssh' }>;
  tagList(): Promise<string[]>;
  /** git：标签详情（短哈希/创建者/时间/克隆来源）；svn 不实现（详情由 /api/repo-list 补） */
  tagListDetailed?(): Promise<TagDetail[]>;
  /** SVN：tags/ 目录的完整 URL（标签检出用）；无法确定时 undefined。git 不实现 */
  tagsBaseUrl?(): Promise<string | undefined>;
  /** SVN：远程 URL 的最后一次提交（标签详情补提交信息用）；失败返回 null。git 不实现 */
  remoteLogOne?(url: string): Promise<CommitSummary | null>;
  /** 某分支的最后一次提交（分支检出详情用）；失败返回 null。svn/git 都实现 */
  branchLogOne?(name: string): Promise<CommitSummary | null>;
  /** git：工作树列表（worktree list --porcelain）；svn 不实现 */
  worktreeList?(): Promise<WorktreeInfo[]>;
  /** git：移除工作树（目录与记录一起删）；force 跳过未提交改动检查 */
  worktreeRemove?(path: string, force?: boolean): Promise<VcsResult>;
  /** git：清理已失效的工作树记录（目录已被手动删除） */
  worktreePrune?(): Promise<VcsResult>;
  tagCreate(name: string, message?: string, rev?: string): Promise<VcsResult>;
  tagDelete(name: string): Promise<VcsResult>;
  blame(pathRel: string): Promise<{ rev: string; author: string; date: string; line: number; text: string }[]>;

  // ---- git 独有（server 层仅在 repo.type === 'git' 时调用）----
  branch?(): Promise<string>;
  remote?(): Promise<string>;
  gitInfo?(): Promise<{ branch: string; remote: string; upstream: string; lastCommit: { hash: string; author: string; date: string; msg: string } | null }>;
  setRemote?(url: string): Promise<VcsResult>;
  /** 当前 git 身份（user.name/user.email 的有效值）+ 设在哪一级：repo=仅本仓库 / global=全局 / ''=未配置 */
  identity?(): Promise<{ name: string; email: string; scope: 'repo' | 'global' | '' }>;
  /** 写 git 身份：scope=global 写用户级配置（--global，所有仓库生效），repo 只写本仓库 .git/config */
  setIdentity?(name: string, email: string, scope: 'repo' | 'global'): Promise<VcsResult>;
  unpushed?(): Promise<string[]>;
  unpushedCount?(): Promise<number>;
  unpushedLog?(): Promise<LogEntry[]>;
  /** 读取提交完整说明（标题+正文，%B）：「修改注释」弹窗回显完整内容（列表接口只带 %s 标题） */
  commitMessage?(rev: string): Promise<string>;
  /** 已在暂存区里的文件（提交弹窗恢复「部分暂存」标记用） */
  stagedFiles?(): Promise<string[]>;
  /** 读取文件的逐块差异（-U1）：hunk 级部分提交用 */
  diffHunks?(pathRel: string): Promise<import('./hunks.js').ParsedDiff>;
  /** 把选中的块应用到暂存区（expectBlob：弹窗打开时的内容指纹，不一致则拒绝） */
  stageHunks?(pathRel: string, hunkIndices: number[], expectBlob?: string): Promise<VcsResult>;
  /** 批量读取提交完整说明（rev 前 7 位 → 说明）：提交列表悬浮提示用 */
  commitMessages?(revs: string[]): Promise<Record<string, string>>;
  amend?(message: string): Promise<VcsResult>;
  reword?(hash: string, message: string): Promise<VcsResult>;
  resetSoft?(): Promise<VcsResult>;
  diffStaged?(pathRel?: string): Promise<DiffResult>;
  show?(rev: string, pathRel?: string): Promise<DiffResult>;
  cat?(pathRel: string): Promise<DiffResult>;
  /** chan：进度通道（`pull:<仓库根/目录>`）。侧栏可同时对多个项目拉取，共用 'pull' 会串进度与清单 */
  pull?(signal?: AbortSignal, chan?: string): Promise<VcsResult & { files?: { path: string; status: string; code: string }[] }>;
  push?(signal?: AbortSignal): Promise<VcsResult & { authType?: 'github' | 'server' | 'ssh' }>;
  stashList?(): Promise<{ index: number; label: string }[]>;
  stashFiles?(index: number): Promise<{ path: string; code: string }[]>;
  stashPush?(message?: string, paths?: string[]): Promise<VcsResult>;
  stashPop?(index: number): Promise<VcsResult>;
  stashDrop?(index: number): Promise<VcsResult>;
  cleanList?(): Promise<string[]>;
  clean?(paths?: string[]): Promise<VcsResult>;
  ignoreAdd?(pattern: string): Promise<VcsResult>;
  remoteList?(): Promise<{ name: string; url: string }[]>;
  remoteAdd?(name: string, url: string): Promise<VcsResult>;
  remoteRemove?(name: string): Promise<VcsResult>;

  // ---- svn 独有 ----
  info?(): Promise<{ url?: string; revision?: string; relUrl?: string }>;
  layout?(): Promise<SvnLayout>;
  /** 项目迁移：把当前工作副本独立成长期开发线（devline）或独立项目（project）。
   *  仅 SVN 实现；switchAfter=迁移后把当前工作副本切到新路径；
   *  trunkSubPath=project 模式下内容放到 trunk 的子目录（空=trunk 根）；extraDirs=trunk 下额外建的空目录 */
  projectMigrate?(
    mode: 'devline' | 'project',
    name: string,
    switchAfter?: boolean,
    signal?: AbortSignal,
    trunkSubPath?: string,
    extraDirs?: string[],
    /** 阶段进度通道（前端生成，轮询 /api/transfer-progress） */
    chan?: string,
  ): Promise<VcsResult & { targetUrl?: string }>;
  /** 合回主干预检：识别主干对应路径 + 目标工作副本状态（missing/not-wc/wrong-url/dirty/ready）。
   *  pathRel 非空时同时校验目标工作副本里的该目录/文件存在 */
  mergeMainlineCheck?(targetDir: string, pathRel?: string): Promise<MainlinePlan>;
  /** 合回主干：在主干工作副本（targetDir，缺失时自动检出）上执行 svn merge <当前源 URL>。
   *  pathRel 非空时只合并该目录/文件。有冲突时不提交并返回 conflicts；autoCommit=true 且无冲突时自动提交。 */
  mergeMainline?(targetDir: string, autoCommit?: boolean, pathRel?: string, signal?: AbortSignal): Promise<VcsResult & { targetDir?: string; conflicts?: string[]; committed?: boolean }>;
  diffUrl?(a: string, b: string, url: string): Promise<DiffResult>;
  catRev?(rev: string, pathRel: string): Promise<DiffResult>;
  /** 指定版本的变更文件（pathRel 限定在某个目录/文件下）；「下载此版本（改动文件）」用 */
  changedAtRevision?(rev: string, pathRel?: string): Promise<{ action: string; path: string }[]>;
  /** 指定版本的文件内容（原始字节，二进制安全）；该版本里不存在时 ok=false */
  fileAtRevision?(rev: string, pathRel: string): Promise<{ ok: boolean; buf?: Buffer; message?: string }>;
  update?(pathRel?: string, signal?: AbortSignal): Promise<VcsResult & { files?: { path: string; status: string; code: string }[] }>;
  selfLockedFiles?(pathRel?: string): Promise<string[]>;
  cleanup?(signal?: AbortSignal): Promise<VcsResult>;
  resolve?(pathRel: string, accept: string): Promise<VcsResult>;
  propSetIgnore?(pathRel: string, pattern: string): Promise<VcsResult>;
  /** 忽略预案：规则最终写到哪个目录、内容是什么（弹窗确认前展示，避免「填了 A 却写入 B」） */
  ignorePlan?(pathRel: string): Promise<IgnorePlan>;
  lock?(pathRel: string, force?: boolean): Promise<VcsResult>;
  unlock?(pathRel: string, force?: boolean): Promise<VcsResult>;
}
