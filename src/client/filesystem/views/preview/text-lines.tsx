/** 原文预览的逐行渲染：行号 + 语法高亮；搜索命中/当前匹配/跳转行高亮。 */
import React from 'react';
import { highlightLineCached, langOf } from '../../../shared/highlight.js';

export function TextLines(props: {
  lines: string[];
  fileName: string;
  searchActive: boolean;
  matches: { line: number; col: number }[];
  matchIdx: number;
  jumpLine?: number;
  /** 行号 → DOM 的引用表（搜索定位/跳转滚动用，按原始行下标存） */
  previewRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
}) {
  const { lines, fileName, searchActive, matches, matchIdx, jumpLine, previewRefs } = props;
  return (
    <>
      {lines.map((line, i) => {
        const isHit = searchActive && matches.some((m) => m.line === i);
        const isCur = isHit && matches[matchIdx % Math.max(1, matches.length)]?.line === i;
        const isJump = jumpLine != null && i === jumpLine - 1;
        return (
          <div
            key={i}
            ref={(el) => {
              if (el) previewRefs.current.set(i, el);
            }}
            className={`pv-line ${isHit ? 'pv-hit' : ''} ${isCur ? 'pv-cur' : ''} ${isJump ? 'pv-jump' : ''}`}
          >
            <span className="sb-no">{i + 1}</span>
            <span className="pv-src" dangerouslySetInnerHTML={{ __html: highlightLineCached(line, langOf(fileName)) }} />
          </div>
        );
      })}
    </>
  );
}
