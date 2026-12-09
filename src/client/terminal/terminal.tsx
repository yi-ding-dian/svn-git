/** 终端弹窗：在仓库工作目录下执行命令的快捷通道（任意命令，shell 执行）。
 *
 *  **后端**（routes/terminal.ts）：shell: true（管道 / 重定向 / 串联都支持），
 *  不设执行超时，前端断开即杀进程组；流式接口逐行推送输出。不是 PTY：
 *  完整的交互式程序（vim、git rebase -i）跑不了，请用系统终端；
 *  但执行中可以在输入框把 y/n、read 一行等内容发给命令 stdin（管道转发，非 TTY）。
 *
 *  交互：
 *   - Enter 执行；↑↓ 翻历史（localStorage 持久化）；Tab 补全（命令/子命令/路径）
 *   - `cd [path]` 由面板自己接管：后续命令与标题路径随面板 cwd 变化
 *   - **Ctrl+C 中断**执行中的命令（abort fetch → 后端 res 'close' → 杀子进程，与 pull/push 同一套）
 *   - 命令执行中关闭面板：先确认，确认后中断
 */
import React, { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { get, post } from '../shared/api.js';
import { isImeComposing } from '../shared/utils.js';
import { startExternalTask, cancelTask, type ExternalTaskHandle } from '../shared/tasks.js';
import { launchMagicFlight } from '../animations/index.js';
import { ModalShell } from '../ui/modal-shell.js';
import { ConfirmModal } from '../ui/prompt.js';
import { Tooltip } from '../ui/tooltip.js';
import { IconMinimize } from '../ui/icons.js';
import { wordAt, commandCandidates, subcommandCandidates, commonPrefix } from './complete.js';

/** 状态码配色：与文件列表里的状态徽标同一套色（M 橙 / A 绿 / D 红 / ? 灰 …） */
const STATUS_COLOR: Record<string, string> = {
  M: 'var(--warn)',
  A: 'var(--ok)',
  D: 'var(--err)',
  R: 'var(--warn)',
  C: 'var(--err)',
  U: 'var(--err)',
  '?': 'var(--dim)',
  '!': 'var(--err)',
};

/** 按行首模式给一行着色（**svn 1.10 自己不输出颜色**，只能看内容猜；git 的输出已经带 ANSI，走 renderAnsi）。
 *  规则刻意保守 —— 只认最常看的两类，误判面小：
 *   - 状态行：`M path` / ` M path`（svn status、git status --short）—— 允许前导空格，因为
 *     git 的 `XY path` 里 X（暂存区）常常是空格
 *   - diff 行：`+` / `-` / `@@`（svn diff、git diff；`+++`/`---` 是文件头，另色）
 *  其余一律原样。**代价**：某条日志里恰好出现这种行首也会被上色（概率低，属可接受）。 */
function renderLine(line: string): React.ReactNode {
  const m = /^(\s*)([MADRCU?!])(\s)/.exec(line);
  if (m) {
    return (
      <>
        {m[1]}
        <span style={{ color: STATUS_COLOR[m[2]!] }}>{m[2]}</span>
        {renderAnsi(line.slice(m[1]!.length + 1))}
      </>
    );
  }
  if (/^\+\+\+|^---/.test(line)) return <span style={{ color: 'var(--dim)' }}>{line}</span>;
  if (line.startsWith('@@')) return <span style={{ color: 'var(--accent)' }}>{line}</span>;
  if (line.startsWith('+')) return <span style={{ color: 'var(--ok)' }}>{line}</span>;
  if (line.startsWith('-')) return <span style={{ color: 'var(--err)' }}>{line}</span>;
  return renderAnsi(line);
}

/** ANSI 前景色 → 工具的主题变量（不直接用终端那套 ANSI 原色：浅色主题下会看不清） */
const ANSI_COLOR: Record<number, string> = {
  30: 'var(--dim)', 31: 'var(--err)', 32: 'var(--ok)', 33: 'var(--warn)',
  34: 'var(--accent)', 35: 'var(--purple)', 36: 'var(--accent)', 37: 'var(--text)',
  90: 'var(--dim)', 91: 'var(--err)', 92: 'var(--ok)', 93: 'var(--warn)',
  94: 'var(--accent)', 95: 'var(--purple)', 96: 'var(--accent)', 97: 'var(--text)',
};

/** 把输出里的 ANSI 序列渲染成彩色 span。
 *  **刻意只做 SGR**（`\x1b[<数字>m`）：git 输出颜色/粗体就这几种，为它引 ansi-to-html 不划算。
 *  其余 CSI 序列（如清行的 `\x1b[K`）**一律吃掉** —— 留着会在 pre 里显示成 `^[[K` 这种乱字符。 */
function renderAnsi(text: string): React.ReactNode {
  const out: React.ReactNode[] = [];
  // eslint-disable-next-line no-control-regex -- 要匹配的就是 ESC(0x1b) 本身，不用控制字符没法写这个正则
  const re = /\x1b\[[0-9;]*[A-Za-z]/g; // 所有 CSI 加一个结尾字母
  let color: string | undefined;
  let bold = false;
  let last = 0;
  let key = 0;
  const push = (s: string) => {
    if (!s) return;
    out.push(
      <span key={key++} style={color || bold ? { color, fontWeight: bold ? 700 : undefined } : undefined}>
        {s}
      </span>
    );
  };
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    push(text.slice(last, m.index));
    const seq = m[0];
    if (seq.endsWith('m')) {
      // `\x1b[m` 与 `\x1b[0m` 等价（空参数按 Number('') = 0 走重置）
      for (const code of seq.slice(2, -1).split(';').map(Number)) {
        if (!code) {
          color = undefined;
          bold = false;
        } else if (code === 1) bold = true;
        else if (code === 22) bold = false;
        else if (code === 39) color = undefined;
        else if (ANSI_COLOR[code]) color = ANSI_COLOR[code];
      }
    }
    last = re.lastIndex;
  }
  push(text.slice(last));
  return out;
}

/** 秒 → mm:ss（执行中计时显示） */
function fmtElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 逐行渲染输出（尾部优先）：行数超限只渲染最后 OUT_MAX_LINES 行，并标注前面省略的行数；
 *  连续重复块折叠（见 collapseRepeats），避免 Qt 之类的大段重复警告淹没尾部。 */
function renderOutputLines(text: string): React.ReactNode[] {
  const lines = text.replace(/\n$/, '').split('\n');
  const collapsed = collapseRepeats(lines);
  const omitted = Math.max(0, collapsed.length - OUT_MAX_LINES);
  const shown = omitted ? collapsed.slice(omitted) : collapsed;
  return [
    ...(omitted ? [<div key="omitted" className="dim">{t('term.outputLinesOmitted', { n: omitted })}</div>] : []),
    ...shown.map((x, li) => (
      <div key={`l${li}`} style={x.text ? undefined : { minHeight: '1.65em' }}>
        {renderLine(x.text)}
        {x.count && x.count > 1 && <span className="dim small"> {t('term.repeatN', { n: x.count })}</span>}
      </div>
    )),
  ];
}

/** 连续重复块折叠：检测周期 1~3 的重复（Qt 警告常是两句交替重复），连续 ≥3 次折成一次 + ×N */
function collapseRepeats(lines: string[]): { text: string; count?: number }[] {
  const out: { text: string; count?: number }[] = [];
  let i = 0;
  while (i < lines.length) {
    let bestP = 0;
    let bestTimes = 1;
    for (let p = 1; p <= 3 && i + p * 3 <= lines.length; p++) {
      let times = 1;
      while (i + p * (times + 1) <= lines.length) {
        let same = true;
        for (let k = 0; k < p; k++) {
          if (lines[i + k] !== lines[i + p * times + k]) {
            same = false;
            break;
          }
        }
        if (!same) break;
        times++;
      }
      if (times >= 3 && p * times > bestP * bestTimes) {
        bestP = p;
        bestTimes = times;
      }
    }
    if (bestP > 0) {
      for (let k = 0; k < bestP; k++) out.push({ text: lines[i + k]!, count: bestTimes });
      i += bestP * bestTimes;
    } else {
      out.push({ text: lines[i]! });
      i++;
    }
  }
  return out;
}

/** 输出片段（按到达顺序）；dim = 省略提示这类辅助行 */
type Seg = { t: 'out' | 'err'; text: string; dim?: boolean };

/** 保留前 n 字符（跨段，丢弃之后的内容） */
function truncateSegsEnd(segs: Seg[], n: number): Seg[] {
  const out: Seg[] = [];
  let left = n;
  for (const s of segs) {
    if (left <= 0) break;
    if (s.text.length <= left) {
      out.push(s);
      left -= s.text.length;
    } else {
      out.push({ ...s, text: s.text.slice(0, left) });
      left = 0;
    }
  }
  return out.filter((s) => s.text);
}

/** 丢弃前 n 字符（跨段，从剩下的部分开始） */
function truncateSegsStart(segs: Seg[], n: number): Seg[] {
  const out: Seg[] = [];
  let left = n;
  for (const s of segs) {
    if (left >= s.text.length) {
      left -= s.text.length;
      continue;
    }
    if (left > 0) {
      out.push({ ...s, text: s.text.slice(left) });
      left = 0;
    } else {
      out.push(s);
    }
  }
  return out.filter((s) => s.text);
}

/** 片段级头尾裁剪：超过 OUT_HEAD+OUT_TAIL 时保留头/尾，中间插一条省略标记（不改变顺序）。
 *  头尾都**对齐到换行**：宁愿多省一点，也不要把一行切成两半（旧 clip() 同规则）。 */
function clipSegments(segs: Seg[]): Seg[] {
  const total = segs.reduce((n, s) => n + s.text.length, 0);
  const max = OUT_HEAD + OUT_TAIL;
  if (total <= max) return segs.map((s) => ({ ...s }));
  let head: Seg[] = [];
  let headLeft = OUT_HEAD;
  for (const s of segs) {
    if (headLeft <= 0) break;
    if (s.text.length <= headLeft) {
      head.push({ ...s });
      headLeft -= s.text.length;
    } else {
      head.push({ t: s.t, text: s.text.slice(0, headLeft) });
      headLeft = 0;
    }
  }
  // 头部截到最近的换行之后（没有换行就保持原样，避免把整段都丢掉）
  const hnl = head.map((s) => s.text).join('').lastIndexOf('\n');
  if (hnl >= 0) head = truncateSegsEnd(head, hnl + 1);

  let tail: Seg[] = [];
  let tailLeft = OUT_TAIL;
  for (let i = segs.length - 1; i >= 0 && tailLeft > 0; i--) {
    const s = segs[i]!;
    if (s.text.length <= tailLeft) {
      tail.unshift({ ...s });
      tailLeft -= s.text.length;
    } else {
      tail.unshift({ t: s.t, text: s.text.slice(-tailLeft) });
      tailLeft = 0;
    }
  }
  // 尾部从最近的换行之后开始（丢掉开头那半行）
  const tnl = tail.map((s) => s.text).join('').indexOf('\n');
  if (tnl >= 0) tail = truncateSegsStart(tail, tnl + 1);

  const kept =
    head.reduce((n, s) => n + s.text.length, 0) + tail.reduce((n, s) => n + s.text.length, 0);
  return [...head, { t: 'out', text: `\n${t('term.outputOmitted', { n: total - kept })}\n`, dim: true }, ...tail];
}

/** 一条执行记录（命令 + 它的输出） */
interface Entry {
  cmd: string;
  /** 这条命令在哪个目录跑的（相对仓库根；'' = 仓库根）。回显时当前缀，免得记录里分不清在哪跑的 */
  dir?: string;
  stdout: string;
  stderr: string;
  ok: boolean;
  /** 补充说明：被护栏拒绝的原因 / 已中断 / 超时 */
  note?: string;
  /** 被护栏拒绝（区别于"命令本身失败"）——回显时用提示色而不是错误色 */
  rejected?: boolean;
  /** 正在执行：输出还在实时追加（结束时置回 false） */
  running?: boolean;
  /** 本条命令的总耗时（毫秒）：结束时回填，记录里显示「执行完成，耗时 m:ss」 */
  elapsedMs?: number;
  /** 执行期间用户发送给命令 stdin 的内容（管道没有 TTY 回显，这里补一条 `→ 内容`） */
  inputs?: string[];
  /** 按到达顺序的输出片段（stdout/stderr 交错）；旧记录没有，回退到 stdout/stderr */
  segments?: Seg[];
  /** 执行摘要（服务端在推送上限之外单独保留）：关键行 + 最后 30 行 */
  summary?: { key: string[]; tail: string[] };
  /** 完整日志文件名（/api/terminal/log?name=...） */
  logName?: string;
}

const HIST_KEY = 'svngit-term-history';
const HIST_MAX = 100;

function loadHistory(): string[] {
  try {
    const a = JSON.parse(localStorage.getItem(HIST_KEY) ?? '[]') as unknown;
    return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** 执行记录（命令 + 结果）存 **sessionStorage** —— 浏览器存储，但只活在本次会话：
 *  关标签页就没了，不会像 localStorage 那样长期堆积（用户："不要一直堆积，浏览器存储就行"）。
 *  再叠一层**服务实例校验**：服务重启后 instanceId 变了 → 旧记录作废（用户："重启服务历史消失"）。*/
const ENTRIES_KEY = 'svngit-term-entries';
const INSTANCE_KEY = 'svngit-term-instance';
/** 最多留多少条（超出的从最旧丢）——"太多就滚动"是界面的事，这里是防存储无限涨 */
const ENTRIES_MAX = 50;
/** 单条输出上限：一条 git log 就可能几十 KB */
/** 单条输出：保留开头 + 最新尾部，中间省略。
 *  大输出（构建日志/测试）只渲染有界窗口，运行时不会越跑越卡；最新结果始终可见。 */
const OUT_HEAD = 1000;
const OUT_TAIL = 19000;
/** 单条最多渲染的行数（极长的小行长输出兜底） */
const OUT_MAX_LINES = 3000;

function clip(s: string): string {
  const max = OUT_HEAD + OUT_TAIL;
  if (s.length <= max) return s;
  const omitted = s.length - max;
  // 头部截到最近的换行、尾部从最近的换行开始：别把一行劈成两半
  let head = s.slice(0, OUT_HEAD);
  const hnl = head.lastIndexOf('\n');
  if (hnl > 0) head = head.slice(0, hnl + 1);
  let tail = s.slice(-OUT_TAIL);
  const tnl = tail.indexOf('\n');
  if (tnl >= 0) tail = tail.slice(tnl + 1);
  // …（输出过长，中间省略 {n} 字符）
  return `${head}\n${t('term.outputTruncated', { n: omitted })}\n${tail}`;
}

/** 读本次会话的记录：服务重启过（实例标识变了）就把旧的丢掉，从头开始 */
async function loadEntries(): Promise<Entry[]> {
  let cur = '';
  try {
    cur = (await get.info()).instanceId ?? '';
  } catch {
    /* 拿不到标识就不校验 —— 宁可留着，也别误删用户刚跑出来的东西 */
  }
  if (cur) {
    if (sessionStorage.getItem(INSTANCE_KEY) !== cur) sessionStorage.removeItem(ENTRIES_KEY); // 服务重启过
    sessionStorage.setItem(INSTANCE_KEY, cur);
  }
  try {
    const a = JSON.parse(sessionStorage.getItem(ENTRIES_KEY) ?? '[]') as unknown;
    return Array.isArray(a) ? (a as Entry[]).slice(-ENTRIES_MAX) : [];
  } catch {
    return [];
  }
}

export function TerminalModal(props: {
  initialDir?: string;
  /** 打开后自动执行的命令（右键脚本「终端（在服务器上执行）」）：执行记录里会显示命令行 */
  initialCommand?: string;
  repoRoot?: string;
  /** 仓库类型（'svn' | 'git' | ''）：决定空状态示例和输入框提示给哪套命令 ——
   *  在 SVN 项目里提示 git 命令会误导（用户实报） */
  repoType?: string;
  /** 命令**真的执行过**就回调（成功/失败/超时/中断都算）——让宿主重拉界面。
   *  终端能改的东西比分支弹窗还宽（分支名 / 工作区 / 索引 / 标签），不刷界面就会一直显示旧状态
   *  （用户实报：`git branch -m master main` 跑成功，顶栏还挂着 `[master]`）。
   *  **没执行的不调**：被后端拒绝、危险命令待确认 —— 那时压根没跑，刷了是假动作。 */
  onChanged?: () => void;
  /** 窗口是否可见：false = 最小化到后台。**组件保持挂载**，正在跑的命令/输出不丢 */
  visible: boolean;
  /** 最小化到后台（只隐藏窗口；命令继续跑，由组件负责注册后台任务/飞行线） */
  onMinimize: () => void;
  onClose: () => void;
}) {
  /** 执行目录（相对仓库根；'' = 仓库根）。初值 = 打开终端时文件浏览器停在哪（后端会做越界校验）。
   *  「回根目录」只改这个值、**不清已有记录** —— 记录是历史，跟当前在哪跑是两回事。 */
  const [cwd, setCwd] = useState(props.initialDir ?? '');
  /** 仓库目录名：路径前缀（`svn-git/src/server/routes`）。只显示相对路径的话，
   *  在根目录时写"仓库根"看不出是哪个仓库（用户要求根目录也把名字显出来）。 */
  const repoName = (props.repoRoot ?? '').replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? '';
  /** 标题里显示**完整磁盘路径**（用户要求：一眼知道这仓库在本机哪里）。
   *  记录前缀仍用 `仓库名/相对路径` 的短形式 —— 完整路径太长，会把命令挤到看不见。 */
  // 仓库根。分隔符跟随仓库根本身的风格：Windows 上是 `D:\proj\sub`，用 `/` 拼会变成
  // `D:\proj/sub`（用户实报）；Linux 根就是 `/`，行为不变
  const pathSep = (props.repoRoot ?? '').includes('\\') ? '\\' : '/';
  /** 拼接完整磁盘路径（标题/提示用）：分隔符跟随仓库根本身风格 */
  const pathOf = (rel: string): string =>
    props.repoRoot
      ? `${props.repoRoot}${rel ? pathSep + rel.split('/').join(pathSep) : ''}`
      : rel.split('/').join(pathSep) || t('term.repoRoot');

  const fullPath = pathOf(cwd);
  /** 按仓库类型给示例/提示（SVN 项目里提示 git 命令会误导 —— 用户实报） */
  const isSvn = props.repoType === 'svn';
  const examples: [string, string][] = isSvn
    ? [
        // 看工作副本信息
        ['svn info', t('term.ex.svnInfo')],
        // 看工作区状态
        ['svn status', t('term.ex.status')],
        // 看最近 10 条提交
        ['svn log -l 10', t('term.ex.svnLog')],
      ]
    : [
        // 看最近提交
        ['git log --oneline -10', t('term.ex.gitLog')],
        // 看工作区状态
        ['git status', t('term.ex.status')],
        // git branch -m 旧名 新名 / 重命名分支
        [t('term.ex.gitRenameCmd'), t('term.ex.gitRename')],
      ];
  const [entries, setEntries] = useState<Entry[]>([]);
  /** 会话记录加载完成（自动执行的命令要等它加载完再插记录，否则会被这次 setEntries 覆盖掉） */
  const [entriesReady, setEntriesReady] = useState(false);
  // 打开时读记录（含"服务是否重启过"的校验）—— modal 每次打开都是重新挂载，跑一次就够
  useEffect(() => {
    void loadEntries().then((list) => {
      // 加载期间用户可能已经跑了命令：runCmd 先插入了"运行中"记录并开始收输出。
      // 这里不能整体覆盖 —— 否则会把新记录和已收到的输出一起冲掉（用户实报：刷新后
      // 第一次打开终端只看到不完整的输出，关掉再打开才正常）。
      // 去重：loadEntries 在 await 之后才读 sessionStorage，期间已结束并落盘的命令可能已在 list 里。
      setEntries((prev) => {
        if (!prev.length) return list;
        const keyOf = (e: Entry) => `${e.cmd}\u0000${e.elapsedMs ?? ''}\u0000${e.running ? 1 : 0}`;
        const seen = new Set(list.map(keyOf));
        return [...list, ...prev.filter((e) => !seen.has(keyOf(e)))];
      });
      setEntriesReady(true);
    });
  }, []);
  /** 历史记录加载完成前提交的命令：等加载完再执行（避免被 loadEntries 的 setEntries 覆盖） */
  const pendingCmd = useRef<string | null>(null);
  const [input, setInput] = useState('');
  /** Tab 补全浮层：候选 + 高亮下标 + 替换边界（命令/子命令/路径共用） */
  const [comp, setComp] = useState<{
    items: { text: string; isDir?: boolean }[];
    idx: number;
    start: number;
    end: number;
  } | null>(null);
  /** 路径补全的请求序号：连续按 Tab 时只认最后一次 */
  const compSeq = useRef(0);
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>(loadHistory);
  const [hIdx, setHIdx] = useState(-1); // 历史游标：-1 = 不在翻历史
  const [cfm, setCfm] = useState<{ cmd: string; reason: string; changed: number } | null>(null);
  const [cmdPreview, setCmdPreview] = useState(false); // 底部命令预览条（显示将执行的完整命令）
  const abortRef = useRef<AbortController | null>(null);
  /** 后台任务句柄：最小化时若命令在跑则注册；命令结束/关闭时收尾并清空 */
  const taskRef = useRef<ExternalTaskHandle | null>(null);
  /** 当前正在执行的命令（最小化注册任务时取标题） */
  const currentCmdRef = useRef('');
  /** 标题栏「−」按钮（飞行线起点） */
  const minBtnRef = useRef<HTMLButtonElement | null>(null);
  /** 当前执行的输入会话 id（流式 start 事件下发）：执行中把输入框内容发到该命令的 stdin */
  const sessionRef = useRef<string | null>(null);
  /** 发送输入失败提示（显示在输入行下方；成功或下一次输入清除） */
  const [sendErr, setSendErr] = useState('');
  const outRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // 有新输出就滚到底（跟系统终端一致）
  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries, busy]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Ctrl+C 中断：挂在 window 上而不是输入框上 —— 执行中如果禁用输入框就收不到按键了；
  // 而且终端的直觉是"任何时候按 Ctrl+C 都能打断"，不该取决于焦点在哪
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C') && abortRef.current) {
        e.preventDefault();
        abortRef.current.abort();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /** 追加一条记录并同步落盘（输出先截断，防一条大输出把会话存储顶爆） */
  const pushEntry = (e: Entry) => {
    const item: Entry = { ...e, stdout: clip(e.stdout), stderr: clip(e.stderr) };
    setEntries((prev) => {
      const next = [...prev, item].slice(-ENTRIES_MAX);
      try {
        sessionStorage.setItem(ENTRIES_KEY, JSON.stringify(next));
      } catch {
        // 超额：退一步只留最近 10 条再试，还不行就放弃存储（不影响本次会话使用）
        try {
          sessionStorage.setItem(ENTRIES_KEY, JSON.stringify(next.slice(-10)));
        } catch {
          /* 放弃 */
        }
      }
      return next;
    });
  };

  const saveHistory = (cmd: string) => {
    const next = [cmd, ...history.filter((h) => h !== cmd)].slice(0, HIST_MAX);
    setHistory(next);
    try {
      localStorage.setItem(HIST_KEY, JSON.stringify(next));
    } catch {
      /* 配额满等：不致命，忽略 */
    }
  };

  const runCmd = async (cmd: string) => {
    setBusy(true);
    /** 本条的起始时间：结束时算总耗时（远程共享执行脚本时，用户需要看到"跑完了、用了多久"） */
    const startedAt = Date.now();
    // 上一条的输入会话作废：新命令的 sessionId 由 start 事件下发
    sessionRef.current = null;
    const ac = new AbortController();
    abortRef.current = ac;
    currentCmdRef.current = cmd;
    // 先插一条"运行中"记录，输出边收边追加（结束时补齐退出状态并落盘）
    setEntries((prev) => [...prev, { cmd, dir: cwd, stdout: '', stderr: '', ok: false, running: true }]);
    let out = '';
    let errText = '';
    /** 按到达顺序的输出片段（stdout/stderr 交错）：界面按真实顺序渲染，不再"stdout 全在前、stderr 全在后" */
    let segs: Seg[] = [];
    const appendSeg = (t: 'out' | 'err', text: string) => {
      const last = segs[segs.length - 1];
      if (last && last.t === t) last.text += text;
      else segs.push({ t, text });
      if (segs.length > 400) segs = clipSegments(segs); // 防极端碎片化（每行一个事件）撑大数组
    };
    let lastFlush = 0;
    let lastPersist = 0;
    /** 实时刷新最后一条记录（节流：大输出不每行 setState，100ms 一次）。
     *  落盘再节流到 1 秒一次：刷新/重开面板后能看到最后进度，而不是停在旧快照。 */
    const flush = (force = false) => {
      const now = Date.now();
      if (!force && now - lastFlush < 100) return;
      lastFlush = now;
      const persist = force || now - lastPersist >= 1000;
      if (persist) lastPersist = now;
      setEntries((prev) => {
        if (!prev.length) return prev;
        const last = prev[prev.length - 1]!;
        if (!last.running) return prev;
        const next = [...prev];
        next[next.length - 1] = { ...last, stdout: clip(out), stderr: clip(errText), segments: clipSegments(segs) };
        if (persist) {
          try {
            sessionStorage.setItem(ENTRIES_KEY, JSON.stringify(next.slice(-ENTRIES_MAX)));
          } catch {
            /* 配额满等：不致命 */
          }
        }
        return next;
      });
    };
    /** 收尾：补齐 ok/note、取消运行中标记、写入会话存储 */
    const finish = (patch: Partial<Entry>) => {
      // 最小化时注册的后台任务：命令结束（成功/失败/中断）即收尾，任务面板显示结果
      const tk = taskRef.current;
      if (tk) {
        taskRef.current = null;
        tk.finish({
          ok: patch.ok === true,
          message: patch.note ?? (patch.ok === true ? t('term.taskDone') : t('term.taskFailed')),
        });
      }
      setEntries((prev) => {
        if (!prev.length) return prev;
        const last = prev[prev.length - 1]!;
        if (!last.running) return prev;
        const next = [...prev];
        next[next.length - 1] = { ...last, ...patch, elapsedMs: Date.now() - startedAt, running: false, stdout: clip(out), stderr: clip(errText), segments: clipSegments(segs) };
        try {
          sessionStorage.setItem(ENTRIES_KEY, JSON.stringify(next.slice(-ENTRIES_MAX)));
        } catch {
          /* 配额满等：不致命 */
        }
        return next;
      });
    };
    try {
      const res = await post.terminalStream(cmd, cwd, ac.signal);
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
          const j = (await res.json()) as { error?: string };
          if (j.error) msg = j.error;
        } catch {
          /* 非 JSON：用状态码 */
        }
        finish({ ok: false, note: msg, rejected: true });
        return;
      }
      const reader = res.body?.getReader();
      if (!reader) {
        finish({ ok: false, note: t('term.streamUnavailable') });
        return;
      }
      const dec = new TextDecoder();
      let buf = '';
      type EndEvent = {
        ok?: boolean;
        aborted?: boolean;
        timedOut?: boolean;
        clipped?: boolean;
        tail?: string;
        /** 服务端在推送上限之外单独保留的关键行/最后行 */
        summary?: { key: string[]; tail: string[] };
        /** 完整日志文件名（下载用） */
        logName?: string;
      };
      let end: EndEvent | null = null;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        for (;;) {
          const i = buf.indexOf('\n');
          if (i < 0) break;
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let ev: { type?: string; text?: string } & Record<string, unknown>;
          try {
            ev = JSON.parse(line) as typeof ev;
          } catch {
            continue; // 残行：忽略
          }
          if (ev.type === 'out') {
            const text = String(ev.text ?? '');
            out += text;
            appendSeg('out', text);
            flush();
          } else if (ev.type === 'err') {
            const text = String(ev.text ?? '');
            errText += text;
            appendSeg('err', text);
            flush();
          } else if (ev.type === 'start') {
            // 命令已就绪：记下输入会话 id（执行中 Enter 用它把内容写进命令 stdin）
            sessionRef.current = String(ev.sessionId ?? '');
          } else if (ev.type === 'tail') {
            // 推送超过上限后，服务端定时发来的最新尾部：覆盖显示，运行中也能看到最新进度
            const text = String(ev.text ?? '');
            if (text) {
              out = text;
              segs = [{ t: 'out', text }];
              flush(true);
            }
          } else if (ev.type === 'end') {
            end = ev as EndEvent;
            // 推送被截断：服务端补发了真正的最后一段输出，用它覆盖（保证看到最新结果）。
            // 按真实顺序渲染后无法区分这段里的 out/err，统一按普通输出显示。
            if (typeof ev.tail === 'string' && ev.tail) {
              out = ev.tail;
              segs = [{ t: 'out', text: ev.tail }];
            }
          }
        }
      }
      flush(true);
      finish({
        ok: end?.ok === true,
        // 已中断 / 服务端超时（当前终端不设超时，保留兼容）/ 输出过多被截断
        note: end?.aborted
          ? t('term.noteAborted')
          : end?.timedOut
            ? t('term.noteTimeout')
            : end?.clipped
              ? t('term.streamClipped')
              : undefined,
        summary: end?.summary,
        logName: end?.logName,
      });
      props.onChanged?.(); // 失败也算跑过：命令可能已经改了工作区/index（如 add 成功、commit 失败）
    } catch (e) {
      // 中断：fetch 的 AbortError 或网络错误；aborted 时与服务端"已中断"提示保持一致
      finish({ ok: false, note: ac.signal.aborted ? t('term.noteAborted') : (e as Error).message });
      props.onChanged?.(); // 中断同样可能改了一半（如 git 改完文件才被 Ctrl+C）：不能还显示旧状态
    } finally {
      sessionRef.current = null; // 命令结束：不再接受输入
      currentCmdRef.current = '';
      setBusy(false);
      abortRef.current = null;
      inputRef.current?.focus();
    }
  };

  /** 右键脚本打开终端：自动执行一次命令（走与手动回车相同的路径：
   *  存历史 + 执行记录里显示命令行 + 实时输出）。
   *  ⚠ 必须等会话记录加载完（entriesReady）再执行：否则 runCmd 刚插入的"运行中"记录
   *  会被 loadEntries 的 setEntries 覆盖，面板看起来像什么都没发生（实报）。 */
  const autoRan = useRef(false);
  useEffect(() => {
    if (!props.initialCommand || !entriesReady || autoRan.current) return;
    autoRan.current = true;
    const cmd = props.initialCommand;
    saveHistory(cmd);
    void runCmd(cmd);
    // 命令是"打开参数"：只在打开时执行一次；entriesReady 只等首次加载
  }, [entriesReady]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 历史加载完成：执行加载期间排队的手动命令（见 submit 里的 pendingCmd） */
  useEffect(() => {
    if (!entriesReady) return;
    const c = pendingCmd.current;
    if (!c) return;
    pendingCmd.current = null;
    void runCmd(c);
  }, [entriesReady]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 执行中计时（秒）：输入框与底部提示显示"执行中… 已用 mm:ss" */
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!busy) {
      setElapsed(0);
      return;
    }
    const t0 = Date.now();
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - t0) / 1000)), 500);
    return () => window.clearInterval(timer);
  }, [busy]);

  /** 关闭确认：命令执行中点关闭先问一声（关闭会中断正在跑的命令） */
  const [closeAsk, setCloseAsk] = useState(false);
  const requestClose = () => {
    if (busy) setCloseAsk(true);
    else props.onClose();
  };
  /** 最小化到后台：命令在跑时注册任务 + 飞行线；窗口隐藏但组件不卸载，命令继续 */
  const minimizeToBack = () => {
    if (busy && !taskRef.current) {
      const cmd = currentCmdRef.current.trim();
      const short = cmd.length > 40 ? `${cmd.slice(0, 40)}…` : cmd || t('term.title');
      taskRef.current = startExternalTask({
        kind: 'terminal',
        title: t('term.taskTitle', { cmd: short }),
        onCancel: () => abortRef.current?.abort(),
      });
    }
    if (busy) {
      const r = minBtnRef.current?.getBoundingClientRect();
      if (r) launchMagicFlight({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    }
    props.onMinimize();
  };
  /** 卸载兜底：无论怎么离开（真关闭/切项目/刷新），都中断流式请求并结束后台任务，
   *  否则服务端子进程会一直跑、任务面板也会永远停在 running */
  useEffect(
    () => () => {
      if (taskRef.current) {
        cancelTask(taskRef.current.id);
        taskRef.current = null;
      }
      abortRef.current?.abort();
    },
    [],
  );

  /** 面板自己的 `cd`：只有单独一条 cd 命令才拦截（含管道/串接的仍交给服务端执行）。
   *  返回 null = 不是 cd；'' = 回仓库根；其他 = 路径参数（可能带引号）。 */
  const parseCd = (cmd: string): string | null => {
    const m = /^cd(?:\s+(.*))?$/.exec(cmd);
    if (!m) return null;
    let arg = (m[1] ?? '').trim();
    // 去掉成对引号（cd "my dir" / cd 'my dir'）
    if (
      (arg.startsWith('"') && arg.endsWith('"')) ||
      (arg.startsWith("'") && arg.endsWith("'"))
    ) {
      arg = arg.slice(1, -1);
    }
    return arg;
  };

  /** 切换面板工作目录（相对仓库根）：校验在仓库内、目录存在后更新 cwd。
   *  后续命令与标题路径都跟着变 —— 服务端每条命令是独立子进程，cd 不会天然保留。 */
  const changeDir = async (arg: string) => {
    const display = `cd${arg ? ` ${arg}` : ''}`;
    const root = (props.repoRoot ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
    let targetRel = '';
    if (!arg || arg === '~') {
      targetRel = ''; // cd / cd ~ → 仓库根
    } else if (arg.startsWith('/') || /^[A-Za-z]:[\\/]/.test(arg)) {
      // 绝对路径：必须落在仓库内（与终端执行的边界一致）
      const norm = arg.replace(/\\/g, '/').replace(/\/+$/, '');
      if (!root || (norm !== root && !norm.startsWith(`${root}/`))) {
        pushEntry({ cmd: display, dir: cwd, stdout: '', stderr: '', note: t('term.cdOutOfScope'), ok: false, rejected: true });
        return;
      }
      targetRel = norm === root ? '' : norm.slice(root.length + 1);
    } else {
      // 相对路径：拼接并处理 . / ..
      const parts = cwd ? cwd.split('/') : [];
      for (const seg of arg.replace(/\\/g, '/').split('/')) {
        if (!seg || seg === '.') continue;
        if (seg === '..') {
          if (parts.length === 0) {
            pushEntry({ cmd: display, dir: cwd, stdout: '', stderr: '', note: t('term.cdOutOfScope'), ok: false, rejected: true });
            return;
          }
          parts.pop();
        } else {
          parts.push(seg);
        }
      }
      targetRel = parts.join('/');
    }
    // 目录存在性校验：light=1 只读磁盘结构，不触发状态扫描
    try {
      await get.fs(targetRel, false, true);
    } catch {
      pushEntry({ cmd: display, dir: cwd, stdout: '', stderr: '', note: t('term.cdNotFound', { path: pathOf(targetRel) }), ok: false, rejected: true });
      return;
    }
    setCwd(targetRel);
    // 回显一条切换记录（真终端 cd 无输出，但这里明确告诉用户当前在哪更清楚）
    pushEntry({ cmd: display, dir: targetRel, stdout: '', stderr: '', ok: true, note: t('term.cdChanged', { path: pathOf(targetRel) }) });
  };

  /** 执行中把输入框内容发给运行中的命令 stdin（方案 B：管道转发，不是 PTY；
   *  脚本问 y/n、read 一行可用，isatty 类程序仍然跑不了）。 */
  const sendInput = async () => {
    const sid = sessionRef.current;
    if (!sid) return;
    const text = input;
    setInput('');
    setHIdx(-1);
    setComp(null);
    setSendErr('');
    try {
      await post.terminalInput(sid, text);
      // 管道没有 TTY 回显：记录里补一条 `→ 内容`，用户看得到自己发了什么。
      // 不检查 running：命令可能在输入后瞬间结束（read 收到内容就退出），
      // 这时 finish 可能已经先落地——仍然要把这条输入挂到刚才那条记录上。
      setEntries((prev) => {
        if (!prev.length) return prev;
        const next = [...prev];
        const last = next[next.length - 1]!;
        next[next.length - 1] = { ...last, inputs: [...(last.inputs ?? []), text || '⏎'] };
        // 立即持久化：命令可能在同一次输入后瞬间结束，finish 的写入可能早于这次回显
        // （刷新页面后就会丢最后一条 → 实测试出来的）
        try {
          sessionStorage.setItem(ENTRIES_KEY, JSON.stringify(next.slice(-ENTRIES_MAX)));
        } catch {
          /* 配额满等：不致命 */
        }
        return next;
      });
    } catch (e) {
      setSendErr(t('term.inputFailed', { msg: (e as Error).message }));
    }
  };

  const submit = () => {
    // 执行中：Enter = 把这一行发给运行中的命令（而不是排队执行新命令）
    if (busy) {
      void sendInput();
      return;
    }
    const cmd = input.trim();
    if (!cmd) return;
    saveHistory(cmd);
    setInput('');
    setHIdx(-1);
    // 历史记录还没加载完：先排队，等 loadEntries 完成后执行。
    // 否则加载结果会把 runCmd 刚插入的记录/已收到的输出冲掉（用户实报：刷新后第一次输出不完整）
    if (!entriesReady) {
      pendingCmd.current = cmd;
      return;
    }
    // cd 由面板自己处理：服务端每条命令都是新子进程，交给它执行不会改变后续命令的目录
    const cdArg = parseCd(cmd);
    if (cdArg !== null) {
      void changeDir(cdArg);
      return;
    }
    void runCmd(cmd);
  };

  /** Tab 补全：把 [start,end) 替换成 text，并把光标放到词末（受控输入要等下一帧才能设选区） */
  const replaceRange = (start: number, end: number, text: string) => {
    setInput(input.slice(0, start) + text + input.slice(end));
    const pos = start + text.length;
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(pos, pos);
      }
    });
  };

  /** 应用浮层里的一项（Tab/Enter/点击）：命令/子命令后补空格，目录补 /，文件补空格 */
  const applyCompItem = (c: NonNullable<typeof comp>, idx: number) => {
    const it = c.items[idx];
    if (!it) return;
    const suffix = it.isDir === undefined ? ' ' : it.isDir ? '/' : ' ';
    replaceRange(c.start, c.end, it.text + suffix);
    setComp(null);
  };

  /** 候选列表 → 唯一则直接替换；多个则先补公共前缀，再弹浮层 */
  const resolveCandidates = (
    start: number,
    end: number,
    word: string,
    items: { text: string; isDir?: boolean }[],
  ) => {
    if (items.length === 0) {
      setComp(null);
      return;
    }
    if (items.length === 1) {
      applyCompItem({ items, idx: 0, start, end }, 0);
      return;
    }
    const cp = commonPrefix(items.map((i) => i.text));
    if (cp.length > word.length) {
      replaceRange(start, end, cp);
      setComp({ items, idx: 0, start, end: start + cp.length });
    } else {
      setComp({ items, idx: 0, start, end });
    }
  };

  /** Tab：按「命令 → 子命令 → 路径」三级补全当前词 */
  const runCompletion = async () => {
    const el = inputRef.current;
    const caret = el?.selectionStart ?? input.length;
    const w = wordAt(input, caret);
    // 第一词：命令名；但 ./ ../ / 开头或含 / 的是路径（如 ./build-wsl.sh），
    // 命令表里没有 → 交给下面的路径补全；命令候选为空时同样回退路径（补当前目录的文件名）
    if (w.tokenCount === 0) {
      const pathLike = /^(\.{1,2}[\\/]|[\\/])/.test(w.word) || w.word.includes('/') || w.word.includes('\\');
      if (!pathLike) {
        const cmds = commandCandidates(w.word);
        if (cmds.length > 0) {
          resolveCandidates(w.start, w.end, w.word, cmds.map((text) => ({ text })));
          return;
        }
      }
    }
    // git/svn 之后的第一个词：子命令
    if (w.tokenCount === 1) {
      const subs = subcommandCandidates(w.cmd, w.word);
      if (subs.length > 0) {
        resolveCandidates(w.start, w.end, w.word, subs.map((text) => ({ text })));
        return;
      }
    }
    // 其余：路径（走服务端，补的是命令实际执行的服务器文件系统）
    const seq = ++compSeq.current;
    try {
      const r = await get.terminalComplete(cwd, w.word);
      if (seq !== compSeq.current) return; // 期间输入变了/又按了 Tab
      resolveCandidates(w.start, w.end, w.word, r.items.map((it) => ({ text: it.path, isDir: it.isDir })));
    } catch {
      /* 网络抖动/请求被取消：静默，不影响继续输入 */
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (isImeComposing(e)) return; // 输入法选词不执行命令
    // 补全浮层打开时接管 Tab/Enter/↑↓/Esc（↑↓ 不翻历史；Enter 只应用不执行）
    if (comp && comp.items.length > 0) {
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault();
        applyCompItem(comp, comp.idx);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setComp(null);
        return;
      }
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const n = comp.items.length;
        const idx = e.key === 'ArrowUp' ? (comp.idx - 1 + n) % n : (comp.idx + 1) % n;
        setComp({ ...comp, idx });
        return;
      }
    }
    if (e.key === 'Tab') {
      // 输入框里的 Tab 默认切焦点，必须拦下
      e.preventDefault();
      // 执行中输入的是要发给命令的内容：不弹补全（补全的是"下一条命令"的词，不是 stdin 内容）
      if (busy) return;
      void runCompletion();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C')) {
      return; // Ctrl+C 由 window 上的监听统一处理（见上面的 useEffect）
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      // 执行中在给命令输入内容：不翻命令历史，免得把要发送的内容冲掉
      if (busy || !history.length) return;
      const i = Math.min(hIdx + 1, history.length - 1);
      setHIdx(i);
      setInput(history[i]!);
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (busy) return;
      if (hIdx <= 0) {
        setHIdx(-1);
        setInput('');
        return;
      }
      const i = hIdx - 1;
      setHIdx(i);
      setInput(history[i]!);
    }
  };

  // 最小化：只隐藏窗口，组件保持挂载（命令/输出/记录都不丢）
  if (!props.visible) return null;

  return (
    <>
      <ModalShell
        title={
          <>
            {/* 终端 */}
            {t('term.title')}
            {/* 执行目录显示在标题旁（用户要求）：一眼看到命令会在哪跑 */}
            <span
              className="dim small"
              style={{ marginLeft: 10, fontWeight: 400, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            >
              · {fullPath}
            </span>
            {cwd !== '' && (
              // 把执行目录切回仓库根（已经跑过的记录保留，只影响后面的命令）
              <Tooltip content={t('term.backToRootTitle')}>
                <button
                  className="mini"
                  style={{ marginLeft: 10, fontWeight: 400 }}
                  onClick={() => setCwd('')}
                >
                  {/* 回根目录 */}
                  {t('term.backToRoot')}
                </button>
              </Tooltip>
            )}
          </>
        }
        titleExtra={
          <Tooltip content={t('term.minimize')}>
            <button
              ref={minBtnRef}
              className="terminal-min"
              aria-label={t('term.minimize')}
              onClick={minimizeToBack}
            >
              {/* 一条 SVG 横线：不同系统字体/伪元素的粗细长度不可控，统一放到 ui/icons */}
              <IconMinimize size={24} />
            </button>
          </Tooltip>
        }
        width={880}
        height={560}
        onClose={requestClose}
        foot={
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
            <span className="dim small">
              {/* 空闲：快捷操作；执行中：说明可发送一行输入（复杂交互仍要用系统终端） */}
              {t(busy ? 'term.footHintBusy' : 'term.footHint')}
            </span>
            <span style={{ display: 'flex', gap: 8 }}>
              {entries.length > 0 && (
                // 清掉上面这些执行记录（本次会话内的）
                <Tooltip content={t('term.clearTitle')}>
                  <button
                    onClick={() => {
                      setEntries([]);
                      try {
                        sessionStorage.removeItem(ENTRIES_KEY);
                      } catch {
                        /* ignore */
                      }
                    }}
                  >
                    {/* 清空记录 */}
                    {t('term.clear')}
                  </button>
                </Tooltip>
              )}
              {/* 关闭 */}
              <button onClick={requestClose}>{t('common.close')}</button>
            </span>
          </div>
        }
      >
        {/* 输出区 */}
        <div
          ref={outRef}
          className="mono"
          style={{
            // flex:1 + minHeight:0 —— 吃掉 .body 的剩余空间，输入行才能**始终贴底**（弹窗拉高时也是）。
            // 第一版写死 380px，拉高弹窗后输入行就悬在中间、下面空一大片（用户带截图实报）
            flex: 1, minHeight: 0, overflow: 'auto', background: 'var(--panel)', borderRadius: 8,
            padding: '10px 12px', fontSize: 12.5, lineHeight: 1.65, whiteSpace: 'pre-wrap', wordBreak: 'break-all',
          }}
        >
          {!entries.length && (
            <div className="dim">
              {/* 输入要执行的 {bin} 命令，例如： */}
              <div>{t('term.emptyIntro')}</div>
              <div style={{ margin: '12px 0' }}>
                {examples.map(([cmd, desc]) => (
                  <div key={cmd} style={{ display: 'flex', gap: 18, lineHeight: 1.9 }}>
                    <span style={{ color: 'var(--accent)', minWidth: isSvn ? 130 : 210 }}>{cmd}</span>
                    <span>{desc}</span>
                  </div>
                ))}
              </div>
              {/* 不支持管道 / 重定向 / 串联；需要交互的命令（如 git rebase -i）请用系统终端。 */}
              <div>{t('term.emptyGuard')}</div>
            </div>
          )}
          {entries.map((e, i) => {
            const time = fmtElapsed(Math.round((e.elapsedMs ?? 0) / 1000));
            return (
            <div key={i} style={{ marginBottom: 10 }}>
              {/* 前缀**始终显示**（仓库名 [相对路径]，与标题栏一致）——用户要求根目录也显出来，
                  否则记录里只有相对路径、看不出是哪个仓库的；
                  前缀用暗色、命令用主题色，两者区分开（用户实报"颜色不要和命令一样"） */}
              <div style={{ color: 'var(--accent)' }}>
                <span style={{ color: 'var(--dim)' }}>
                  {/* 仓库 */}
                  {repoName || t('term.repoFallback')}
                  {e.dir ? `/${e.dir}` : ''}
                </span>{' '}
                $ {e.cmd}
              </div>
              {/* 执行摘要：服务端在推送上限之外单独保留的关键行/最后行——
                  编译脚本的成败、产物路径都在这里，不会被中间的警告/截断冲掉 */}
              {e.summary && (e.summary.key.length > 0 || e.summary.tail.length > 0) && (
                <details
                  open
                  style={{ margin: '6px 0', border: '1px solid var(--border)', borderRadius: 6, padding: '4px 8px', background: 'rgba(224,178,92,.08)' }}
                >
                  <summary style={{ cursor: 'pointer', color: 'var(--warn)', fontSize: 12 }}>{t('term.summary')}</summary>
                  <div className="mono small" style={{ marginTop: 4, maxHeight: 220, overflow: 'auto' }}>
                    {(e.summary.key.length > 0 ? e.summary.key.slice(-20) : e.summary.tail.slice(-12)).map((ln, k) => (
                      <div
                        key={k}
                        style={{ color: /error|fatal|failed|failure|denied|错误|失败|异常/i.test(ln) ? 'var(--err)' : undefined }}
                      >
                        {renderLine(ln)}
                      </div>
                    ))}
                  </div>
                  {e.summary.key.length > 0 && e.summary.tail.length > 0 && (
                    <details style={{ marginTop: 4 }}>
                      <summary className="dim small" style={{ cursor: 'pointer' }}>{t('term.summaryTail')}</summary>
                      <div className="mono small" style={{ marginTop: 4, maxHeight: 220, overflow: 'auto' }}>
                        {e.summary.tail.slice(-30).map((ln, k) => (
                          <div key={k}>{renderLine(ln)}</div>
                        ))}
                      </div>
                    </details>
                  )}
                </details>
              )}
              {/* 用 trim 判"有没有内容"：有些命令成功时只吐一个空行（如根目录下的 git rev-parse --show-prefix），
                  按非空字符串判会渲染出一个空白 div、用户看不到任何反馈 */}
              {/* 逐行渲染：状态码/diff 的着色是按行首判断的（见 renderLine）。
                  新记录按 segments **真实顺序**渲染 stdout/stderr；旧记录没有 segments，回退到分开渲染 */}
              {e.segments && e.segments.length > 0 ? (
                <div>
                  {e.segments.map((seg, k) => (
                    <div key={k} style={{ color: seg.dim ? 'var(--dim)' : seg.t === 'err' ? 'var(--err)' : 'var(--text)' }}>
                      {renderOutputLines(seg.text)}
                    </div>
                  ))}
                </div>
              ) : (
                <>
                  {e.stdout.trim() && (
                    <div style={{ color: 'var(--text)' }}>
                      {renderOutputLines(e.stdout)}
                    </div>
                  )}
                  {e.stderr.trim() && <div style={{ color: 'var(--err)' }}>{renderAnsi(e.stderr.replace(/\n$/, ''))}</div>}
                </>
              )}
              {/* 执行期间用户发给命令 stdin 的内容（管道没有回显，这里补上「→ 内容」） */}
              {e.inputs?.map((x, k) => (
                <div key={k} style={{ color: 'var(--accent)' }}>→ {x}</div>
              ))}
              {e.note && (
                <div style={{ color: e.rejected ? 'var(--dim)' : 'var(--warn)' }}>
                  ■ {e.note}
                  {/* 原因后面带上总耗时（如「已中断 · 耗时 2:13」） */}
                  {e.elapsedMs != null && <span style={{ color: 'var(--dim)' }}>{t('term.elapsedSuffix', { time })}</span>}
                </div>
              )}
              {/* 完成回执：**无论有没有输出**都给一行「✓ 执行完成，耗时 m:ss」。
                  原来有输出时什么都不显示——远程共享执行脚本后，用户要确认"跑完了、用了多久"（用户实报）。
                  运行中的记录不出回执（输出还会继续追加，末尾有"执行中"提示） */}
              {!e.note && !e.running && e.elapsedMs != null && (
                <div style={{ color: e.ok ? 'var(--ok)' : 'var(--warn)' }}>
                  {!e.ok
                    ? // 失败：统一给「执行失败」，不区分有没有输出（无输出时"命令没有输出"不够直接）
                      t('term.failWithElapsed', { time })
                    : e.stdout.trim() || e.stderr.trim()
                      ? t('term.doneWithElapsed', { time })
                      : t('term.doneNoOutput', { time })}
                </div>
              )}
              {/* 完整日志（服务端落盘，保留最近 10 次）：界面只显示头尾，需要全量时下载 */}
              {!e.running && e.logName && (
                <div style={{ marginTop: 4 }}>
                  <a className="small" href={`/api/terminal/log?name=${encodeURIComponent(e.logName)}`} download>
                    {t('term.downloadLog')}
                  </a>
                </div>
              )}
            </div>
            );
          })}
          {/* 执行中… 已用 {time}（Ctrl+C 可中断） */}
          {busy && <div className="dim">{t('term.running', { time: fmtElapsed(elapsed) })}</div>}
        </div>

        {/* Tab 补全候选（输入行上方；多候选时出现，↑↓ 选择、Tab/Enter 应用、Esc 关闭） */}
        {comp && comp.items.length > 0 && (
          <div className="term-complete" role="listbox">
            {comp.items.map((it, i) => (
              <div
                key={it.text}
                className={`term-complete-item${i === comp.idx ? ' active' : ''}`}
                // mousedown 而不是 click：先 preventDefault 阻止输入框 blur（blur 会关浮层，click 就丢了）
                onMouseDown={(e) => {
                  e.preventDefault();
                  applyCompItem(comp, i);
                }}
              >
                <span className="mono">{it.isDir ? `${it.text}/` : it.text}</span>
                {it.isDir ? <span className="dim small" style={{ marginLeft: 6 }}>{t('term.dirLabel')}</span> : null}
              </div>
            ))}
          </div>
        )}
        {/* 输入行 */}
        <div className="row" style={{ marginTop: 10, alignItems: 'center', gap: 8 }}>
          <span className="mono" style={{ color: 'var(--accent)', flexShrink: 0 }}>$</span>
          {/* type="text" 必须有：全局输入框样式挂在 input[type=text] 上，不写这属性就吃不到
              （第一版漏了，落成浏览器默认样子，又小又土 —— 用户实报"又丑又小"） */}
          <input
            ref={inputRef}
            type="text"
            className="mono"
            style={{ flex: 1 }}
            placeholder={busy ? t('term.runningInput', { time: fmtElapsed(elapsed) }) : t('term.inputPlaceholder')}
            // 执行中**不禁用**：输入框用来把内容发给运行中的命令（Enter 发送，不是排队执行新命令）
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setComp(null); // 输入变了：旧候选的替换边界作废
              if (cmdPreview) setCmdPreview(false);
            }}
            onKeyDown={onKeyDown}
            onFocus={() => setCmdPreview(true)}
            onBlur={() => {
              setCmdPreview(false);
              setComp(null); // 点浮层项已 preventDefault 阻止 blur，这里关掉是安全的
            }}
          />
          <button className="primary" disabled={!busy && !input.trim()} onClick={submit}>
            {/* 执行 / 发送（执行中输入框内容发给运行中的命令） */}
            {busy ? t('term.send') : t('term.run')}
          </button>
        </div>
        {sendErr && (
          <div className="small" style={{ color: 'var(--err)', marginTop: 6 }}>
            {sendErr}
          </div>
        )}
        {/* 命令预览（教学/透明层，与工具栏确认框的 confirmCmd 同一思路）：让人看清"回车后会真正执行什么" */}
        {cmdPreview && !busy && input.trim() && (
          <div className="dim small mono" style={{ marginTop: 6 }}>
            {/* 将执行： */}
            {t('term.preview')}
            {input.trim().split(/\s+/)[0] === 'git' ? 'git --no-pager ' : 'svn --non-interactive '}
            {input.trim().replace(/^\S+\s*/, '')}
          </div>
        )}
      </ModalShell>

      {cfm && (
        <ConfirmModal
          // ⚠ 危险命令
          title={t('term.danger.title')}
          danger
          // 仍要执行
          confirmLabel={t('term.danger.confirm')}
          width={520}
          message={
            <>
              <div style={{ marginBottom: 8 }}>{cfm.reason}</div>
              <div className="dim small">
                {/* 当前有 {n} 个文件未提交。 / 当前工作区没有未提交的改动。 */}
                {cfm.changed > 0 ? t('term.danger.changed', { n: cfm.changed }) : t('term.danger.clean')}
              </div>
            </>
          }
          confirmCmd={cfm.cmd}
          onConfirm={() => {
            const c = cfm;
            setCfm(null);
            void runCmd(c.cmd); // 已确认（当前服务端不拦截危险命令，保留确认入口以备恢复）
          }}
          onCancel={() => setCfm(null)}
        />
      )}

      {/* 命令执行中关闭：先确认（关闭会中断正在跑的命令） */}
      {closeAsk && (
        <ConfirmModal
          title={t('term.closeBusyTitle')}
          message={t('term.closeBusyMsg')}
          confirmLabel={t('term.closeBusyConfirm')}
          danger
          onConfirm={() => {
            setCloseAsk(false);
            // 真关闭 = 中断命令；后台任务一并取消（任务面板显示已取消）
            if (taskRef.current) {
              cancelTask(taskRef.current.id);
              taskRef.current = null;
            }
            abortRef.current?.abort(); // 中断流式请求 → 服务端 res close → 杀进程组
            props.onClose();
          }}
          onCancel={() => setCloseAsk(false)}
        />
      )}
    </>
  );
}
