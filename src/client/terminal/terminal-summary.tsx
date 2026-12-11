/** 终端执行摘要：服务端在推送上限之外单独保留的关键行 + 最后一段输出。
 *
 *  为什么单独成文件：terminal.tsx 只负责执行与布局；摘要的折叠、放大查看、复制
 *  是一块独立的展示逻辑（还带一个覆盖式浮层），拆出来避免主组件继续膨胀。
 */
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { t } from '../../shared/i18n/index.js';
import { copyText } from '../shared/clipboard.js';
import { renderLine } from './terminal-ansi.js';
import type { TerminalSummary } from './terminal-types.js';

/** 关键行的错误着色（与后端 KEY_RE 的语义对齐） */
const ERROR_RE = /error|fatal|failed|failure|denied|错误|失败|异常/i;

export function SummaryBlock(props: { summary: TerminalSummary }) {
  const { summary } = props;
  /** 放大查看的行（null = 未打开） */
  const [expanded, setExpanded] = useState<string[] | null>(null);

  if (summary.key.length === 0 && summary.tail.length === 0) return null;

  return (
    <>
      <details
        open
        style={{
          margin: '6px 0',
          border: '1px solid var(--border)',
          borderRadius: 6,
          padding: '4px 8px',
          background: 'rgba(224,178,92,.08)',
        }}
      >
        <summary style={{ cursor: 'pointer', color: 'var(--warn)', fontSize: 12 }}>{t('term.summary')}</summary>
        <div className="mono small" style={{ marginTop: 4, maxHeight: 220, overflow: 'auto' }}>
          {(summary.key.length > 0 ? summary.key.slice(-30) : summary.tail.slice(-12)).map((ln, k) => (
            <div key={k} style={{ color: ERROR_RE.test(ln) ? 'var(--err)' : undefined }}>
              {renderLine(ln)}
            </div>
          ))}
        </div>
        {summary.key.length > 0 && summary.tail.length > 0 && (
          <details style={{ marginTop: 4 }}>
            <summary className="dim small" style={{ cursor: 'pointer' }}>
              {t('term.summaryTail')}
              <button
                className="mini"
                style={{ marginLeft: 8 }}
                onClick={(ev) => {
                  // 阻止 details 展开/收起，只打开放大查看
                  ev.preventDefault();
                  ev.stopPropagation();
                  setExpanded(summary.tail.slice(-50));
                }}
              >
                ⤢ {t('term.tailExpand')}
              </button>
            </summary>
            <div className="mono small" style={{ marginTop: 4, maxHeight: 220, overflow: 'auto' }}>
              {summary.tail.slice(-50).map((ln, k) => (
                <div key={k}>{renderLine(ln)}</div>
              ))}
            </div>
          </details>
        )}
      </details>
      {expanded && <TailViewer lines={expanded} onClose={() => setExpanded(null)} />}
    </>
  );
}

/** 最后一段输出的放大查看：覆盖式浮层，右下角可拖拽调整大小，Esc/关闭收缩回去 */
function TailViewer(props: { lines: string[]; onClose: () => void }) {
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle');

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [props.onClose]);

  const copy = () => {
    void copyText(props.lines.join('\n')).then((ok) => {
      setCopyState(ok ? 'ok' : 'fail');
      window.setTimeout(() => setCopyState('idle'), 1800);
    });
  };

  return createPortal(
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 2000,
        background: 'rgba(0,0,0,.35)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
      onClick={props.onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: '85vw',
          height: '75vh',
          minWidth: 420,
          minHeight: 240,
          maxWidth: '95vw',
          maxHeight: '90vh',
          resize: 'both',
          overflow: 'auto',
          background: 'var(--panel)',
          border: '1px solid var(--border)',
          borderRadius: 10,
          boxShadow: '0 12px 40px rgba(0,0,0,.3)',
          padding: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div className="row" style={{ gap: 8, flexShrink: 0 }}>
          <span style={{ fontWeight: 600 }}>{t('term.tailViewerTitle', { n: props.lines.length })}</span>
          <span className="grow" />
          <button className="mini" onClick={copy}>
            {copyState === 'ok' ? t('term.copied') : copyState === 'fail' ? t('term.copyFailed') : t('term.copyAll')}
          </button>
          <button className="mini" onClick={props.onClose}>
            {t('common.close')}
          </button>
        </div>
        <div
          className="mono small"
          style={{ flex: 1, minHeight: 0, overflow: 'auto', whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}
        >
          {props.lines.map((ln, i) => (
            <div key={i}>{ln || ' '}</div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
