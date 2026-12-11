/** 单条执行记录：命令行前缀、执行摘要、输出、stdin 回显、耗时与日志下载。
 *
 *  纯展示组件：状态与执行逻辑都在 terminal.tsx，方便后续再拆执行 hook。
 */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import { renderAnsi, renderOutputLines } from './terminal-ansi.js';
import { SummaryBlock } from './terminal-summary.js';
import { fmtElapsed } from './terminal-text.js';
import type { Entry } from './terminal-types.js';

export function TerminalEntryView(props: { entry: Entry; repoName: string }) {
  const e = props.entry;
  const time = fmtElapsed(Math.round((e.elapsedMs ?? 0) / 1000));
  return (
    <div style={{ marginBottom: 10 }}>
      {/* 前缀**始终显示**（仓库名 [相对路径]，与标题栏一致）——用户要求根目录也显出来，
          否则记录里只有相对路径、看不出是哪个仓库的；
          前缀用暗色、命令用主题色，两者区分开（用户实报"颜色不要和命令一样"） */}
      <div style={{ color: 'var(--accent)' }}>
        <span style={{ color: 'var(--dim)' }}>
          {/* 仓库 */}
          {props.repoName || t('term.repoFallback')}
          {e.dir ? `/${e.dir}` : ''}
        </span>{' '}
        $ {e.cmd}
      </div>
      {/* 执行摘要：服务端在推送上限之外单独保留的关键行/最后行——
          编译脚本的成败、产物路径都在这里，不会被中间的警告/截断冲掉 */}
      {e.summary && <SummaryBlock summary={e.summary} />}
      {/* 用 trim 判"有没有内容"：有些命令成功时只吐一个空行（如根目录下的 git rev-parse --show-prefix），
          按非空字符串判会渲染出一个空白 div、用户看不到任何反馈 */}
      {/* 逐行渲染：状态码/diff 的着色是按行首判断的（见 renderLine）。
          新记录按 segments **真实顺序**渲染 stdout/stderr；旧记录没有 segments，回退到分开渲染 */}
      {e.segments && e.segments.length > 0 ? (
        <div>
          {e.segments.map((seg, k) => (
            <div key={k} style={{ color: seg.dim ? 'var(--dim)' : seg.t === 'err' ? 'var(--err)' : 'var(--text)' }}>
              {renderOutputLines(seg.text)}
            </div>
          ))}
        </div>
      ) : (
        <>
          {e.stdout.trim() && <div style={{ color: 'var(--text)' }}>{renderOutputLines(e.stdout)}</div>}
          {e.stderr.trim() && <div style={{ color: 'var(--err)' }}>{renderAnsi(e.stderr.replace(/\n$/, ''))}</div>}
        </>
      )}
      {/* 执行期间用户发给命令 stdin 的内容（管道没有回显，这里补上「→ 内容」） */}
      {e.inputs?.map((x, k) => (
        <div key={k} style={{ color: 'var(--accent)' }}>
          → {x}
        </div>
      ))}
      {e.note && (
        <div style={{ color: e.rejected ? 'var(--dim)' : 'var(--warn)' }}>
          ■ {e.note}
          {/* 原因后面带上总耗时（如「已中断 · 耗时 2:13」） */}
          {e.elapsedMs != null && <span style={{ color: 'var(--dim)' }}>{t('term.elapsedSuffix', { time })}</span>}
        </div>
      )}
      {/* 完成回执：**无论有没有输出**都给一行「✓ 执行完成，耗时 m:ss」。
          原来有输出时什么都不显示——远程共享执行脚本后，用户要确认"跑完了、用了多久"（用户实报）。
          运行中的记录不出回执（输出还会继续追加，末尾有"执行中"提示） */}
      {!e.note && !e.running && e.elapsedMs != null && (
        <div style={{ color: e.ok ? 'var(--ok)' : 'var(--warn)' }}>
          {!e.ok
            ? // 失败：统一给「执行失败」，不区分有没有输出（无输出时"命令没有输出"不够直接）
              t('term.failWithElapsed', { time })
            : e.stdout.trim() || e.stderr.trim()
              ? t('term.doneWithElapsed', { time })
              : t('term.doneNoOutput', { time })}
        </div>
      )}
      {/* 完整日志（服务端落盘，保留最近 10 次）：界面只显示头尾，需要全量时下载 */}
      {!e.running && e.logName && (
        <div style={{ marginTop: 4 }}>
          <a className="small" href={`/api/terminal/log?name=${encodeURIComponent(e.logName)}`} download>
            {t('term.downloadLog')}
          </a>
        </div>
      )}
    </div>
  );
}
