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
  'term.footHint': 'Any command · Enter to run · ↑↓ history · Tab to complete · Ctrl+C to interrupt',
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
  'term.emptyGuard': 'Pipes / redirection / chaining are supported; use a system terminal for interactive commands (e.g. git rebase -i).',
  'term.ex.svnInfo': 'Show working copy info',
  'term.ex.svnLog': 'Show the last 10 commits',
  'term.ex.status': 'Show working copy status',
  'term.ex.gitLog': 'Show recent commits',
  'term.ex.gitRenameCmd': 'git branch -m old-name new-name',
  'term.ex.gitRename': 'Rename a branch',

  // ---- Run status / receipt ----
  'term.running': 'Running… {time} elapsed (Ctrl+C to interrupt)',
  'term.runningInput': 'Running… ({time} elapsed)',
  'term.doneNoOutput': '✓ Done (no output)',
  'term.noOutput': '■ Command produced no output',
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
};
