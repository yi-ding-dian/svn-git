/** 追溯（Blame）逐行渲染：日期列（同一天只显示一次）+ 版本/作者 + 行号 + 语法高亮；
 *  搜索命中/当前匹配/跳转行高亮；带 data-blame-* 供宿主的悬浮提交说明（事件委托）读取。 */
import React from 'react';
import { highlightLineCached, langOf } from '../../../shared/highlight.js';

export interface BlameLine {
  rev: string;
  author: string;
  date: string;
  line: number;
  text: string;
}

export function BlameLines(props: {
  /** 按修改人筛选后的可见行：b = 追溯数据，i = 原始行下标（0-based） */
  visible: { b: BlameLine; i: number }[];
  fileName: string;
  /** 日期 → 颜色（同一天同色） */
  dateColors: Map<string, string>;
  /** 「版本+作者」列宽（按最长内容自适应） */
  metaWidth: string;
  searchActive: boolean;
  matches: { line: number; col: number }[];
  matchIdx: number;
  jumpLine?: number;
  previewRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
}) {
  const { visible, fileName, dateColors, metaWidth, searchActive, matches, matchIdx, jumpLine, previewRefs } = props;
  return (
    <>
      {visible.map(({ b, i }, vi) => {
        const isHit = searchActive && matches.some((m) => m.line === i);
        const isCur = isHit && matches[matchIdx % Math.max(1, matches.length)]?.line === i;
        const isJump = jumpLine != null && i === jumpLine - 1;
        const prevDate = visible[vi - 1]?.b.date;
        return (
          <div
            key={i}
            ref={(el) => {
              if (el) previewRefs.current.set(i, el);
            }}
            className={`pv-line ${isHit ? 'pv-hit' : ''} ${isCur ? 'pv-cur' : ''} ${isJump ? 'pv-jump' : ''}`}
            data-blame-rev={b.rev}
            data-blame-author={b.author}
            data-blame-date={b.date || undefined}
          >
            {/* 日期列：同一批（同一天连着）只在第一行显示，其余留空保持对齐；
                颜色按日期区分，同一天永远同色 */}
            <span className="blame-date" style={{ color: b.date ? dateColors.get(b.date) : undefined }}>
              {b.date && prevDate !== b.date ? b.date : ''}
            </span>
            <span className="blame-meta" style={{ width: metaWidth }}>{b.rev} {b.author}</span>
            {/* 行号紧挨代码（.blame-no 收窄了列宽，别在作者和代码间留一大条空白） */}
            <span className="sb-no blame-no">{b.line}</span>
            {/* pv-src：white-space: pre-wrap —— 不加这层类，溯源视图的缩进/连续空格会被 HTML 折叠 */}
            <span className="pv-src" dangerouslySetInnerHTML={{ __html: highlightLineCached(b.text, langOf(fileName)) }} />
          </div>
        );
      })}
    </>
  );
}
