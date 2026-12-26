/** 中文语言包 · 服务端（HTTP 路由返回给界面的消息）。
 *
 *  这些消息经 `api.ts` 直接透传到界面（`data.error` / `result.message`），
 *  所以**必须跟界面同语言** —— 否则会出现「按钮变英文、一点击弹中文报错」。
 *  语言由主进程的 `setLang` 决定（见 `routes/config.ts` 的 `/api/lang`）。
 *
 *  ⚠️ 源码里以下中文**故意没搬**（是给程序看的，不是文案），已逐行标 `// i18n-ignore`：
 *   - `routes/util.ts` 的 `isAuthError()` 正则（`/认证失败|E170001|Authentication failed/i`）——解析错误文本
 *   - `server/index.ts` 的 `isAuthFail()` 正则 —— 解析 git 输出
 *   - `server/index.ts` 里 `svn mkdir -m '创建标准布局…'` 的提交信息 —— 传给命令、写入版本库的数据
 *   - `routes/util.ts` 的 `TOO_LARGE_PLACEHOLDER` —— 双重身份：既是显示占位符，又是
 *     「写入守卫」的字面量比较标记（翻译会因语言切换产生不一致，破坏守卫）
 */
export const srv = {
  // ---- 语言（原有）----
  'srv.lang.invalid': '语言不受支持',
  // 服务端日志：当前项目路径下检测不到工作副本（瞬时路径问题/项目失效）
  'srv.noRepoDetect': '未检测到当前项目的工作副本（当前项目路径：{dir}）',
  // GitHub 接口异常（未覆盖的状态码）
  'srv.githubHttpError': 'GitHub 接口返回异常（HTTP {status}）',
  // 初始化仓库（git add / commit）失败时的兜底文案
  'srv.cloneGitAddFailed': '初始化仓库时 git add 失败',
  'srv.cloneGitCommitFailed': '初始化仓库时 git commit 失败',

  // ---- 通用（多路由复用）----
  'srv.unknownAction': '未知操作',
  'srv.unknownRepoType': '未知仓库类型',
  'srv.invalidParams': '参数不合法',
  'srv.incompleteParams': '参数不完整',
  'srv.missingPath': '缺少路径',
  'srv.badLineCondition': '行数条件无效（应为 ≥ / > / < 一个正整数）',
  // ---- SVN 仓库浏览（repobrowse）----
  'srv.badRepoUrl': '仓库地址无效（仅支持 svn / http(s) / file）',
  'srv.repoFileTooBig': '文件太大（超过 2MB），请用「下载到…」查看',
  // 目标已存在：{path}（未覆盖）
  'srv.repoSaveExists': '目标已存在：{path}（未覆盖）',
  // 仓库浏览右键检出：目标目录挡住检出（已有别人的东西，不能动）
  'srv.coTargetExists': '目标目录已存在且非空：{path}',
  'srv.worktreeNoRepo': '无法确定当前工作副本路径，不能创建 worktree',
  'srv.pathEmpty': '路径为空',
  'srv.mdFilter': 'Markdown 文件',
  'srv.noStatsDirs': '未指定统计目录（请勾选目录，或选择「整个项目」）',
  'srv.saveTargetIsDir': '目标是一个目录，不能写入：{path}',
  'srv.samePath': '新旧路径相同',
  'srv.notGitRepo': '非 Git 仓库',
  'srv.gitOnly': '仅 Git 仓库支持',
  'srv.svnOnly': '仅 SVN 仓库支持',
  'srv.fileNotFound': '文件不存在',
  'srv.dirSizeNotDir': '只能统计目录的大小',
  'srv.fileNotFoundAt': '文件不存在: {path}',
  'srv.unsupportedOp': '当前仓库不支持该操作',
  // 本地打包：找不到打包脚本 / 同一仓库已有打包任务在跑
  'srv.folderImportBadName': '文件夹名无效',
  'srv.folderImportDirInvalid': '导入目录无效或不存在',
  'srv.localBuildNotFound': '未找到打包脚本（支持 deploy/build.sh、build.sh 或对应的 .bat/.cmd）',
  'srv.localBuildRunning': '已有打包任务在运行，请等待完成或取消',
  'srv.localBuildScriptOutside': '打包脚本必须在当前仓库内',
  'srv.localBuildScriptMissing': '打包脚本不存在或不是普通文件',
  'srv.localBuildScriptExtension': '打包脚本扩展名不受支持（Linux 用 .sh，Windows 用 .bat/.cmd）',
  'srv.pathOutOfBounds': '路径越界',
  'srv.outOfScope': '超出工作副本范围',
  'srv.pathOutOfWc': '路径超出工作副本范围: {path}',
  'srv.unknown': '未知',
  'srv.rootDir': '根目录',

  // ---- 仓库创建 / 克隆（server/index.ts）----
  'srv.crossSiteRejected': '拒绝跨站请求',
  'srv.missingDirOrName': '缺少目录或名称',
  'srv.fillDirPath': '请填写目录路径',
  'srv.cloneTimeout': '获取超时（超过 {min} 分钟），已停止',
  'srv.cloneCancelled': '已取消获取',
  'srv.clonedTo': '已克隆到 {path}',
  'srv.remnantCleaned': '（已清理上次中断残留的目录）',
  'srv.cloneFailed': '克隆失败',
  'srv.cloneFailedReason': '克隆失败：{reason}',
  'srv.initedRepo': '已初始化仓库 {path}',
  'srv.initCommitFailed': '（仓库已创建，但提交现有文件失败：{msg}）',
  'srv.gitInitFailed': 'git init 失败',
  'srv.svnCheckedOut': '已检出 SVN 工作副本 {path}（已加入最近项目）',
  'srv.svnCheckedOutExternals': '已检出 SVN 工作副本 {path}（已加入最近项目；外部引用处理失败，见详情警告）',
  'srv.svnCheckoutFailed': 'svn checkout 失败',
  'srv.svnadminFailed': 'svnadmin create 失败',
  'srv.layoutCreateFailed': '标准布局创建失败: {msg}',
  'srv.stdLayoutTrunk': '（标准布局，工作副本检出 trunk）',
  'srv.stdLayout': '（标准布局）',
  'srv.createdSvnRepo': '已创建 SVN 仓库 {path}{layout}（工作副本 {wc}）',
  'srv.createdSvnRepoWcFailed': '已创建 SVN 仓库 {path}{layout}（工作副本检出失败: {msg}）',
  'srv.portInUse': '端口 {port} 被占用，改用随机端口',

  // ---- 配置（config / git-auth / lang / git-config）----
  'srv.saveConfigFailed': '保存配置失败: {msg}',
  'srv.gitAuthEmpty': '用户名和密码不能为空',
  'srv.gitAuthSaved': '推送认证已保存',
  'srv.gitSshKeySaved': 'SSH 私钥路径已保存',
  'srv.gitSshKeySavedWithTerminal': 'SSH 私钥已保存，并已写入 ~/.ssh/config',
  'srv.gitSshKeyNoPath': '请先填写 SSH 私钥路径，再开启「终端 git 也使用此私钥」',
  'srv.gitSshKeySyncFailed': '写入 ~/.ssh/config 失败：{msg}',
  'srv.gitGithubSshOn': 'GitHub 地址自动走 SSH 已开启',
  'srv.gitGithubSshOff': 'GitHub 地址自动走 SSH 已关闭',
  'srv.gitGithubSshFailed': '写入全局 git 配置失败：{msg}',
  'srv.gitDownloadProxyBadPrefix': '加速地址必须以 http:// 或 https:// 开头',
  'srv.releaseGitOnly': '仅 Git 项目支持一键发版',
  'srv.releaseUnsupported': '当前项目没有 deploy/release.mjs，不支持一键发版',
  'srv.releaseBadLevel': '版本级别无效（只能是 patch / minor / major）',
  'srv.releaseBadNote': '发布说明不能为空，不能换行，且不超过 200 字',
  'srv.releaseNoGithub': '远程地址不是 GitHub，无法查询 CI 状态',
  'srv.releaseBadTag': '版本标签格式无效',
  'srv.releaseBadRoot': '项目路径无效（只接受当前项目或最近项目）',
  'srv.releaseBadGuide': '未知的指南',
  'srv.releaseGuideMissing': '指南文件不存在，请重新安装应用或从 GitHub 获取',
  'srv.gitSshKeyInvalid': 'SSH 私钥路径不能包含换行或引号',
  'srv.gitSshKeyNotFound': '找不到私钥文件：{path}',
  'srv.remoteUrlEmpty': '远程地址不能为空',
  'srv.identityNameEmpty': '姓名不能为空',
  'srv.identityEmailEmpty': '邮箱不能为空',

  // ---- 分支 / 标签 / Stash（branch.ts）----
  'srv.missingBranch': '缺少分支名',
  'srv.deleteConfirmMismatch': '分支名确认不一致，未删除',
  'srv.missingName': '缺少名称',
  'srv.missingRev': '缺少 rev 参数',
  'srv.mergeAbortUnsupported': '当前仓库不支持中止合并',
  'srv.remoteBranchName': '需远程分支名（origin/名字）',
  'srv.trunkNoDelete': '主干分支不能删除（团队稳定版本，防止误删）',
  'srv.branchPushUnsupported': '当前仓库类型不支持分支推送',
  'srv.messageRequired': '注释不能为空',
  'srv.svnNoStash': 'SVN 不支持 Stash 功能',

  // ---- 冲突解决（conflicts.ts）----
  'srv.notInConflict': '{path} 当前不是冲突状态，无法采用本地/对方',
  'srv.takeFailed': '取用失败',
  'srv.resolved': '已解决: {path}（{how}）',
  'srv.takeOurs': '采用本地',
  'srv.takeTheirs': '采用对方',
  'srv.manualEdit': '手动编辑',

  // ---- 操作（ops.ts）----
  'srv.pullUnsupported': '当前仓库不支持拉取',
  'srv.updateUnsupported': '当前仓库不支持更新',
  'srv.restoredMissing': '{msg}；已恢复 {n} 个缺失文件',
  'srv.fsDeleted': '已移到回收站 {n} 项',
  'srv.trashUnavailable': '系统回收站不可用，{n} 项未能移入回收站',
  'srv.fsPurged': '已从磁盘删除 {n} 项（不可恢复）',
  'srv.purgeFailed': '从磁盘删除失败: {msg}',
  'srv.binaryNoEdit': '二进制文件不支持文本编辑',
  'srv.fileGone': '文件不存在（可能已被删除或移走）',
  'srv.savedFile': '已保存 {path}',
  'srv.folder': '文件夹',
  'srv.file': '文件',
  'srv.nameEmpty': '{what}名为空',
  'srv.nameHasSep': '{what}名不能含路径分隔符',
  'srv.nameExists': '已存在同名文件或文件夹：{name}',
  'srv.created': '已新建{what}: {rel}',
  'srv.targetExists': '目标已存在',
  'srv.fsRenamed': '已重命名 {from} → {to}（磁盘，不影响版本库）',
  'srv.renameFailed': '重命名失败: {msg}',
  'srv.svnIgnorePlanOnly': '仅 SVN 需要忽略预案',

  // ---- 忽略规则（ops.ts）----
  'srv.gitIgnoreWhere.gitignore': '仓库 .gitignore',
  'srv.gitIgnoreWhere.global': '全局忽略（~/.gitignore_global）',
  'srv.removeRuleFailed': '删除失败',
  'srv.ruleRemovedAt': '已删除规则: {pattern}（{where}）',
  'srv.ruleNotFound': '未找到规则: {pattern}',
  'srv.ruleRemoved': '已删除规则: {pattern}',
  'srv.unignoredAppended': '已取消忽略: {path}（追加否定到 {where}）',
  'srv.unignoreRuleNotFound': '未找到忽略 {path} 的规则（该文件当前未被任何档忽略）',
  'srv.unignoreRuleNotFoundGlobal': '未找到忽略 {path} 的规则（可能来自全局 ignore，请手动处理）',
  'srv.unignoreFailed': '取消忽略失败',
  'srv.unignoredSvn': '已取消忽略: 删除 {dir} 的规则「{rule}」，同目录匹配该规则的文件将变为未版本化',
  'srv.ignoreRuleRequired': '请填写忽略规则',
  'srv.unknownIgnoreTarget': '未知忽略去向',
  'srv.globalIgnoreUnconfigured': '全局忽略未配置，请先点击「加入忽略 → 全局」重新尝试（将自动配置 core.excludesFile）',
  'srv.ignoreAdded': '已加入忽略: {pattern}（{where}）',
  'srv.ignoreRestored': '规则已存在,已恢复忽略生效: {pattern}（{where}）',

  // ---- 浏览（browse.ts）----
  'srv.readDirFailed': '无法读取目录: {msg}',
  // 浏览目录时路径不存在（打开项目里打错路径等）
  'srv.dirNotFound': '目录不存在：{path}',
  'srv.binaryNoDiff': '二进制文件（{path}），不支持文本对比',
  'srv.notInWcNoDiff': '该文件不在当前工作副本中，无法查看差异：{path}',
  'srv.diffNotExist': '(不存在的)',
  'srv.diffRevision': '(版本 {rev})',
  'srv.headLabel': 'HEAD（原版）',
  'srv.baseLabel': 'BASE（原版）',
  'srv.worktreeLabel': '工作区（当前）',
  'srv.truncatedLarge': '…（文件过大已截断）',
  'srv.readFailed': '读取失败',
  'srv.readFailedDetail': '读取失败：{msg}',
  'srv.imageOnly': '仅支持图片文件',
  'srv.mediaOnly': '仅支持音视频文件',
  'srv.imageTooLarge': '图片过大（超过 50MB），无法预览',
  'srv.fileTooLarge': '文件过大（超过 50MB），无法打开',

  // ---- 文本写入守卫（util.ts）----
  'srv.refuseReplacementChar': '内容含无法解码的替换字符（�）——写入会把乱码固化进文件，已拒绝保存。请先「还原」该文件再重试',
  'srv.refuseTooLarge': '文件超过 {mb}MB，未读取全文——写入会把占位提示固化进文件，已拒绝保存。请用外部程序打开',
  'srv.refuseUnencodable': '该文件编码为 {enc}，保存内容含其无法表示的字符（{msg}），已拒绝写入',

  // ---- 终端（terminal.ts）----
  'srv.emptyCommand': '命令为空',
  'srv.terminalInputGone': '命令已经结束，输入没有发送',
  'srv.terminalLogGone': '日志文件不存在或已被清理',
  // ---- 压缩 / 解压 ----
  'srv.archiveBadName': '压缩文件名不合法',
  'srv.archiveExists': '同名压缩包已存在：{name}',
  'srv.archiveEmpty': '没有可压缩的文件',
  'srv.archiveTooMany': '文件数太多，请用系统工具处理',
  'srv.archiveTooLarge': '内容太大，请用系统工具处理',
  'srv.archiveUnsupported': '不支持的压缩格式（支持 zip / tar / tar.gz / tgz）',
  'srv.archiveConflict': '目标已存在 {n} 个同名条目，已取消解压',
  'srv.archiveUnsafe': '压缩包包含不安全的路径，已拒绝',
  'srv.archiveNoDest': '解压目标目录不存在',
  'srv.archiveFailed': '压缩失败：{msg}',
  'srv.archiveExtractFailed': '解压失败：{msg}',
  'srv.archiveCanceled': '已取消',
  'srv.invalidCwd': '执行目录无效（不存在或超出仓库范围）',

  // ---- 上传 / 复制（upload.ts）----
  'srv.uploadSkipped': '已跳过（同名文件已存在）',
  'srv.copySkipped': '已跳过（同名已存在）',
  'srv.writeFailed': '写入失败: {msg}',
  'srv.uploadTargetIsDir': '目标位置是同名目录，不能上传同名文件（请改名或先删除目录）',
  'srv.uploaded': '已上传',
  'srv.srcInvalid': '源路径无效或不存在',
  'srv.srcDstConflict': '源与目标位置冲突',
  'srv.copyFailed': '复制失败: {msg}',
  'srv.copied': '已复制',

  // ---- 宿主 / 环境（host.ts）----
  'srv.appImageOnly': '仅 AppImage 运行方式支持；源码运行请用 scripts/install-appimage.sh',
  'srv.unknownError': '未知错误',
  'srv.noRemote': '未配置远程',
  'srv.netAuthFailToken': '已连通（认证失败，需检查令牌）',
  'srv.netAuthFailAccount': '已连通（认证失败，请检查账号）',
  'srv.connectFailed': '连接失败',
  // 获取仓库前的认证预检失败：凭据/权限问题（会引导到账号输入框）
  'srv.verifyAuthFailed': '账号或密码错误，或该账号没有此仓库的访问权限',
  // 预检时地址不可达/服务器错误（弹认证框没用）
  'srv.verifyConnectFailed': '连接失败：请检查仓库地址与网络',
  'srv.noRepoUrl': '未配置仓库 URL',

  // ---- 模块索引（module-index.ts）----
  'srv.noRepoOpen': '未打开仓库',
  'srv.parseFailedFull': '解析失败：md 文件不存在或不在仓库内，或未找到「路径 ← 描述」条目',
  'srv.parseFailed': '解析失败：md 文件不存在或不在仓库内',
  'srv.scopeDirInvalid': '作用目录非法',
  'srv.scopeDirOutOfBounds': '作用目录越界',

  // ---- 最近项目 / 打开（recent.ts）----
  'srv.notWc': '{dir} 不是 SVN/Git 工作副本',

  // ---- 分块暂存 / 工作副本（stage.ts / wc.ts）----
  'srv.missingPathParam': '缺少 path 参数',
  // 该版本里没有这个文件（通常是该提交里把它删了）
  'srv.fileNotFoundAtRev': '提交 {rev} 里没有这个文件（可能已被删除）',
  // 目录下载：该提交在该目录下没有可下载的文件（只有删除）
  'srv.noFilesAtRev': '该提交在此目录下没有可下载的文件（可能只有删除）',
  'srv.repoTypeUnsupported': '当前仓库类型不支持',

  // ---- GitHub 仓库信息 / 新建仓库（github.ts）/ 打开外链（host.ts）----
  'srv.githubGitOnly': '仅 Git 仓库支持',
  'srv.githubNotGithub': '当前仓库的远程地址不是 GitHub',
  'srv.githubNotFound': '仓库不存在或无权访问',
  'srv.githubNotFoundAnon': '仓库不存在、或为私有（未配置凭据，无法读取私有仓库）',
  'srv.githubRateLimited': 'GitHub 接口访问受限（匿名限流，稍后再试）',
  'srv.githubBadToken': 'GitHub 凭据无效或已过期（401 Bad credentials）。请重新生成 Token 并在「Git 信息与配置」中更新',
  'srv.githubRateLimitedAuth': 'GitHub 接口限流（Token 配额），稍后再试',
  'srv.githubTimeout': '请求 GitHub 超时（{sec} 秒）',
  'srv.githubCleanupNeedToken': '批量清理需要先配置 GitHub 凭据（Token）',
  // ---- GitHub 删除仓库 ----
  'srv.githubDeleteConfirmMismatch': '确认的仓库名不匹配（需输入 {name}）',
  'srv.githubDeleteNeedToken': '删除仓库需当场提供 Token（请在弹窗中填写）——不复用已保存凭据',
  'srv.githubDeleteForbidden': 'Token 权限不足：删除仓库需要 delete_repo 权限（classic）或 Administration 写权限（fine-grained），本次未执行删除',
  'srv.githubDeleteNotFound': '仓库不存在或无权访问（可能已被删除）',
  'srv.githubDeleteFailed': '删除仓库失败：{msg}',
  // ---- GitHub Fork ----
  'srv.githubForkNeedAuth': '未配置 GitHub 凭据——无法 Fork（请先在「Git 信息与配置」填写 Token）',
  'srv.githubForkIsOwn': '这是你自己账号下的仓库，无需 Fork',
  'srv.githubForkBadToken': 'GitHub Token 无效或已过期',
  'srv.githubForkForbidden': '无法 Fork：Token 权限不足或仓库不可访问（公开仓库需 repo / public_repo 权限）',
  'srv.githubForkFailed': 'Fork 失败：{msg}',
  // ---- GitHub 新建仓库 ----
  'srv.githubCreateNoName': '请填写仓库名',
  'srv.githubCreateNameInvalid': '仓库名不合法：不能只由 - / . 组成',
  'srv.githubCreateNoAuth': '未配置 GitHub 凭据——请先在弹窗中填写用户名和 Token',
  'srv.githubCreateBadToken': 'GitHub Token 无效或已过期，请重新填写',
  'srv.githubCreateForbidden': 'Token 权限不足：创建仓库需勾选 repo / public_repo（classic）或 Repository creation + Administration 写权限（fine-grained）',
  'srv.githubCreateRateLimited': 'GitHub 接口限流（Token 配额用尽），稍后再试',
  'srv.githubCreateExists': 'GitHub 上已存在同名仓库 {name}——换个名字，或用「获取仓库」克隆它',
  'srv.githubCreateBadName': '仓库名不合法：{msg}',
  'srv.githubCreateFailed': '创建仓库失败：{msg}',
  'srv.githubMyReposNoAuth': '未配置 GitHub 凭据——请先在「Git 信息与配置」里填写用户名和 Token',
  'srv.githubMyReposBadToken': 'GitHub Token 无效或已过期，请重新填写',
  'srv.githubMyReposFailed': '获取仓库列表失败：{msg}',
  'srv.orphanRecovered': '已清理上次退出遗留的获取进程与半截目录：{path}',
  'srv.portTakenOver': '端口 {port} 被本工具的旧实例占用——已关掉旧实例并接管该端口',
  'srv.badUrl': '仅支持 http/https 链接',
  'srv.practiceParentRequired': '请选择父目录',
  'srv.practiceParentMissing': '父目录不存在：{dir}',
  'srv.practiceParentNotDir': '不是目录：{dir}',
  'srv.practiceParentNotWritable': '父目录不可写：{dir}',
  'srv.practiceNoUniqueDir': '无法创建唯一目录（同名过多）',
  'srv.practiceStepFailed': '生成失败（{step}）：{msg}',
  'srv.practiceCancelled': '创建练习仓库已取消',
  'srv.practiceCreated': '练习仓库已创建：{dir}',
  'srv.practiceFailed': '创建练习仓库失败',
  'srv.migrateImported': '已导入 {n} 个项目',
  'srv.projectGitAuthSaved': '项目 Git 凭据已保存',
  'srv.projectGitAuthCleared': '已恢复使用全局凭据',
  'srv.projectGitAuthNeedPassword': '首次设置需要填写令牌',
  'srv.sshKeyExists': '密钥文件已存在：{path}（重新生成请先删除它）',
  'srv.sshKeyNoKeygen': '未找到 ssh-keygen（请先安装 Git for Windows 或 openssh-client）',
  'srv.sshKeyGenFailed': '生成 SSH 密钥失败：{msg}',
  'srv.sshKeyGenerated': 'SSH 密钥已生成',
  'srv.sshKeyGeneratedTermFailed': 'SSH 密钥已生成，但写入终端 SSH 配置失败：{msg}',
  'srv.githubSshKeyInvalid': '公钥格式不正确',
  'srv.githubSshKeyNoAuth': '未配置 GitHub 凭据——请先在「账户配置」里填写用户名和 Token',
  'srv.githubSshKeyBadToken': 'GitHub Token 无效或已过期，请重新填写',
  'srv.githubSshKeyNoPerm': '当前 Token 没有添加 SSH 密钥的权限：classic Token 需要 write:public_key 权限，fine-grained Token 需要 Git SSH keys 写权限；可用「复制公钥」手动添加',
  'srv.githubSshKeyFailed': '添加 SSH 公钥失败：{msg}',
  // ---- 修改权限（/api/chmod）----
  'srv.chmodUnsupported': '当前平台不支持修改文件权限（仅 Linux/WSL）',
  'srv.chmodBadMode': '权限值不合法（应为 000–777）',
  'srv.chmodSymlink': '不支持修改符号链接的权限',
  'srv.chmodNeedPassword': '该文件属于其他用户（如 root），需要 sudo 密码才能修改权限',
  'srv.chmodWrongPassword': 'sudo 密码错误，请重试',
  'srv.chmodNoSudo': '当前用户没有 sudo 权限，无法修改该文件的权限',
  'srv.chmodTimeout': '提权超时，请重试',
  'srv.chmodFailed': '修改权限失败：{msg}',
  'srv.chmodFailedNoMsg': '修改权限失败',

  // ---- 远程部署（/api/deploy/*）----
  'srv.deployUnavailable': '远程部署仅开发机可用（未找到 deploy/wsl-preconfig.mjs）',
  'srv.deployRunning': '已有部署任务在执行，请等待完成',
} as const;
