/** 英文语言包 · 终端域（client/terminal）。
 *  key 前缀 `term.`；规范见 docs/i18n-搬运规范.md。
 *
 *  ⚠️ Real commands and command output are **not** translated — the commands themselves,
 *  the `git --no-pager` / `svn --non-interactive` prefixes and example commands like `svn info`.
 */
export const term = {
  // ---- Title / footer toolbar ----
  'term.title': 'Terminal',
  'term.backToRoot': 'Back to root',
  'term.backToRootTitle': 'Switch the working directory back to the repository root (existing records are kept; only later commands are affected)',
  'term.footHint': 'Enter to run · ↑↓ history · Tab to complete · Ctrl+C to interrupt',
  'term.footHintBusy': 'Send one line of input (e.g. y/n, empty = Enter) · Ctrl+C to interrupt',
  'term.inputPlaceholder': 'Type a command…',
  // Directory marker in completion candidates
  'term.dirLabel': 'dir',
  // Terminal cd: the panel keeps its own working directory (each server command is a separate process)
  'term.cdOutOfScope': 'Directory is outside the current repository',
  'term.cdNotFound': 'Directory does not exist or cannot be read: {path}',
  'term.cdChanged': 'Changed directory: {path}',
  // Streaming output (live display) warnings
  'term.streamUnavailable': 'Cannot read the output stream (the command may still be running)',
  'term.streamClipped': 'Too much output; the middle part was not shown live (the final part is displayed)',
  // Closing while a command runs: confirm first (closing interrupts it)
  'term.closeBusyTitle': 'A command is running',
  'term.closeBusyMsg': 'Closing the terminal will interrupt the running task. Close anyway?',
  'term.closeBusyConfirm': 'Interrupt and close',
  'term.clear': 'Clear',
  'term.clearTitle': 'Clear the execution records above (this session only)',
  'term.run': 'Run',
  'term.preview': 'Will run: ',
  'term.repoRoot': 'repo root',
  'term.repoFallback': 'repo',

  // ---- Empty state ----
  'term.emptyIntro': 'Type a command to run, for example:',
  'term.emptyGuard': 'Pipes / redirection / chaining are supported; while a command runs you can send y/n style input from the box; use a system terminal for fully interactive programs (e.g. git rebase -i, vim).',
  'term.ex.svnInfo': 'Show working copy info',
  'term.ex.svnLog': 'Show the last 10 commits',
  'term.ex.status': 'Show working copy status',
  'term.ex.gitLog': 'Show recent commits',
  'term.ex.gitRenameCmd': 'git branch -m old-name new-name',
  'term.ex.gitRename': 'Rename a branch',

  // ---- Run status / receipt ----
  'term.running': 'Running… {time} elapsed (Ctrl+C to interrupt)',
  'term.summary': 'Execution summary',
  'term.summaryTail': 'Last section of output',
  'term.tailExpand': 'Expand',
  'term.tailViewerTitle': 'Last section of output · {n} lines',
  'term.copyAll': 'Copy all',
  'term.copied': 'Copied',
  'term.copyFailed': 'Copy failed',
  'term.downloadLog': 'Download full log',
  'term.outputOmitted': '… ({n} characters omitted in the middle) …',
  'term.repeatN': ' (×{n})',
  'term.runningInput': 'Type input for the running command, Enter to send',
  'term.send': 'Send',
  'term.inputFailed': 'Failed to send input: {msg}',
  'term.doneNoOutput': '✓ Done (no output), {time} elapsed',
  'term.noOutput': '■ Command produced no output, {time} elapsed',
  'term.doneWithElapsed': '✓ Finished, {time} elapsed',
  'term.failWithElapsed': '■ Failed, {time} elapsed',
  'term.elapsedSuffix': ' · {time} elapsed',
  'term.noteAborted': 'Interrupted',
  'term.noteTimeout': 'Exceeded 10 minutes; terminated (use a system terminal for long tasks)',
  'term.outputTruncated': '… (output too long: {n} characters omitted in the middle) …',
  'term.outputLinesOmitted': '… ({n} more lines hidden)',

  // ---- Dangerous command confirm ----
  'term.danger.reason': 'This is a dangerous operation',
  'term.danger.title': '⚠ Dangerous command',
  'term.danger.confirm': 'Run anyway',
  'term.danger.changed': 'You have {n} uncommitted file.|You have {n} uncommitted files.',
  'term.danger.clean': 'The working copy has no uncommitted changes.',
  // ---- Minimize to background (command keeps running) ----
  'term.defaultName': 'Terminal {n}',
  'term.new': 'New terminal',
  'term.renameHint': 'Double-click to rename',
  'term.capsule.show': 'Restore terminal',
  'term.capsule.rename': 'Rename',
  'term.capsule.close': 'Close terminal',
  'term.minimize': 'Minimize to bottom-right (connection/command keeps running)',
  'term.taskTitle': 'Terminal · {cmd}',
  'term.taskDone': 'Command finished',
  'term.taskFailed': 'Command failed',
};
