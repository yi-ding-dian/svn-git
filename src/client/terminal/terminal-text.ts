/** 终端文本处理（纯函数，无 React）：输出裁剪、片段截断、重复折叠、耗时格式化。 */
import { t } from '../../shared/i18n/index.js';
import type { Seg } from './terminal-types.js';

/** 单条输出：保留开头 + 最新尾部，中间省略。
 *  大输出（构建日志/测试）只渲染有界窗口，运行时不会越跑越卡；最新结果始终可见。 */
export const OUT_HEAD = 1000;
export const OUT_TAIL = 19000;
/** 单条最多渲染的行数（极长的小行长输出兜底） */
export const OUT_MAX_LINES = 3000;

/** 秒 → mm:ss（执行中计时显示） */
export function fmtElapsed(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** 保留前 n 字符（跨段，丢弃之后的内容） */
export function truncateSegsEnd(segs: Seg[], n: number): Seg[] {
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
export function truncateSegsStart(segs: Seg[], n: number): Seg[] {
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
export function clipSegments(segs: Seg[]): Seg[] {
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

  const kept = head.reduce((n, s) => n + s.text.length, 0) + tail.reduce((n, s) => n + s.text.length, 0);
  return [...head, { t: 'out', text: `\n${t('term.outputOmitted', { n: total - kept })}\n`, dim: true }, ...tail];
}

/** 单条字符串的头尾裁剪（记录落盘用，与 clipSegments 同规则） */
export function clip(s: string): string {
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

/** 从最近输出中找出输入对应的选项描述（纯数字 / 单字母输入）。
 *  脚本的选项通常打印在输出里（`4) 全量编译…` / `[a] 选项A` / `4. 描述`），
 *  发送输入时用它给回显带上含义：`→ 4 · 全量编译…`。
 *  只处理纯编号/单字母输入；y/n、路径、密码等原样返回 null（调用方保持原回显）。 */
export function optionDescOf(input: string, recent: string): string | null {
  const v = input.trim();
  if (!/^\d{1,2}$/.test(v) && !/^[a-zA-Z]$/.test(v)) return null;
  // 脚本可能给选项上色：先剥 ANSI，再按行解析
  // eslint-disable-next-line no-control-regex -- 要匹配的就是 ESC(0x1b) 本身，不用控制字符没法写这个正则
  const plain = recent.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const esc = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 支持 `4)` `[4]` `4.` `4:` `4、`；分隔符必须存在，避免把「4 个文件」当成选项
  const re = new RegExp(`^\\s*[\\[\\(（]?${esc}[\\]\\)）\\.:：、][\\s:：]*(.+)$`, 'i');
  const lines = plain.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = re.exec(lines[i]!);
    if (!m) continue;
    const desc = m[1]!.trim();
    if (!desc) continue;
    return desc.length > 80 ? `${desc.slice(0, 80)}…` : desc;
  }
  return null;
}

/** 连续重复块折叠：检测周期 1~3 的重复（Qt 警告常是两句交替重复），连续 ≥3 次折成一次 + ×N */
export function collapseRepeats(lines: string[]): { text: string; count?: number }[] {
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
