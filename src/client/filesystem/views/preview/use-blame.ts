/** 预览的「追溯（Blame）」：状态、按修改人筛选、行悬浮提交说明（按版本缓存 + rAF 移动浮层）。
 *  渲染（行/筛选条/浮层）留在 preview-pane，本 hook 只管数据与交互状态。 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { get } from '../../../shared/api.js';
import type { BlameLine } from './blame-lines.js';

/** 追溯日期列配色：按日期序号在色环上按**黄金角**取色——相邻日期的颜色差得最开，
 *  同一天永远同色；固定 S/L（低饱和暗色）保证 5 个浅色主题下都够对比度、又不抢语法高亮 */
function blameDateColor(index: number): string {
  return `hsl(${((index * 137.508) % 360).toFixed(1)}, 55%, 34%)`;
}

export interface BlameTip {
  x: number;
  y: number;
  rev: string;
  author: string;
  date: string;
  msg?: string;
}

export function useBlame(opts: { rel: string; onError: (msg: string) => void }) {
  const { rel, onError } = opts;
  const [blameMode, setBlameMode] = useState(false);
  const [blameData, setBlameData] = useState<BlameLine[]>([]);
  /** 追溯行悬浮：版本/作者/日期 + 提交说明（按 rev 缓存，悬浮时才取） */
  const [blameTip, setBlameTip] = useState<BlameTip | null>(null);
  const blameMsgCache = useRef(new Map<string, string>());
  const blameMsgLoading = useRef(new Set<string>());
  /** 浮层位置直接改 DOM（高频 mousemove 不 setState，避免整块预览重渲染） */
  const blameTipEl = useRef<HTMLDivElement | null>(null);
  const blameTipPos = useRef({ x: 0, y: 0 });
  const blameTipRaf = useRef(0);
  /** 追溯的修改人筛选：空集 = 不过滤（默认显示所有人的代码）；可多选，点一次加、再点一次取消 */
  const [authorFilter, setAuthorFilter] = useState<Set<string>>(new Set());

  // 换文件：重置追溯状态与筛选
  useEffect(() => {
    setBlameMode(false);
    setBlameData([]);
    setAuthorFilter(new Set());
  }, [rel]);

  /** 追溯日期 → 颜色：同一天同色；按日期先后取色，相邻两天必然不同色 */
  const blameDateColors = useMemo(() => {
    const dates = [...new Set(blameData.map((b) => b.date).filter(Boolean))].sort();
    const map = new Map<string, string>();
    dates.forEach((d, i) => map.set(d, blameDateColor(i)));
    return map;
  }, [blameData]);
  /** 修改人 + 各自改了行数（筛选条上的筹码；按行数从多到少） */
  const blameAuthors = useMemo(() => {
    const counts = new Map<string, number>();
    for (const b of blameData) counts.set(b.author, (counts.get(b.author) ?? 0) + 1);
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([author, count]) => ({ author, count }));
  }, [blameData]);
  /** 筛选后实际渲染的行（带原始下标：搜索定位的 ref / 匹配都用它）。
   *  日期"只显示一次"要按**可见行**判断——否则被隐藏那行是当天第一行时，日期会整块消失 */
  const blameVisible = useMemo(
    () => blameData.map((b, i) => ({ b, i })).filter(({ b }) => authorFilter.size === 0 || authorFilter.has(b.author)),
    [blameData, authorFilter],
  );
  const blameShownCount = blameVisible.length;
  /** 追溯「版本+作者」列宽：按当前文件最长的一条自适应（上限 140px，保持原长作者布局）。
   *  固定 140px 是按 Git 长作者设计的，SVN 的短作者（如 wuqd）右边会空出一大片（用户实报）。
   *  用 ch 单位：等宽字体下 1 个 ASCII ≈ 1ch，全角字符按 2ch 计，跟随用户字体大小。 */
  const blameMetaWidth = useMemo(() => {
    let cells = 0;
    for (const b of blameData) {
      const text = `${b.rev} ${b.author}`;
      let n = 0;
      for (const ch of text) n += /[⺀-鿿＀-￯]/.test(ch) ? 2 : 1;
      cells = Math.max(cells, n);
    }
    return `min(140px, ${Math.max(5, cells + 1)}ch)`;
  }, [blameData]);
  /** 点筹码：没选就加上、已选就取消（多选叠加） */
  const toggleAuthor = useCallback((author: string) => {
    setAuthorFilter((prev) => {
      const next = new Set(prev);
      if (next.has(author)) next.delete(author);
      else next.add(author);
      return next;
    });
  }, []);

  /** 浮层位置跟随鼠标（只改 DOM，不触发渲染） */
  const moveBlameTip = () => {
    blameTipRaf.current = 0;
    const el = blameTipEl.current;
    if (!el) return;
    const left = Math.min(blameTipPos.current.x + 14, Math.max(8, window.innerWidth - 440));
    const top = Math.min(blameTipPos.current.y + 18, Math.max(8, window.innerHeight - 180));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  };

  /** 追溯行悬浮（事件委托）：只在**左侧信息列**（时间/版本/作者/行号）显示提交说明；
   *  鼠标落在代码文本区（.pv-src）或行外时隐藏 */
  const onBlameMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!blameMode) return;
    const target = e.target as HTMLElement;
    const el = target.closest<HTMLElement>('[data-blame-rev]');
    if (!el || target.closest('.pv-src')) {
      setBlameTip(null);
      return;
    }
    const rev = el.dataset.blameRev ?? '';
    const author = el.dataset.blameAuthor ?? '';
    const date = el.dataset.blameDate ?? '';
    blameTipPos.current = { x: e.clientX, y: e.clientY };
    const cached = blameMsgCache.current.get(rev);
    setBlameTip((cur) =>
      // 同一行：位置交给 rAF 直接改 DOM，状态不变化（避免高频重渲染）
      cur && cur.rev === rev ? cur : { x: e.clientX, y: e.clientY, rev, author, date, msg: cached },
    );
    if (!blameTipRaf.current) blameTipRaf.current = requestAnimationFrame(moveBlameTip);
    if (cached === undefined && !blameMsgLoading.current.has(rev)) {
      blameMsgLoading.current.add(rev);
      void get
        .commitMessage(rev)
        .then((r) => blameMsgCache.current.set(rev, r.message ?? ''))
        .catch(() => blameMsgCache.current.set(rev, ''))
        .finally(() => {
          blameMsgLoading.current.delete(rev);
          setBlameTip((cur) => (cur && cur.rev === rev ? { ...cur, msg: blameMsgCache.current.get(rev) ?? '' } : cur));
        });
    }
  };
  const hideBlameTip = () => setBlameTip(null);
  // 退出追溯 / 关闭预览时清掉浮层与未执行的 rAF
  useEffect(() => {
    if (blameMode) return;
    setBlameTip(null);
    if (blameTipRaf.current) {
      cancelAnimationFrame(blameTipRaf.current);
      blameTipRaf.current = 0;
    }
  }, [blameMode]);
  useEffect(
    () => () => {
      if (blameTipRaf.current) cancelAnimationFrame(blameTipRaf.current);
    },
    [],
  );

  /** 追溯（Blame）：逐行标注提交/作者 */
  const toggleBlame = useCallback(async () => {
    if (blameMode) {
      setBlameMode(false);
      return;
    }
    try {
      const r = await get.blame(rel);
      setBlameData(r.lines);
      setBlameMode(true);
    } catch (err) {
      onError((err as Error).message);
    }
  }, [blameMode, rel, onError]);

  return {
    blameMode,
    blameData,
    blameTip,
    blameTipEl,
    authorFilter,
    setAuthorFilter,
    blameDateColors,
    blameAuthors,
    blameVisible,
    blameShownCount,
    blameMetaWidth,
    toggleAuthor,
    onBlameMove,
    hideBlameTip,
    toggleBlame,
  };
}
