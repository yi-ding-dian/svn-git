/** 中文语言包 · 终端域（client/terminal）。
 *  key 前缀 `term.`；规范见 docs/i18n-搬运规范.md。
 *
 *  ⚠️ **真实执行的命令与命令输出不翻** —— 命令本身、`git --no-pager` / `svn --non-interactive`
 *  前缀、`svn info` 这类示例命令都是给程序跑的，不是界面文案。这里只收标题、提示、空态说明。
 */
export const term = {
  // ---- 标题 / 底部工具栏 ----
  'term.title': '终端',
  'term.backToRoot': '回根目录',
  'term.backToRootTitle': '把执行目录切回仓库根（已经跑过的记录保留，只影响后面的命令）',
  'term.footHint': 'Enter 执行 · ↑↓ 历史 · Tab 补全 · Ctrl+C 中断',
  // 执行中：只支持按行读取的脚本（y/n、read 一行）；方向键/全屏程序仍要用系统终端
  'term.footHintBusy': '可发送一行输入（如 y/n，空行=回车）· Ctrl+C 中断',
  'term.inputPlaceholder': '输入命令…',
  // 补全候选里的目录标记
  'term.dirLabel': '目录',
  // 终端 cd：面板自己维护工作目录（服务端每条命令是独立子进程）
  'term.cdOutOfScope': '目录不在当前仓库内',
  'term.cdNotFound': '目录不存在或无法读取：{path}',
  'term.cdChanged': '已切换目录：{path}',
  // 流式输出（实时显示）的异常提示
  'term.streamUnavailable': '无法读取输出流（命令可能仍在执行）',
  'term.streamClipped': '输出过多，中间部分未实时显示（已显示最后一段输出）',
  // 命令执行中关闭面板：先确认（关闭会中断命令）
  'term.closeBusyTitle': '命令正在执行',
  'term.closeBusyMsg': '关闭终端会中断正在执行的任务，确定关闭吗？',
  'term.closeBusyConfirm': '中断并关闭',
  'term.clear': '清空记录',
  'term.clearTitle': '清掉上面这些执行记录（本次会话内的）',
  // 输入行的「执行」按钮；「关闭」按钮复用 common.close
  'term.run': '执行',
  // 命令预览条前缀，后面直接拼真实命令（`将执行：git --no-pager status`）
  'term.preview': '将执行：',
  // 目录显示：拿不到仓库顶级路径时标题旁显示的兜底（term.repoFallback 同理，是记录前缀的兜底）
  'term.repoRoot': '仓库根',
  'term.repoFallback': '仓库',

  // ---- 空态说明（本次会话还没跑过命令时）----
  'term.emptyIntro': '输入要执行的命令，例如：',
  'term.emptyGuard': '支持管道 / 重定向 / 串联；执行中可在输入框发送 y/n 等内容给命令；需要完整交互的程序（如 git rebase -i、vim）请用系统终端。',
  // 空态示例列表：左列命令（原样显示，不翻）、右列说明。「git 重命名分支」那条的命令含中文占位
  // 「旧名 新名」（用户要照着换成自己的分支名），整条按文案处理，故单独成 key
  'term.ex.svnInfo': '看工作副本信息',
  'term.ex.svnLog': '看最近 10 条提交',
  // svn status 与 git status 两行的说明相同，共用一个 key
  'term.ex.status': '看工作区状态',
  'term.ex.gitLog': '看最近提交',
  'term.ex.gitRenameCmd': 'git branch -m 旧名 新名',
  'term.ex.gitRename': '重命名分支',

  // ---- 执行状态 / 回执 ----
  'term.running': '执行中… 已用 {time}（Ctrl+C 中断）',
  'term.summary': '执行摘要',
  'term.summaryTail': '最后一段输出',
  'term.tailExpand': '放大查看',
  'term.tailViewerTitle': '最后一段输出 · {n} 行',
  'term.copyAll': '复制全部',
  'term.copied': '已复制',
  'term.copyFailed': '复制失败',
  'term.downloadLog': '下载完整日志',
  'term.outputOmitted': '…（中间省略 {n} 字符）…',
  'term.repeatN': '（×{n}）',
  'term.runningInput': '输入要发送给命令的内容，Enter 发送',
  'term.send': '发送',
  'term.inputFailed': '输入发送失败：{msg}',
  'term.doneNoOutput': '✓ 完成（无输出），耗时 {time}',
  'term.noOutput': '■ 命令没有输出，耗时 {time}',
  // 有输出时的完成回执（远程共享执行脚本后，用户要确认"跑完了、用了多久"）
  'term.doneWithElapsed': '✓ 执行完成，耗时 {time}',
  'term.failWithElapsed': '■ 执行失败，耗时 {time}',
  'term.elapsedSuffix': ' · 耗时 {time}',
  // 被护栏拒绝（已中断 / 超时）时记在命令下方的补充说明
  'term.noteAborted': '已中断',
  'term.noteTimeout': '超过 10 分钟，已终止（长任务可用系统终端，或在确认不会卡住时重试）',
  // 单条输出过长被截断时的收尾提示（{n} = 保留的字符数）
  'term.outputTruncated': '…（输出过长，中间省略 {n} 字符）',
  'term.outputLinesOmitted': '…（前面还有 {n} 行未显示）',

  // ---- 危险命令确认框 ----
  'term.danger.reason': '这是危险操作',
  'term.danger.title': '⚠ 危险命令',
  'term.danger.confirm': '仍要执行',
  'term.danger.changed': '当前有 {n} 个文件未提交。',
  'term.danger.clean': '当前工作区没有未提交的改动。',
  // ---- 最小化到后台（命令继续运行）----
  'term.defaultName': '终端{n}',
  'term.new': '新建终端',
  'term.renameHint': '双击重命名',
  'term.capsule.show': '恢复终端',
  'term.capsule.rename': '重命名',
  'term.capsule.close': '关闭终端',
  'term.minimize': '最小化到右下角（连接/命令继续运行）',
  'term.taskTitle': '终端 · {cmd}',
  'term.taskDone': '命令执行完成',
  'term.taskFailed': '命令执行失败',
} as const;
