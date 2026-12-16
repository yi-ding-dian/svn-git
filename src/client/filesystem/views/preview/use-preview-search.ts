/** 预览内搜索：原文/编辑草稿共用的匹配计算 + 下一个匹配跳转（原文滚到行 / 编辑器选中词）。 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { InlineEditorHandle } from '../../../ui/inline-editor.js';

export function usePreviewSearch(opts: {
  rel: string;
  /** 搜索源：编辑态是草稿文本（InlineEditor 实时上报），浏览态是当前显示文本 */
  source: string;
  /** 是否编辑态（决定下一个匹配跳到编辑器还是原文行） */
  editing: boolean;
  editorRef: React.RefObject<InlineEditorHandle | null>;
  previewRefs: React.MutableRefObject<Map<number, HTMLDivElement>>;
}) {
  const { rel, source, editing, editorRef, previewRefs } = opts;
  const [searchQ, setSearchQ] = useState('');
  const [searchActive, setSearchActive] = useState(false);
  const [matchIdx, setMatchIdx] = useState(0);

  // 换文件：关闭搜索并清空查询
  useEffect(() => {
    setSearchActive(false);
    setSearchQ('');
    setMatchIdx(0);
  }, [rel]);

  const matches = useMemo(() => {
    if (!searchActive || !searchQ.trim()) return [] as { line: number; col: number }[];
    const q = searchQ.toLowerCase();
    const out: { line: number; col: number }[] = [];
    source.split('\n').forEach((l, i) => {
      const col = l.toLowerCase().indexOf(q);
      if (col >= 0) out.push({ line: i, col });
    });
    return out;
  }, [source, searchActive, searchQ]);

  const goNextMatch = useCallback(() => {
    if (matches.length === 0) return;
    const next = (matchIdx + 1) % matches.length;
    setMatchIdx(next);
    const m = matches[next]!;
    if (editing) {
      // 编辑态：选中草稿里的匹配词 + 滚动居中 + 行脉冲（见 InlineEditor.selectMatch）
      editorRef.current?.selectMatch(m.line + 1, m.col, searchQ.length);
      return;
    }
    const el = previewRefs.current.get(m.line);
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [matches, matchIdx, searchQ, editing, editorRef, previewRefs]);

  /** 编辑态搜索高亮：命中行集合 + 当前行；词级高亮由 InlineEditor 的高亮层常亮显示
   *  （textarea 字形透明，不依赖焦点，跳到哪一行都一直看得到匹配词） */
  const editSearch = useMemo(() => {
    if (!searchActive || !searchQ.trim()) return undefined;
    return {
      query: searchQ,
      hitLines: new Set(matches.map((m) => m.line)),
      activeLine: matches[matchIdx]?.line ?? -1,
    };
  }, [searchActive, searchQ, matches, matchIdx]);

  return { searchQ, setSearchQ, searchActive, setSearchActive, matchIdx, setMatchIdx, matches, goNextMatch, editSearch };
}
