/** Markdown 渲染预览：marked 输出原生标签。
 *  事件代理：点击正文图片 → 通知上层放大灯箱；点击代码块右上角「复制」→ 复制该块代码并短暂反馈。
 *  预览内搜索：在渲染后的 DOM 里给命中词包 <mark> 并滚到当前项（正文是渲染结果，没有源码行 DOM 可定位）。 */
import React, { useCallback, useEffect, useRef } from 'react';
import { t } from '../../../../shared/i18n/index.js';
import { renderMarkdown } from '../../../shared/markdown.js';
import { SEARCH_MARK_CLASS, clearSearchMarks, markSearchHits } from './dom-search.js';

export function MarkdownPreview(props: {
  text: string;
  /** 源文件相对路径（图片/链接相对地址由它的目录算 baseDir） */
  rel: string;
  bodyRef: React.Ref<HTMLDivElement>;
  /** 点击渲染内容里的图片：交给上层灯箱 */
  onImageClick: (src: string) => void;
  /** 预览内搜索词（空 = 不搜索）；当前匹配序号（0-based，按命中数取模） */
  searchQuery?: string;
  searchActive?: number;
  /** 命中总数上报（上层据此显示计数/控制「下一个」） */
  onSearchHits?: (count: number) => void;
}) {
  const { text, rel, bodyRef, onImageClick, searchQuery, searchActive, onSearchHits } = props;
  const hostRef = useRef<HTMLDivElement | null>(null);
  /** 同时维护本地 ref 与外层回调 ref（目录提取依赖外层 ref，搜索高亮依赖本地 ref） */
  const setRef = useCallback(
    (el: HTMLDivElement | null) => {
      hostRef.current = el;
      if (typeof bodyRef === 'function') bodyRef(el);
      else if (bodyRef && typeof bodyRef === 'object') {
        (bodyRef as React.MutableRefObject<HTMLDivElement | null>).current = el;
      }
    },
    [bodyRef],
  );
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (el.tagName === 'IMG') {
      onImageClick((el as HTMLImageElement).src);
      return;
    }
    if (!el.classList.contains('md-copy')) return;
    const code = el.closest('pre')?.querySelector('code')?.textContent ?? '';
    void navigator.clipboard?.writeText(code).then(() => {
      // 就地反馈：按钮短暂变「已复制」，1.5 秒后复原
      el.textContent = t('fs.pv.copied');
      el.classList.add('copied');
      setTimeout(() => {
        el.textContent = t('fs.pv.copyCode');
        el.classList.remove('copied');
      }, 1500);
    });
  };
  /** 搜索高亮：正文渲染（text 变化会重设 innerHTML）或查询/当前项变化后重新套用，
   *  并把当前命中项滚到视口中间；上层点「下一个」只改 activeIndex，定位由这里做 */
  useEffect(() => {
    const root = hostRef.current;
    if (!root) return;
    clearSearchMarks(root);
    const q = (searchQuery ?? '').trim();
    if (!q) {
      onSearchHits?.(0);
      return;
    }
    const hits = markSearchHits(root, q, searchActive ?? 0);
    onSearchHits?.(hits);
    root
      .querySelector<HTMLElement>(`mark.${SEARCH_MARK_CLASS}.active`)
      ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [text, searchQuery, searchActive, onSearchHits]);
  return (
    <div
      className="md-render"
      ref={setRef}
      onClick={onClick}
      dangerouslySetInnerHTML={{
        __html: renderMarkdown(text, {
          baseDir: rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '',
          copyBtn: true, // 代码块右上角带「复制」按钮（点击在 onClick 代理处理）
        }),
      }}
    />
  );
}
