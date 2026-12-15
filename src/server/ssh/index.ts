/** SSH 终端垂直域（后端）：WebSocket 入口 + ssh2 PTY 会话。
 *
 *  为什么 WebSocket + ssh2：应用内终端是管道（非 TTY），sudo / vim / rebase -i 都跑不了；
 *  SSH 的 shell 通道提供真正的 PTY，浏览器端用 xterm.js 交互。
 *
 *  安全边界：
 *  - 只能连应用所在服务器的 127.0.0.1:22；不接受客户端指定主机/端口，避免变成代理/扫描器
 *  - 共享门禁沿用「远程终端」：本机放行；远程需加入会话 + 可写 + 允许远程执行命令
 *  - 密码只用于本次 ssh2 连接，不日志、不落盘
 */
import os from 'node:os';
import net from 'node:net';
import type http from 'node:http';
import type { Duplex } from 'node:stream';
import { Client } from 'ssh2';
import type { ClientChannel } from 'ssh2';
import { WebSocketServer, WebSocket } from 'ws';
import { sendJson, isSafeOrigin, type Ctx } from '../http/response.js';
import { checkAccess } from '../access-control.js';
import type { SshClientMessage, SshServerMessage, SshTargetInfo } from '../../shared/ssh.js';

const SSH_HOST = '127.0.0.1';
/** WSL / Linux 默认 sshd 端口；Windows 的 portproxy 22222 会转发到 WSL 的 22。
 *  SVNGIT_SSH_PORT 仅用于本地测试/特殊部署（例如把 127.0.0.1:2222 隧道到目标机）。 */
const SSH_PORT = (() => {
  const n = Number(process.env.SVNGIT_SSH_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 22;
})();
/** 共享目录常是 777，ls 默认把 world-writable 目录标成绿底（ow/tw），看起来很乱。
 *  进入 SSH 会话后改成普通蓝色，只影响当前会话。 */
const CLEAN_LS_COLORS =
  "di=01;34:ln=01;36:so=01;35:pi=40;33:bd=40;33;01:cd=40;33;01:or=40;31;01:ex=01;32:ow=01;34:tw=01;34:st=37;44";

export function sshTargetInfo(available: boolean): SshTargetInfo {
  let username = '';
  try {
    username = os.userInfo().username;
  } catch {
    /* 容器/受限环境取不到用户名：让用户自己填 */
  }
  return { host: SSH_HOST, port: SSH_PORT, username, available };
}

/** 本机端口上有没有 SSH 服务在听：TCP connect 探测（不握手——只决定前端显不显示入口，
 *  真正登录失败仍由 ssh2 报错）。结果缓存 30 秒：太短菜单会来回闪，太长会让"刚装好
 *  sshd"迟迟不出现。Windows 默认不装 sshd —— 不探测的话那个入口点了必然 ECONNREFUSED。 */
const SSH_PROBE_TTL_MS = 30_000;
const SSH_PROBE_TIMEOUT_MS = 400;
let sshProbe: { at: number; ok: boolean } | null = null;

function probeLocalSsh(): Promise<boolean> {
  const now = Date.now();
  if (sshProbe && now - sshProbe.at < SSH_PROBE_TTL_MS) return Promise.resolve(sshProbe.ok);
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      sshProbe = { at: Date.now(), ok };
      resolve(ok);
    };
    const socket = net.connect({ host: SSH_HOST, port: SSH_PORT });
    socket.setTimeout(SSH_PROBE_TIMEOUT_MS, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** HTTP 端点：连接信息（主机/端口/默认用户名 + 本机是否真的在跑 SSH 服务） */
export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, p } = ctx;
  if (p === '/api/ssh/info' && req.method === 'GET') {
    sendJson(res, 200, sshTargetInfo(await probeLocalSsh()));
    return true;
  }
  return false;
}

function rejectUpgrade(socket: Duplex, status: number, message: string): void {
  try {
    socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    /* 已断开 */
  }
  socket.destroy();
}

/** 单引号转义（自动 cd 的目录名可能含空格/引号） */
function shQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function attachSshWebSocket(server: http.Server): void {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://local');
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (url.pathname !== '/api/ssh') {
      rejectUpgrade(socket, 404, 'Not Found');
      return;
    }
    // WebSocket 不走普通 HTTP 门禁：这里手动做同源 + 共享访问检查
    if (!isSafeOrigin(req)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    const access = checkAccess(req, '/api/terminal/ssh');
    if (!access.ok) {
      rejectUpgrade(socket, access.status ?? 403, 'Forbidden');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws) => {
    let client: Client | null = null;
    let stream: ClientChannel | null = null;
    let finished = false;

    const send = (msg: SshServerMessage) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
    };
    const cleanup = () => {
      if (finished) return;
      finished = true;
      try {
        stream?.end();
      } catch {
        /* ignore */
      }
      try {
        client?.end();
      } catch {
        /* ignore */
      }
      stream = null;
      client = null;
    };
    const fail = (message: string) => {
      send({ type: 'error', message });
      cleanup();
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };

    ws.on('message', (raw) => {
      let msg: SshClientMessage;
      try {
        msg = JSON.parse(String(raw)) as SshClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;

      if (msg.type === 'connect') {
        if (client) return; // 一个 WebSocket 只连一次
        const username = String(msg.username ?? '').trim().slice(0, 128);
        const password = String(msg.password ?? '');
        if (!username || !password || password.length > 4096) {
          fail('用户名或密码不能为空');
          return;
        }
        const cols = clampInt(msg.cols, 20, 500, 120);
        const rows = clampInt(msg.rows, 5, 200, 36);
        const dir = typeof msg.dir === 'string' ? msg.dir : '';
        client = new Client();
        client.on('ready', () => {
          client!.shell({ term: 'xterm-256color', cols, rows }, (err, s) => {
            if (err) {
              fail(err.message);
              return;
            }
            stream = s;
            send({ type: 'ready' });
            // 目录配色：去掉 777 目录的绿底（只影响本次 SSH 会话）
            try {
              s.write(`export LS_COLORS='${CLEAN_LS_COLORS}'\n`);
            } catch {
              /* ignore */
            }
            // 自动进入右键所在目录（仅接受绝对路径，单引号转义防注入）
            if (dir.startsWith('/') && dir.length <= 4096) {
              try {
                s.write(`cd -- ${shQuote(dir)}\n`);
              } catch {
                /* ignore */
              }
            }
            // 命令执行状态钩子（给右下角终端胶囊用）：bash 用 PROMPT_COMMAND、zsh 用 precmd，
            // 每次回到提示符输出不可见的 OSC 777 标记（xterm.js 捕获，不显示到屏幕）。
            // eval 包住 zsh 的数组赋值：dash/sh 解析阶段不会语法报错。
            // 安装后立即输出 hooked 标记，前端据此确认钩子已生效（其他 shell 不误判黄/绿）。
            const hookCommand =
              "__svngit_mark() { printf '\\033]777;svngit;%s\\007' \"$1\"; }; " +
              "__svngit_mark_prompt() { __svngit_mark prompt; }; " +
              "if [ -n \"${BASH_VERSION:-}\" ]; then " +
              "PROMPT_COMMAND=\"__svngit_mark prompt${PROMPT_COMMAND:+;$PROMPT_COMMAND}\"; " +
              "__svngit_mark hooked; " +
              "elif [ -n \"${ZSH_VERSION:-}\" ]; then " +
              "eval 'precmd_functions+=(__svngit_mark_prompt)'; " +
              "__svngit_mark hooked; " +
              'fi';
            try {
              s.write(`${hookCommand}\n`);
            } catch {
              /* ignore */
            }
            // 可执行脚本右键的预输入由前端在提示符就绪后发送（避免在 shell 初始化前写入）
            s.on('data', (d: Buffer) => send({ type: 'data', data: d.toString('base64') }));
            s.on('close', () => {
              send({ type: 'closed' });
              cleanup();
              try {
                ws.close();
              } catch {
                /* ignore */
              }
            });
          });
        });
        client.on('error', (e) => fail(e.message));
        try {
          client.connect({
            host: SSH_HOST,
            port: SSH_PORT,
            username,
            password,
            readyTimeout: 15_000,
            // 仅连本机，host key 不值得让用户确认
            hostVerifier: () => true,
          });
        } catch (e) {
          fail((e as Error).message);
        }
        return;
      }

      if (msg.type === 'input') {
        if (!stream) return;
        const data = String(msg.data ?? '');
        try {
          stream.write(Buffer.from(data, 'base64'));
        } catch {
          /* ignore */
        }
        return;
      }

      if (msg.type === 'resize') {
        if (!stream) return;
        try {
          stream.setWindow(
            clampInt(msg.rows, 5, 200, 36),
            clampInt(msg.cols, 20, 500, 120),
            0,
            0,
          );
        } catch {
          /* ignore */
        }
        return;
      }

      if (msg.type === 'close') cleanup();
    });

    ws.on('close', cleanup);
    ws.on('error', cleanup);
  });
}
