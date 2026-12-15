/** Web SSH 终端弹窗：连接应用所在服务器的 127.0.0.1:22，自动进入右键目录。
 *
 *  这是真正的 PTY（ssh2 shell），sudo / vim / rebase -i 等交互程序都能用；
 *  密码只用于本次 WebSocket 连接，不落盘。连接信息由 /api/ssh/info 提供。
 *
 *  支持多开（每个会话独立 WS/ssh2 连接）：窗口是可拖动/可叠放的 FloatingWindow；
 *  最小化只隐藏窗口（连接不断），由右下角胶囊恢复。命令执行状态由服务端注入的
 *  shell 钩子（bash PROMPT_COMMAND / zsh precmd 发 OSC 777 标记）精确上报。 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import xtermCss from '@xterm/xterm/css/xterm.css';
import { get } from '../shared/api.js';
import { FloatingWindow } from '../ui/floating-window.js';
import { Tooltip } from '../ui/tooltip.js';
import { IconMinimize } from '../ui/icons.js';
import { t } from '../../shared/i18n/index.js';
import { flyToTerminalPill } from '../animations/index.js';
import type { SshServerMessage, SshTargetInfo } from '../../shared/ssh.js';
import type { TerminalRunStatus } from '../shared/terminal-sessions.js';
import {
  openSshSession,
  setSshSessionStatus,
  getRememberedSshCredentials,
  rememberSshCredentials,
  clearRememberedSshCredentials,
  type SshSession,
} from './ssh-session.js';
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
  /** 会话（多会话 store：标题/可见性/创建参数） */
  session: SshSession;
  /** 当前浏览目录（相对仓库根）：会话未指定目录时使用 */
  defaultDir?: string;
  repoRoot?: string;
  /** 最小化到右下角胶囊（连接保持） */
  onMinimize: () => void;
  onClose: () => void;
  onRename: (title: string) => void;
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
  /** 运行状态（驱动胶囊颜色）：ref 供 xterm 回调读取最新值 */
  const statusRef = useRef<TerminalRunStatus>('idle');
  /** shell 钩子是否已装上（bash/zsh）：没装上就不做「回车=开始」的误判 */
  const hookedRef = useRef(false);
  /** 当前输入行缓冲（判断回车时是否有非空命令） */
  const lineBufRef = useRef('');
  /** 本次连接使用的凭据（连接成功才记忆；自动登录失败时清记忆） */
  const credRef = useRef<{ username: string; password: string; fromMemory?: boolean } | null>(null);
  const autoLoginRef = useRef(false);
  const reportStatus = useCallback(
    (s: TerminalRunStatus) => {
      if (statusRef.current === s) return;
      statusRef.current = s;
      setSshSessionStatus(props.session.id, s);
    },
    [props.session.id],
  );
  /** 标题/提示显示浏览器访问的主机（192.168.0.20），括号里注明天这是应用内转发的本机 SSH */
  const displayHost = location.hostname || info?.host || '';

  /** 右键目录的绝对路径：连接后自动 cd 到这里 */
  const absDir = (() => {
    const root = (props.repoRoot ?? '').replace(/[\\/]+$/, '');
    const rel = (props.session.dir ?? props.defaultDir ?? '').replace(/^[\\/]+/, '');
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
      // 命令开始判断（仅装了钩子的 bash/zsh）：回车且这一行有非空内容 → 黄；
      // 命令结束由 shell 钩子发的 OSC prompt 标记判断（→ 绿）
      if (data.includes('\r')) {
        const parts = data.split('\r');
        const segments = parts.slice(0, -1).map((seg, i) => (i === 0 ? lineBufRef.current + seg : seg));
        if (hookedRef.current && segments.some((seg) => seg.trim() !== '')) reportStatus('busy');
        lineBufRef.current = parts[parts.length - 1] ?? '';
      } else if (data === '\x7f' || data === '\b') {
        lineBufRef.current = lineBufRef.current.slice(0, -1);
      } else if (data === '\x03' || data === '\x15') {
        lineBufRef.current = '';
      } else if (!data.startsWith('\x1b')) {
        lineBufRef.current += data;
      }
    });
    term.onResize(({ cols, rows }) => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows }));
    });
    // shell 钩子标记（服务端注入，不可见 OSC 序列）：hooked = 钩子已装上；prompt = 回到提示符（命令结束）
    const oscDisposable = term.parser.registerOscHandler(777, (data) => {
      if (data === 'svngit;hooked') {
        hookedRef.current = true;
        return true;
      }
      if (data === 'svngit;prompt') {
        if (statusRef.current === 'busy') reportStatus('done');
        return true;
      }
      return false;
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
      oscDisposable.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [reportStatus]); // eslint-disable-line react-hooks/exhaustive-deps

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

  // 关闭时断开 WebSocket（组件卸载）
  useEffect(
    () => () => {
      try {
        wsRef.current?.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    },
    [],
  );

  // 从最小化恢复显示：DOM 一直在（只是外层 display:none），重新 fit/聚焦即可。
  useEffect(() => {
    if (!props.session.visible) return;
    window.setTimeout(() => {
      try {
        fitRef.current?.fit();
      } catch {
        /* ignore */
      }
      termRef.current?.focus();
    }, 0);
  }, [props.session.visible]);

  const connect = useCallback(
    (override?: { username: string; password: string; fromMemory?: boolean }) => {
      const useUser = (override?.username ?? username).trim();
      const usePass = override?.password ?? password;
      if (!useUser || !usePass) {
        setError(t('fs.ssh.needCreds'));
        return;
      }
      if (wsRef.current) return;
      setError('');
      setPhase('connecting');
      reportStatus('idle');
      credRef.current = { username: useUser, password: usePass, fromMemory: Boolean(override?.fromMemory) };
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/api/ssh`);
      wsRef.current = ws;
      /** 连接失败收尾：自动登录用的是记忆凭据时清掉记忆（避免下次又用错密码自动失败） */
      const failConnect = (message: string, closeWs: boolean) => {
        if (credRef.current?.fromMemory) clearRememberedSshCredentials();
        credRef.current = null;
        connectedRef.current = false;
        setError(message);
        setPhase('form');
        reportStatus('error');
        if (closeWs) {
          try {
            ws.close();
          } catch {
            /* ignore */
          }
          wsRef.current = null;
        }
      };
      ws.onopen = () => {
        const term = termRef.current;
        ws.send(
          JSON.stringify({
            type: 'connect',
            username: useUser,
            password: usePass,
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
          // 连接成功：本次凭据记在本页内存（同页面新建 SSH 终端自动登录；刷新页面即清）
          const used = credRef.current;
          if (used) rememberSshCredentials(used.username, used.password);
          credRef.current = null;
          window.setTimeout(() => {
            try {
              fitRef.current?.fit();
            } catch {
              /* ignore */
            }
            termRef.current?.focus();
          }, 0);
          // 可执行脚本：等 shell 提示符就绪后再预输入（不回车）
          const prefill = props.session.command;
          if (prefill) {
            window.setTimeout(() => {
              const sock = wsRef.current;
              if (sock?.readyState === WebSocket.OPEN) {
                sock.send(JSON.stringify({ type: 'input', data: toBase64(prefill) }));
              }
            }, 700);
          }
        } else if (msg.type === 'data') {
          termRef.current?.write(fromBase64(msg.data));
        } else if (msg.type === 'error') {
          failConnect(t('fs.ssh.failed', { msg: msg.message }), true);
        } else if (msg.type === 'closed') {
          if (credRef.current?.fromMemory) clearRememberedSshCredentials();
          credRef.current = null;
          connectedRef.current = false;
          setError(t('fs.ssh.closed'));
          setPhase('form');
          reportStatus('error');
          wsRef.current = null;
        }
      };
      ws.onerror = () => {
        failConnect(t('fs.ssh.failed', { msg: 'WebSocket' }), false);
      };
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null;
        if (connectedRef.current) {
          connectedRef.current = false;
          setPhase('form');
          setError(t('fs.ssh.closed'));
          reportStatus('error');
        }
      };
    },
    [username, password, absDir, props.session.command, reportStatus],
  );

  // 窗口可见 = 用户正在看：完成/失败提醒色（绿/红）清成空闲灰（只有最小化时完成才保留提醒）
  useEffect(() => {
    if (props.session.visible && (props.session.status === 'done' || props.session.status === 'error')) {
      statusRef.current = 'idle';
      setSshSessionStatus(props.session.id, 'idle');
    }
  }, [props.session.visible, props.session.status, props.session.id]);

  // 本页内存记住的 SSH 凭据：同页面新建终端自动登录（跳过表单）；刷新页面即清
  useEffect(() => {
    if (autoLoginRef.current) return;
    autoLoginRef.current = true;
    const cred = getRememberedSshCredentials();
    if (!cred) return;
    setUsername(cred.username);
    setPassword(cred.password);
    // xterm 初始化 effect 在本 effect 之前执行（声明顺序），termRef 已就绪
    connect({ username: cred.username, password: cred.password, fromMemory: true });
  }, [connect]);

  const disconnect = () => {
    connectedRef.current = false;
    try {
      wsRef.current?.close();
    } catch {
      /* ignore */
    }
    wsRef.current = null;
    setError(t('fs.ssh.closed'));
    setPhase('form');
    setPassword('');
    reportStatus('error');
  };

  /** 同目录再开一个 SSH 终端（新会话自动用已记住的密码登录） */
  const openAnother = () => {
    openSshSession({ dir: props.session.dir ?? props.defaultDir });
  };

  /** 最小化到右下角胶囊：先播「飞向胶囊」特效，再隐藏窗口（胶囊由 store 渲染） */
  const handleMinimize = (e: React.MouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    flyToTerminalPill({ x: r.left + r.width / 2, y: r.top + r.height / 2 }, `ssh:${props.session.id}`);
    props.onMinimize();
  };

  const titleTarget = `${username || info?.username || '?'}@${displayHost}（${t('fs.ssh.titleSuffix', { port: info?.port ?? 22 })}）`;

  // 最小化：窗口 display:none，DOM/终端实例全部保留（SSH 连接与滚动缓冲都不丢）
  return (
    <FloatingWindow
      title={props.session.title}
      subtitle={titleTarget}
      titleExtra={
        <>
          <Tooltip content={t('term.new')}>
            <button className="fw-btn" aria-label={t('term.new')} onClick={openAnother}>
              +
            </button>
          </Tooltip>
          <Tooltip content={t('fs.ssh.minimize')}>
            <button className="fw-btn" aria-label={t('fs.ssh.minimize')} onClick={handleMinimize}>
              <IconMinimize size={14} />
            </button>
          </Tooltip>
        </>
      }
      visible={props.session.visible}
      width={920}
      height={580}
      bodyStyle={{ padding: 0, position: 'relative', background: '#0d1117', overflow: 'hidden' }}
      onRename={props.onRename}
      onClose={props.onClose}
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
              <button className="primary" disabled={phase === 'connecting'} onClick={() => connect()}>
                {phase === 'connecting' ? t('fs.ssh.connecting') : t('fs.ssh.connect')}
              </button>
              {absDir && <div className="ssh-auto-dir">{t('fs.ssh.autoDir', { dir: absDir })}</div>}
            </div>
          </div>
        )}
      </div>
    </FloatingWindow>
  );
}
