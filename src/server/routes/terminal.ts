/** 终端：在仓库目录下执行命令。
 *
 *  **这是有意"不带护栏"的**（用户决策：终端是给熟悉的人用的，后果自己负责）：
 *  任意命令都能跑，支持管道 / 重定向 / &&。早先版本的「白名单（只放行 git/svn）/
 *  危险命令二次确认 / 交互式命令拦截 / 管道重定向拒绝」已按用户要求全部去掉 ——
 *  跟 GUI 按钮不同，**打开终端本身就是"我要直接操作"的声明**，再拦就是过度保护。
 *
 *  仍然保留的几项**不是防呆**（去掉反而难受）：
 *   - Ctrl+C 收场：不设执行超时（长任务不被掐断），挂住的命令由用户手动中断
 *   - 输出走 `decode: 'auto'`：GBK 内容行不乱码（本工具比系统终端强的地方）
 *   - 执行目录的越界校验：这是**安全边界**（防恶意构造的请求在任意路径执行），不是防呆
 *   - 执行后失效状态缓存：命令可能改了工作区，界面不能还显示旧状态
 *
 *  **颜色**：git 只在输出到真终端时才上色，而这里是管道 → 用 `GIT_CONFIG_PARAMETERS`
 *  强制 `color.ui=always`（本机 git 2.20，用不了 2.31+ 的 GIT_CONFIG_COUNT 那套）。
 *  输出里的 ANSI 序列由前端渲染成彩色（见 web/modals/terminal.tsx）。
 *
 *  **交互式命令**（`rebase -i` / `add -p` / 不带 `-m` 的 commit）在这里仍然跑不了：
 *  子进程拿到的是管道而不是 TTY，git 一问 `isatty()` 就拒绝进交互模式 —— 这跟护栏无关，
 *  要支持得另上 PTY + WebSocket + xterm.js（用户已决定暂不做）。 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { run, runStream } from '../../vcs/exec.js';
import { sendJson, readBody, type Ctx } from '../http/response.js';
import { vcsOf, invalidateStatusCache } from '../repo-context.js';
import { inRepoRoot } from '../path-safety.js';
import { t } from '../../shared/i18n/index.js';
import { CONFIG_DIR } from '../../config.js';
import { markTerminalProcessGroup, unmarkTerminalProcessGroup } from '../processes/sampler.js';

/** 终端命令**不设超时**（用户要求长时间构建/编译不被打断）：
 *  执行器的 `timeoutMs: 0` = 不启动超时定时器；挂住的命令由用户 Ctrl+C 或关闭面板中断
 *  （断开连接即杀进程组，见各分支的 AbortController）。 */
const TIMEOUT_MS = 0;

/** 终端完整日志：界面只显示尾部，全量落盘供「下载完整日志」；保留最近 10 次。 */
const LOG_DIR = path.join(CONFIG_DIR, 'terminal-logs');
const LOG_KEEP = 10;

/** 新建日志前清理旧文件（保留最近 LOG_KEEP-1 个，加上本次正好 LOG_KEEP） */
function pruneTerminalLogs(): void {
  try {
    const files = fs
      .readdirSync(LOG_DIR)
      .filter((f) => /^term-[\w.-]+\.log$/.test(f))
      .map((f) => {
        try {
          return { f, t: fs.statSync(path.join(LOG_DIR, f)).mtimeMs };
        } catch {
          return null;
        }
      })
      .filter((x): x is { f: string; t: number } => !!x)
      .sort((a, b) => b.t - a.t);
    for (const x of files.slice(LOG_KEEP - 1)) {
      try {
        fs.unlinkSync(path.join(LOG_DIR, x.f));
      } catch {
        /* 删不掉（权限/占用）：忽略 */
      }
    }
  } catch {
    /* 目录不存在等：忽略 */
  }
}

/** 交互式输入会话：sessionId → 写入运行中子进程 stdin 的函数。
 *  只在流式执行期间存在（命令结束/断开即删）；id 随机，不知道就无法写入。
 *  用途：脚本问 y/n、read 一行等简单交互（不是 PTY，isatty 类程序仍然跑不了）。 */
const terminalInputs = new Map<string, (data: string) => void>();

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, p, url } = ctx;

  if (p === '/api/terminal/complete' && req.method === 'GET') {
    // Tab 补全的路径部分：只读列目录（命令/子命令由前端静态表补，不用过接口）。
    // dir = 终端当前工作目录（相对仓库根）；prefix = 正在补的词（可含子路径，如 `src/ser`）。
    // 返回与 prefix 同形的候选（`src/server`），前端直接替换当前词。
    const { repo } = vcsOf();
    const dirRel = String(url.searchParams.get('dir') ?? '').trim();
    const prefix = String(url.searchParams.get('prefix') ?? '');
    /** 空结果（越界/不存在/不可读统一按"没有候选"回，前端静默） */
    const empty = (): boolean => {
      sendJson(res, 200, { items: [] as { path: string; isDir: boolean }[] });
      return true;
    };
    // 工作目录必须存在且在工作副本内（与 /api/terminal/run 同一道边界）
    let cwdAbs = repo.root;
    if (dirRel) {
      const abs = path.resolve(repo.root, dirRel);
      if (!inRepoRoot(repo.root, abs)) return empty();
      try {
        if (!fs.statSync(abs).isDirectory()) return empty();
      } catch {
        return empty();
      }
      cwdAbs = abs;
    }
    // 拆成「子目录 + 片段」：prefix 最后一个 / 之前的目录部分要在 cwd 下
    const slash = prefix.lastIndexOf('/');
    const sub = slash >= 0 ? prefix.slice(0, slash) : '';
    const frag = slash >= 0 ? prefix.slice(slash + 1) : prefix;
    if (sub.split('/').some((s) => s === '..')) return empty();
    const baseAbs = path.resolve(cwdAbs, sub || '.');
    if (!inRepoRoot(repo.root, baseAbs)) return empty();
    let names: fs.Dirent[];
    try {
      if (!fs.statSync(baseAbs).isDirectory()) return empty();
      names = fs.readdirSync(baseAbs, { withFileTypes: true });
    } catch {
      return empty();
    }
    // 隐藏项只在片段以 . 开头时才补（与 shell 习惯一致）
    const showHidden = frag.startsWith('.');
    const items = names
      .filter((e) => (showHidden || !e.name.startsWith('.')) && e.name.startsWith(frag))
      .map((e) => {
        let isDir = e.isDirectory();
        if (e.isSymbolicLink()) {
          try {
            isDir = fs.statSync(path.join(baseAbs, e.name)).isDirectory();
          } catch {
            /* 断链：按文件处理 */
          }
        }
        return { path: sub ? `${sub}/${e.name}` : e.name, isDir };
      })
      .sort((a, b) => Number(b.isDir) - Number(a.isDir) || a.path.localeCompare(b.path))
      .slice(0, 50);
    sendJson(res, 200, { items });
    return true;
  }

  // 完整日志下载（本机/远程都可用）：只允许日志目录内的文件名，防路径穿越
  if (p === '/api/terminal/log' && req.method === 'GET') {
    const name = String(url.searchParams.get('name') ?? '');
    if (!/^term-[\w.-]+\.log$/.test(name)) {
      sendJson(res, 400, { error: t('srv.terminalLogGone') });
      return true;
    }
    const abs = path.join(LOG_DIR, name);
    if (!abs.startsWith(LOG_DIR + path.sep) || !fs.existsSync(abs)) {
      sendJson(res, 404, { error: t('srv.terminalLogGone') });
      return true;
    }
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(abs).pipe(res);
    return true;
  }

  // 交互式输入：把一行内容写入正在运行的命令 stdin（流式执行期间由 start 事件下发 sessionId）
  if (p === '/api/terminal/input' && req.method === 'POST') {
    const body = await readBody(req);
    const sessionId = String(body.sessionId ?? '');
    const text = String(body.text ?? '');
    const write = sessionId ? terminalInputs.get(sessionId) : undefined;
    if (!write) {
      // 命令已结束 / 会话不存在
      sendJson(res, 400, { error: t('srv.terminalInputGone') });
      return true;
    }
    // 按行输入：补一个换行（脚本的 read 依赖它结束一行）
    write(text.endsWith('\n') ? text : `${text}\n`);
    sendJson(res, 200, { ok: true });
    return true;
  }

  if (p === '/api/terminal/stream' && req.method === 'POST') {
    // 流式执行：NDJSON 逐行推送 stdout/stderr（终端面板实时显示）。
    // 与 /api/terminal/run 同一套边界：命令/cwd 校验、10 分钟超时、断开即杀、输出编码探测。
    const { repo } = vcsOf();
    const body = await readBody(req);
    const cmdline = String(body.cmd ?? '').trim();
    if (!cmdline) {
      // 命令为空
      sendJson(res, 400, { error: t('srv.emptyCommand') });
      return true;
    }
    let cwd = repo.root;
    const dirRel = String(body.dir ?? '').trim();
    if (dirRel) {
      const abs = path.resolve(repo.root, dirRel);
      if (!inRepoRoot(repo.root, abs) || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
        // 执行目录无效（不存在或超出仓库范围）
        sendJson(res, 400, { error: t('srv.invalidCwd') });
        return true;
      }
      cwd = abs;
    }
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-cache',
      'X-Accel-Buffering': 'no',
    });
    /** 本次执行的输入会话 id：start 事件下发给前端，之后用它往 stdin 写内容 */
    const sessionId = randomUUID();
    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) ac.abort();
    });
    /** 推送上限：终端只是人看的，超过后不再逐行推送（结尾标 clipped），进程照常跑完/被杀 */
    const MAX_STREAM = 512 * 1024;
    let total = 0;
    let clipped = false;
    /** 超过推送上限后，运行中每隔 TAIL_PUSH_MS 推送一次**最新尾部**（覆盖显示）：
     *  否则界面停在 512KB 处，用户看不到后面还在跑什么，只能等命令结束。
     *  只发最后 TAIL_SEND 字节，带宽约 10KB/s。 */
    const TAIL_PUSH_MS = 1500;
    const TAIL_SEND = 16 * 1024;
    let lastTailAt = 0;
    /** 最近输出窗口（滑动保留）：累计超过推送上限后不再实时推送，但结束时把真正的
     *  最后一段补发出去——否则 10 万行的命令，前端看到的是第 8 万行附近的"假尾部"。
     *  只保留最后 64KB，内存有界。 */
    const TAIL_KEEP = 64 * 1024;
    let tailBuf = '';
    // 完整日志落盘（含超出推送上限之后的部分）：前端只显示尾部，全量给「下载完整日志」。
    let logStream: fs.WriteStream | null = null;
    let logName: string | null = null;
    try {
      fs.mkdirSync(LOG_DIR, { recursive: true });
      pruneTerminalLogs();
      logName = `term-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.log`;
      logStream = fs.createWriteStream(path.join(LOG_DIR, logName));
      logStream.on('error', () => {
        logStream = null; // 日志写失败不影响命令本身
      });
    } catch {
      logStream = null;
    }
    /** 执行摘要：不受 512KB 推送上限影响——最后 200 行 + 关键行（错误/结果/产物/步骤）。
     *  编译脚本的最后几行（成功/失败、产物路径）是用户最关心的，截断不能把它们弄丢。 */
    const tailLines: string[] = [];
    const keyLines: string[] = [];
    const KEY_RE =
      /(?:error|fatal|failed|failure|denied|not found|错误|失败|异常|警告|\[RESULT\]|\[PRODUCT\]|=====|产物|tar\.gz|成功|完成)/i; // i18n-ignore: 解析日志关键词
    const remember = (line: string) => {
      if (!line) return;
      if (tailLines[tailLines.length - 1] !== line) tailLines.push(line);
      if (tailLines.length > 200) tailLines.splice(0, tailLines.length - 200);
      if (KEY_RE.test(line) && keyLines[keyLines.length - 1] !== line) {
        keyLines.push(line);
        if (keyLines.length > 80) keyLines.splice(0, keyLines.length - 80);
      }
    };
    const send = (ev: unknown) => {
      if (res.writableEnded) return;
      try {
        res.write(`${JSON.stringify(ev)}\n`);
      } catch {
        /* 客户端已断开：忽略 */
      }
    };
    const push = (type: 'out' | 'err', text: string) => {
      // 完整日志与摘要都按到达顺序记录（不受推送上限影响）
      if (logStream) {
        try {
          logStream.write(text);
        } catch {
          /* 写日志失败：忽略 */
        }
      }
      for (const ln of text.split('\n')) if (ln.trim()) remember(ln);
      tailBuf = (tailBuf + text).slice(-TAIL_KEEP);
      if (!clipped) {
        total += text.length;
        if (total > MAX_STREAM) clipped = true;
      }
      if (clipped) {
        // 运行中定时把最新尾部推给界面（覆盖显示），让用户始终能看到最新进度
        const now = Date.now();
        if (now - lastTailAt < TAIL_PUSH_MS) return;
        lastTailAt = now;
        let tailText = tailBuf.slice(-TAIL_SEND);
        const nl = tailText.indexOf('\n');
        if (nl >= 0) tailText = tailText.slice(nl + 1); // 从整行开始，避免半行/多字节字符被切断
        send({ type: 'tail', text: tailText });
        return;
      }
      send({ type, text });
    };
    /** 关闭日志流并等落盘（下载按钮在 end 之后才可用，避免读到半截文件） */
    const closeLog = () =>
      new Promise<void>((resolve) => {
        if (!logStream) {
          resolve();
          return;
        }
        try {
          logStream.end(() => resolve());
        } catch {
          resolve();
        }
      });
    const summaryOf = () => ({ key: keyLines.slice(-40), tail: tailLines.slice(-30) });
    let r: Awaited<ReturnType<typeof runStream>>;
    /** 本命令的进程组 id：登记后进程排行会把整棵进程树标为「本应用终端」 */
    let terminalPgid: number | undefined;
    try {
      r = await runStream(cmdline, [], {
        shell: true, // 完整命令行：管道 / 重定向 / && 都能用
        cwd,
        decode: 'auto',
        timeoutMs: TIMEOUT_MS,
        signal: ac.signal,
        // 保持 stdin 打开：用户可在面板里输入内容发给运行中的命令（y/n、read 一行等）。
        // 不是 PTY，isatty 类程序仍然跑不了；命令结束/断开后立刻摘除，写不进去。
        openStdin: true,
        onSpawn: (pid) => {
          if (pid) {
            terminalPgid = pid;
            markTerminalProcessGroup(pid);
          }
        },
        onStdinReady: (write) => {
          terminalInputs.set(sessionId, write);
          send({ type: 'start', sessionId });
        },
        env: {
          GIT_TERMINAL_PROMPT: '0',
          GIT_PAGER: 'cat',
          GIT_CONFIG_PARAMETERS: "'color.ui=always'",
        },
        onLine: (line) => {
          push('out', `${line}\n`);
        },
        onStderrLine: (line) => {
          push('err', `${line}\n`);
        },
      });
    } catch (e) {
      terminalInputs.delete(sessionId);
      if (terminalPgid) unmarkTerminalProcessGroup(terminalPgid);
      // 子进程起不来等：响应头已发送，不能再走 sendJson（会 ERR_HTTP_HEADERS_SENT 把进程带崩）
      send({ type: 'err', text: `${(e as Error).message}\n` });
      await closeLog();
      send({ type: 'end', ok: false, code: -1, summary: summaryOf(), logName: logName ?? undefined });
      res.end();
      return true;
    }
    // 命令结束：输入会话作废（之后的写入一律拒绝，避免发到下一个偶然同 id 的会话）
    terminalInputs.delete(sessionId);
    if (terminalPgid) unmarkTerminalProcessGroup(terminalPgid);
    // 命令可能改了工作区/索引 —— 失效状态缓存（同非流式分支）
    invalidateStatusCache(repo.root);
    // clipped 时补发最终尾部：前端用它覆盖显示，保证"最新结果"可见
    // summary 是**不受上限影响**的关键行/最后行（编译脚本的成败与产物路径在这里）
    await closeLog();
    send({
      type: 'end',
      ok: r.code === 0,
      code: r.code,
      aborted: r.aborted === true,
      timedOut: r.timedOut === true,
      clipped,
      tail: clipped ? tailBuf : undefined,
      summary: summaryOf(),
      logName: logName ?? undefined,
    });
    res.end();
    return true;
  }

  if (p !== '/api/terminal/run' || req.method !== 'POST') return false;

  const { repo } = vcsOf();
  const body = await readBody(req);
  const cmdline = String(body.cmd ?? '').trim();
  if (!cmdline) {
    // 命令为空
    sendJson(res, 400, { error: t('srv.emptyCommand') });
    return true;
  }

  // 执行目录：默认仓库根；前端传「文件浏览器的当前目录」（相对仓库根）。
  // **必须校验边界** —— 不校验的话 dir 传 `../..` 就能在仓库外执行命令（安全边界，不是防呆）
  let cwd = repo.root;
  const dirRel = String(body.dir ?? '').trim();
  if (dirRel) {
    const abs = path.resolve(repo.root, dirRel);
    if (!inRepoRoot(repo.root, abs) || !fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      // 执行目录无效（不存在或超出仓库范围）
      sendJson(res, 400, { error: t('srv.invalidCwd') });
      return true;
    }
    cwd = abs;
  }

  // 前端断开（用户 Ctrl+C 中断）→ 杀子进程（与 pull/push 同一套）
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) ac.abort();
  });

  /** 本命令的进程组 id：运行期间在进程排行里标「本应用终端」 */
  let terminalPgid: number | undefined;
  const r = await run(cmdline, [], {
    shell: true, // 完整命令行：管道 / 重定向 / && 都能用
    cwd,
    decode: 'auto', // 内容型输出走编码探测（GBK 内容行不乱码）
    timeoutMs: TIMEOUT_MS,
    signal: ac.signal,
    onSpawn: (pid) => {
      if (pid) {
        terminalPgid = pid;
        markTerminalProcessGroup(pid);
      }
    },
    env: {
      GIT_TERMINAL_PROMPT: '0', // 要账号密码时直接失败，别卡到超时
      GIT_PAGER: 'cat', // 管道里跑分页器会挂住；cat 等价于 --no-pager
      GIT_CONFIG_PARAMETERS: "'color.ui=always'", // 强制上色（见文件头）
    },
  });
  if (terminalPgid) unmarkTerminalProcessGroup(terminalPgid);

  // 命令可能改了工作区/索引（哪怕是失败的中间状态）—— 一律失效状态缓存，否则界面显示旧状态
  invalidateStatusCache(repo.root);

  sendJson(res, 200, {
    ok: r.code === 0,
    code: r.code,
    stdout: r.stdout,
    stderr: r.stderr,
    aborted: r.aborted,
    timedOut: r.timedOut,
  });
  return true;
}
