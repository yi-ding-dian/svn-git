/** 终端输出渲染（纯展示，无状态）：行首着色、ANSI SGR、重复折叠后的逐行输出。 */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import { collapseRepeats, OUT_MAX_LINES } from './terminal-text.js';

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
export function renderLine(line: string): React.ReactNode {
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
 *  其余 CSI 序列（如清行的 `\x1b[K]`）**一律吃掉** —— 留着会在 pre 里显示成 `^[[K` 这种乱字符。 */
export function renderAnsi(text: string): React.ReactNode {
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
      </span>,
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

/** 逐行渲染输出（尾部优先）：行数超限只渲染最后 OUT_MAX_LINES 行，并标注前面省略的行数；
 *  连续重复块折叠（见 collapseRepeats），避免 Qt 之类的大段重复警告淹没尾部。 */
export function renderOutputLines(text: string): React.ReactNode[] {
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
