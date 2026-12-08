/** 终端 Tab 补全的纯逻辑：词提取、命令/子命令静态表、公共前缀。
 *  路径候选走服务端（/api/terminal/complete），因为命令实际在服务器上执行。
 *
 *  交互按 shell 习惯：唯一候选直接补全；多候选先补公共前缀、再列出来让用户选。 */

/** 补全词的分隔：空白 + shell 的 ; | & ( ) */
const WORD_SEP = /[\s;|&()]/;
/** 命令段的分隔（管道/串接之后是新的命令，第一词又该补命令名） */
const SEG_SEP = /[;|&()]/;

export interface WordAt {
  /** 光标所在的词（可能为空：光标在空白后） */
  word: string;
  /** 该词在输入串里的起止（替换候选时用） */
  start: number;
  end: number;
  /** 该词所在命令段里，它前面已有的词数（0 = 第一词 → 补命令） */
  tokenCount: number;
  /** 该命令段的第一个词（已输入时；空 = 还没写命令） */
  cmd: string;
}

/** 光标所在的词与它所在的命令段（; | && 之后算新命令）。 */
export function wordAt(input: string, caret: number): WordAt {
  let start = caret;
  while (start > 0 && !WORD_SEP.test(input[start - 1]!)) start -= 1;
  let end = caret;
  while (end < input.length && !WORD_SEP.test(input[end]!)) end += 1;
  // 命令段起点：往前找最近的 ; | & ( )（不含空白——空白只是词分隔，不是新命令）
  let segStart = start;
  while (segStart > 0 && !SEG_SEP.test(input[segStart - 1]!)) segStart -= 1;
  const tokens = input.slice(segStart, start).trim().split(/\s+/).filter(Boolean);
  return {
    word: input.slice(start, end),
    start,
    end,
    tokenCount: tokens.length,
    cmd: tokens[0] ?? '',
  };
}

/** 常见命令（第一词补全；不追求全，覆盖日常够用） */
const COMMANDS = [
  'git', 'svn', 'ls', 'cd', 'pwd', 'cat', 'grep', 'find', 'echo', 'mkdir', 'rm', 'cp', 'mv', 'touch',
  'less', 'head', 'tail', 'which', 'node', 'npm', 'pnpm', 'yarn', 'python', 'python3', 'make', 'tar',
  'zip', 'unzip', 'diff', 'sort', 'wc', 'chmod', 'chown', 'du', 'df', 'stat', 'tree',
];

/** git 子命令（git 之后的第一个词） */
const GIT_SUBCOMMANDS = [
  'status', 'log', 'diff', 'show', 'branch', 'checkout', 'switch', 'commit', 'add', 'push', 'pull',
  'fetch', 'merge', 'rebase', 'stash', 'tag', 'remote', 'reset', 'restore', 'clean', 'blame', 'config',
  'cherry-pick', 'revert', 'init', 'clone', 'describe', 'rev-parse', 'ls-files', 'ls-tree',
];

/** svn 子命令 */
const SVN_SUBCOMMANDS = [
  'info', 'status', 'log', 'diff', 'update', 'commit', 'add', 'delete', 'revert', 'cleanup', 'lock',
  'unlock', 'switch', 'merge', 'propget', 'propset', 'list', 'checkout', 'export', 'resolve', 'blame',
];

/** 前缀过滤（命令/子命令不区分大小写；排好序返回） */
function byPrefix(list: string[], word: string): string[] {
  const q = word.toLowerCase();
  return list.filter((x) => x.toLowerCase().startsWith(q)).sort((a, b) => a.localeCompare(b));
}

/** 第一词的候选（命令名） */
export function commandCandidates(word: string): string[] {
  return byPrefix(COMMANDS, word);
}

/** git/svn 之后的子命令候选；其他命令没有静态表（返回空 → 会退化为路径补全） */
export function subcommandCandidates(cmd: string, word: string): string[] {
  if (cmd === 'git') return byPrefix(GIT_SUBCOMMANDS, word);
  if (cmd === 'svn') return byPrefix(SVN_SUBCOMMANDS, word);
  return [];
}

/** 多个候选的公共前缀（唯一候选时就是它自己） */
export function commonPrefix(values: string[]): string {
  if (values.length === 0) return '';
  let out = values[0]!;
  for (const v of values.slice(1)) {
    let i = 0;
    while (i < out.length && i < v.length && out[i] === v[i]) i += 1;
    out = out.slice(0, i);
  }
  return out;
}
