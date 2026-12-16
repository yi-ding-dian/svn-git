/** Markdown 渲染预览：marked 输出原生标签。
 *  事件代理：点击正文图片 → 通知上层放大灯箱；点击代码块右上角「复制」→ 复制该块代码并短暂反馈。 */
import React from 'react';
import { t } from '../../../../shared/i18n/index.js';
import { renderMarkdown } from '../../../shared/markdown.js';

export function MarkdownPreview(props: {
  text: string;
  /** 源文件相对路径（图片/链接相对地址由它的目录算 baseDir） */
  rel: string;
  bodyRef: React.Ref<HTMLDivElement>;
  /** 点击渲染内容里的图片：交给上层灯箱 */
  onImageClick: (src: string) => void;
}) {
  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (el.tagName === 'IMG') {
      props.onImageClick((el as HTMLImageElement).src);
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
  return (
    <div
      className="md-render"
      ref={props.bodyRef}
      onClick={onClick}
      dangerouslySetInnerHTML={{
        __html: renderMarkdown(props.text, {
          baseDir: props.rel.includes('/') ? props.rel.slice(0, props.rel.lastIndexOf('/')) : '',
          copyBtn: true, // 代码块右上角带「复制」按钮（点击在 onClick 代理处理）
        }),
      }}
    />
  );
}
