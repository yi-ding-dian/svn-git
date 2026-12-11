/** Web SSH 终端弹窗：连接应用所在服务器的 127.0.0.1:22，自动进入右键目录。
 *
 *  这是真正的 PTY（ssh2 shell），sudo / vim / rebase -i 等交互程序都能用；
 *  密码只用于本次 WebSocket 连接，不落盘。连接信息由 /api/ssh/info 提供。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import xtermCss from '@xterm/xterm/css/xterm.css';
import { get } from '../shared/api.js';
import { ModalShell } from '../ui/modal-shell.js';
import { Tooltip } from '../ui/tooltip.js';
import { IconMinimize } from '../ui/icons.js';
import { startExternalTask, cancelTask, type ExternalTaskHandle } from '../shared/tasks.js';
import { launchMagicFlight } from '../animations/index.js';
import { t } from '../../shared/i18n/index.js';
import type { SshServerMessage, SshTargetInfo } from '../../shared/ssh.js';
import {
  resolveSshTheme,
  sshThemePalette,
  SSH_THEME_STORAGE_KEY,
  type SshThemeId,
} from './themes.js';

let xtermCssInjected = false;
function ensureXtermCss(): void {
  if (xtermCssInjected || typeof document === 'undefined') return;
  const style = document.createElement('style');
  style.id = 'xterm-css';
  style.textContent = xtermCss;
  document.head.appendChild(style);
  xtermCssInjected = true;
}

function toBase64(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

type Phase = 'form' | 'connecting' | 'term';

export function SshTerminalModal(props: {
  /** 窗口是否可见：false = 最小化到后台（组件不卸载，SSH 连接保持） */
  visible: boolean;
  /** 最小化到后台 */
  onMinimize: () => void;
  /** 当前浏览目录（相对仓库根） */
  initialDir?: string;
  /** 可执行脚本的预输入命令（不自动回车） */
  initialCommand?: string;
  repoRoot?: string;
  onClose: () => void;
}) {
  const [info, setInfo] = useState<SshTargetInfo | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [phase, setPhase] = useState<Phase>('form');
  const [error, setError] = useState('');
  const [themeId, setThemeId] = useState<SshThemeId>(() =>
    resolveSshTheme(localStorage.getItem(SSH_THEME_STORAGE_KEY)),
  );
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const connectedRef = useRef(false);
  /** 最小化后的后台任务句柄（恢复显示/断开时收尾） */
  const taskRef = useRef<ExternalTaskHandle | null>(null);
  /** 标题栏「−」按钮（飞行线起点） */
  const minBtnRef = useRef<HTMLButtonElement | null>(null);
  /** 标题/提示显示浏览器访问的主机（192.168.0.20），括号里注明天这是应用内转发的本机 SSH */
  const displayHost = location.hostname || info?.host || '';
  const taskTarget = `${username || info?.username || '?'}@${displayHost}`;
  const finishTask = (message: string, ok = true) => {
    const tk = taskRef.current;
    if (!tk) return;
    taskRef.current = null;
    tk.finish({ ok, message });
  };

  /** 右键目录的绝对路径：连接后自动 cd 到这里 */
  const absDir = (() => {
    const root = (props.repoRoot ?? '').replace(/[\\/]+$/, '');
    const rel = (props.initialDir ?? '').replace(/^[\\/]+/, '');
    if (!root) return '';
    if (!rel) return root;
    const sep = root.includes('\\') ? '\\' : '/';
    return `${root}${sep}${rel.split('/').join(sep)}`;
  })();

  useEffect(() => {
    ensureXtermCss();
    get
      .sshInfo()
      .then((i) => {
        setInfo(i);
        setUsername((u) => u || i.username);
      })
      .catch(() => setInfo({ host: '127.0.0.1', port: 22, username: '', available: false }));
  }, []);

  // 终端实例：容器始终渲染（表单浮层盖在上面），连接成功后直接显示
  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'Consolas, "DejaVu Sans Mono", Menlo, monospace',
      theme: sshThemePalette(themeId),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    try {
      fit.fit();
    } catch {
      /* 容器尺寸未就绪 */
    }
    term.onData((data) => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data: toBase64(data) }));
    });
    term.onResize(({ cols, rows }) => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    });
    termRef.current = term;
    fitRef.current = fit;
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        /* ignore */
      }
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  // 主题切换：xterm 调色板 + localStorage 记忆；弹窗/状态条颜色由 data-ssh-theme 的 CSS 控制
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = sshThemePalette(themeId);
    try {
      localStorage.setItem(SSH_THEME_STORAGE_KEY, themeId);
    } catch {
      /* 隐私模式等：忽略 */
    }
  }, [themeId]);

  // 跟随应用主题：应用切换主题时 body 的 data-theme / 内联 CSS 变量会变，实时重新取色
  useEffect(() => {
    if (themeId !== 'app') return;
    const apply = () => {
      if (termRef.current) termRef.current.options.theme = sshThemePalette('app');
    };
    apply();
    const mo = new MutationObserver(apply);
    mo.observe(document.body, { attributes: true, attributeFilter: ['data-theme', 'class', 'style'] });
    return () => mo.disconnect();
  }, [themeId]);

  // 关闭时断开 WebSocket（组件卸载），并结束仍在的后台任务
  useEffect(
    () => () => {
      try {
        wsRef.current?.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
      if (taskRef.current) {
        cancelTask(taskRef.current.id);
        taskRef.current = null;
      }
    },
    [],
  );

  // 从后台恢复显示：DOM 一直在（只是外层 display:none），重新 fit/聚焦即可。
  // 任务保持 running（SSH 会话仍在），直到断开/关闭才收尾。
  useEffect(() => {
    if (!props.visible) return;
    window.setTimeout(() => {
      try {
        fitRef.current?.fit();
      } catch {
        /* ignore */
      }
      termRef.current?.focus();
    }, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.visible]);

  const connect = useCallback(() => {
    if (!username.trim() || !password) {
      setError(t('fs.ssh.needCreds'));
      return;
    }
    if (wsRef.current) return;
    setError('');
    setPhase('connecting');
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/api/ssh`);
    wsRef.current = ws;
    ws.onopen = () => {
      const term = termRef.current;
      ws.send(
        JSON.stringify({
          type: 'connect',
          username: username.trim(),
          password,
          cols: term?.cols ?? 120,
          rows: term?.rows ?? 36,
          dir: absDir || undefined,
        }),
      );
    };
    ws.onmessage = (ev) => {
      let msg: SshServerMessage;
      try {
        msg = JSON.parse(String(ev.data)) as SshServerMessage;
      } catch {
        return;
      }
      if (msg.type === 'ready') {
        connectedRef.current = true;
        setPhase('term');
        setPassword('');
        window.setTimeout(() => {
          try {
            fitRef.current?.fit();
          } catch {
            /* ignore */
          }
          termRef.current?.focus();
        }, 0);
        // 可执行脚本：等 shell 提示符就绪后再预输入（不回车）
        if (props.initialCommand) {
          window.setTimeout(() => {
            const sock = wsRef.current;
            if (sock?.readyState === WebSocket.OPEN) {
              sock.send(JSON.stringify({ type: 'input', data: toBase64(props.initialCommand!) }));
            }
          }, 700);
        }
      } else if (msg.type === 'data') {
        termRef.current?.write(fromBase64(msg.data));
      } else if (msg.type === 'error') {
        connectedRef.current = false;
        setError(t('fs.ssh.failed', { msg: msg.message }));
        setPhase('form');
        finishTask(t('fs.ssh.failed', { msg: msg.message }), false);
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        wsRef.current = null;
      } else if (msg.type === 'closed') {
        connectedRef.current = false;
        setError(t('fs.ssh.closed'));
        setPhase('form');
        finishTask(t('fs.ssh.taskClosed'));
        wsRef.current = null;
      }
    };
    ws.onerror = () => {
      connectedRef.current = false;
      setError(t('fs.ssh.failed', { msg: 'WebSocket' }));
      setPhase('form');
    };
    ws.onclose = () => {
      if (wsRef.current === ws) wsRef.current = null;
      if (connectedRef.current) {
        connectedRef.current = false;
        setPhase('form');
        setError(t('fs.ssh.closed'));
      }
    };
  }, [username, password, absDir, props.initialCommand]);

  const disconnect = () => {
    connectedRef.current = false;
    try {
      wsRef.current?.close();
    } catch {
      /* ignore */
    }
    wsRef.current = null;
    finishTask(t('fs.ssh.taskClosed'));
    setError(t('fs.ssh.closed'));
    setPhase('form');
    setPassword('');
  };

  /** 最小化：窗口隐藏但组件不卸载，SSH 连接保持；顶栏任务面板可恢复 */
  const handleMinimize = () => {
    if (phase === 'term' && !taskRef.current) {
      taskRef.current = startExternalTask({
        kind: 'ssh',
        title: t('fs.ssh.taskTitle', { target: taskTarget }),
        onCancel: () => {
          disconnect();
          props.onClose();
        },
      });
      // 和快速终端一样：从「−」起飞到顶栏任务指示器
      const r = minBtnRef.current?.getBoundingClientRect();
      if (r) launchMagicFlight({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    }
    props.onMinimize();
  };

  const title = `${t('fs.ssh.title')} · ${username || info?.username || '?'}@${displayHost}（${t('fs.ssh.titleSuffix', { port: info?.port ?? 22 })}）`;

  // 最小化：外层容器 display:none，DOM/终端实例全部保留（SSH 连接与滚动缓冲都不丢）
  return (
    <div className="ssh-modal-wrap" style={{ display: props.visible ? undefined : 'none' }}>
    <ModalShell
      title={title}
      titleExtra={
        <Tooltip content={t('fs.ssh.minimize')}>
          <button
            ref={minBtnRef}
            className="ssh-min"
            aria-label={t('fs.ssh.minimize')}
            onClick={handleMinimize}
          >
            <IconMinimize size={11} />
          </button>
        </Tooltip>
      }
      closeIcon
      hideFoot
      width={920}
      height={580}
      bodyStyle={{ padding: 0, position: 'relative', background: '#0d1117', overflow: 'hidden' }}
      onClose={() => {
        if (props.visible) props.onClose();
      }}
    >
      <div className="ssh-term-wrap" data-ssh-theme={themeId}>
        <div ref={hostRef} className="ssh-term-host" />
        {phase === 'term' && (
          <div className="ssh-status">
            <span className="ssh-dot on" />
            <span className="mono">{username}@{displayHost}</span>
            <span className="dim">· {t('fs.ssh.titleSuffix', { port: info?.port ?? 22 })}</span>
            <span style={{ flex: 1 }} />
            <select
              className="ssh-theme-select"
              value={themeId}
              title={t('fs.ssh.theme')}
              onChange={(e) => setThemeId(resolveSshTheme(e.target.value))}
            >
              <option value="app">{t('fs.ssh.themeApp')}</option>
              <option value="dark">{t('fs.ssh.themeDark')}</option>
              <option value="light">{t('fs.ssh.themeLight')}</option>
              <option value="solarized">{t('fs.ssh.themeSolarized')}</option>
            </select>
            <button
              className="mini"
              onClick={() => {
                termRef.current?.clear();
                termRef.current?.focus();
              }}
            >
              {t('fs.ssh.clear')}
            </button>
            <button className="mini" onClick={disconnect}>
              {t('fs.ssh.disconnect')}
            </button>
          </div>
        )}
        {phase !== 'term' && (
          <div className="ssh-form-overlay">
            <div className="ssh-form-card">
              <div className="ssh-form-hint">
                {t('fs.ssh.hint', { host: displayHost || info?.host || '127.0.0.1', port: info?.port ?? 22 })}
              </div>
              <label className="ssh-field">
                <span>{t('fs.ssh.username')}</span>
                <input
                  className="ssh-input"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  autoComplete="username"
                />
              </label>
              <label className="ssh-field">
                <span>{t('fs.ssh.password')}</span>
                <input
                  className="ssh-input"
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete="current-password"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') connect();
                  }}
                />
              </label>
              {error && <div className="ssh-error">{error}</div>}
              <button className="primary" disabled={phase === 'connecting'} onClick={connect}>
                {phase === 'connecting' ? t('fs.ssh.connecting') : t('fs.ssh.connect')}
              </button>
              {absDir && <div className="ssh-auto-dir">{t('fs.ssh.autoDir', { dir: absDir })}</div>}
            </div>
          </div>
        )}
      </div>
    </ModalShell>
    </div>
  );
}
