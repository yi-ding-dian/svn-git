/** 终端输入栏：补全候选浮层、命令输入、执行/发送按钮、发送错误、命令预览。
 *
 *  纯展示 + 回调：输入状态与执行逻辑仍在 terminal.tsx（后续可再抽 hook）。
 */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import { fmtElapsed } from './terminal-text.js';
import type { Completion } from './terminal-types.js';

export function TerminalInputBar(props: {
  input: string;
  setInput: (v: string) => void;
  inputRef: React.RefObject<HTMLInputElement>;
  busy: boolean;
  elapsed: number;
  comp: Completion | null;
  applyCompItem: (c: Completion, idx: number) => void;
  clearComp: () => void;
  cmdPreview: boolean;
  setCmdPreview: (v: boolean) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
  submit: () => void;
  sendErr: string;
}) {
  return (
    <>
      {/* Tab 补全候选（输入行上方；多候选时出现，↑↓ 选择、Tab/Enter 应用、Esc 关闭） */}
      {props.comp && props.comp.items.length > 0 && (
        <div className="term-complete" role="listbox">
          {props.comp.items.map((it, i) => (
            <div
              key={it.text}
              className={`term-complete-item${i === props.comp!.idx ? ' active' : ''}`}
              // mousedown 而不是 click：先 preventDefault 阻止输入框 blur（blur 会关浮层，click 就丢了）
              onMouseDown={(e) => {
                e.preventDefault();
                props.applyCompItem(props.comp!, i);
              }}
            >
              <span className="mono">{it.isDir ? `${it.text}/` : it.text}</span>
              {it.isDir ? (
                <span className="dim small" style={{ marginLeft: 6 }}>
                  {t('term.dirLabel')}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      )}
      {/* 输入行 */}
      <div className="row" style={{ marginTop: 10, alignItems: 'center', gap: 8 }}>
        <span className="mono" style={{ color: 'var(--accent)', flexShrink: 0 }}>
          $
        </span>
        {/* type="text" 必须有：全局输入框样式挂在 input[type=text] 上，不写这属性就吃不到
            （第一版漏了，落成浏览器默认样子，又小又土 —— 用户实报"又丑又小"） */}
        <input
          ref={props.inputRef}
          type="text"
          className="mono"
          style={{ flex: 1 }}
          placeholder={props.busy ? t('term.runningInput', { time: fmtElapsed(props.elapsed) }) : t('term.inputPlaceholder')}
          // 执行中**不禁用**：输入框用来把内容发给运行中的命令（Enter 发送，不是排队执行新命令）
          value={props.input}
          onChange={(e) => {
            props.setInput(e.target.value);
            props.clearComp(); // 输入变了：旧候选的替换边界作废
            if (props.cmdPreview) props.setCmdPreview(false);
          }}
          onKeyDown={props.onKeyDown}
          onFocus={() => props.setCmdPreview(true)}
          onBlur={() => {
            props.setCmdPreview(false);
            props.clearComp(); // 点浮层项已 preventDefault 阻止 blur，这里关掉是安全的
          }}
        />
        <button className="primary" disabled={!props.busy && !props.input.trim()} onClick={props.submit}>
          {/* 执行 / 发送（执行中输入框内容发给运行中的命令） */}
          {props.busy ? t('term.send') : t('term.run')}
        </button>
      </div>
      {props.sendErr && (
        <div className="small" style={{ color: 'var(--err)', marginTop: 6 }}>
          {props.sendErr}
        </div>
      )}
      {/* 命令预览（教学/透明层，与工具栏确认框的 confirmCmd 同一思路）：让人看清"回车后会真正执行什么" */}
      {props.cmdPreview && !props.busy && props.input.trim() && (
        <div className="dim small mono" style={{ marginTop: 6 }}>
          {/* 将执行： */}
          {t('term.preview')}
          {props.input.trim().split(/\s+/)[0] === 'git' ? 'git --no-pager ' : 'svn --non-interactive '}
          {props.input.trim().replace(/^\S+\s*/, '')}
        </div>
      )}
    </>
  );
}
