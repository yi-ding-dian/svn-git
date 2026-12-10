/** 子进程执行封装：支持 stdin 传参（svn --password-from-stdin）、超时、输出上限 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { decodeMixedText } from '../shared/text.js';

/** 优雅中断宽限期：先 SIGINT，超时后再 SIGKILL */
const GRACE_MS = 1200;

/** 杀掉子进程及其派生进程：Unix 杀整个进程组（负 pid）；
 *  Windows 没有进程组语义，用 `taskkill /T /F` 杀进程树——否则打包脚本里的
 *  cmd → npm → electron-builder 链会留下孤儿继续跑。
 *
 *  **graceful**（用户中断/断开连接）：先发 SIGINT（等同 Ctrl+C）——
 *  普通命令正常退出；`docker exec` 会把 SIGINT 转发进容器，
 *  容器内的 make/g++ 也能收到信号。宽限期后再 SIGKILL 宿主机进程组兜底。
 *  超时 / 早停 / 应用退出仍直接 SIGKILL（不需要优雅）。 */
function killProcessTree(child: ChildProcess, graceful = false): void {
  const pid = child.pid;
  if (graceful && pid && process.platform !== 'win32') {
    try {
      process.kill(-pid, 'SIGINT');
    } catch {
      /* ESRCH（进程已退出）等：忽略 */
    }
    const timer = setTimeout(() => {
      try {
        process.kill(-pid, 0); // 组里还有进程才杀，避免误伤复用的进程组 ID
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* 组已空 */
      }
    }, GRACE_MS);
    timer.unref();
    return;
  }
  if (graceful && pid) {
    // Windows：先请求正常结束（不带 /F），宽限期后再强制杀进程树
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T'], { stdio: 'ignore', windowsHide: true, timeout: 2000 });
    } catch {
      /* 已退出 */
    }
    const timer = setTimeout(() => {
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
      } catch {
        /* 已退出 */
      }
    }, GRACE_MS);
    timer.unref();
    return;
  }
  try {
    if (process.platform === 'win32') {
      if (child.pid) {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
          timeout: 5000,
        });
      } else {
        child.kill('SIGKILL');
      }
    } else if (child.pid) {
      process.kill(-child.pid, 'SIGKILL');
    } else {
      child.kill('SIGKILL');
    }
  } catch {
    /* ESRCH（进程已退出）等：忽略 */
  }
}

/** 还活着的子进程（run / runStream 共用）。
 *  **为什么留着这个集合**：app 退出时要把它们收掉——否则会留下孤儿：git/svn 还在往目标目录写，
 *  那个目录就被占住删不掉（用户实报：关掉 app 后 D:\gitProjects\Ai-desktop-pet 删不动）。
 *  进程自然退出时从集合里摘掉，正常状态下它是空的。 */
const liveChildren = new Set<ChildProcess>();

/** 登记子进程，退出即摘除（run / runStream 的 spawn 之后各调一次） */
function trackChild(child: ChildProcess): void {
  liveChildren.add(child);
  const drop = () => liveChildren.delete(child);
  child.once('exit', drop);
  child.once('error', drop);
}

/** 收掉所有还活着的子进程（app 退出前调用，见 main/index.ts 的 exit/SIGINT 钩子）。
 *  与 killTree 同一套杀法：POSIX 杀进程组（连孙进程），Windows 只能单杀（无进程组语义）。
 *  异常退出（强杀/崩溃）走不到这里 —— 那条路由 inflight.ts 的 recoverInflight 在下次启动时兜底。 */
export function killAllChildren(): void {
  for (const child of liveChildren) {
    try {
      if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
      else child.kill('SIGKILL');
    } catch {
      /* ESRCH（已退出）等：忽略 */
    }
  }
  liveChildren.clear();
}

export interface RunOptions {
  cwd?: string;
  /** 写入 stdin 的数据（如密码），写后关闭 */
  stdinData?: string;
  /** 保持 stdin 打开：执行期间可通过 onStdinReady 拿到的写入函数继续发送内容
   *  （终端面板的交互式输入：脚本问 y/n、read 一行等）。默认 false——写完/无数据立即关闭，
   *  免得等输入的命令一直挂到超时。 */
  openStdin?: boolean;
  /** openStdin 时在子进程就绪后回调写入函数；进程已退出/管道关闭时写入被忽略 */
  onStdinReady?: (write: (data: string) => void) => void;
  timeoutMs?: number;
  /** 输出上限，默认 64MB */
  maxBuffer?: number;
  /** stderr **按行**回调（进度类输出用：git clone --progress 靠 `\r` 原地刷新，故 `\r` 与 `\n` 都当分隔）。
   *  回调只做阅读，不改动 run 的返回值语义（stderr 照常完整收集） */
  onStderrLine?: (line: string) => void;
  /** stdout **按行**回调（构建日志这类"边跑边看"的场景；切行规则同 onStderrLine）。
   *  同样只做阅读，stdout 照常完整收集 */
  onStdoutLine?: (line: string) => void;
  /** 取消信号（如前端请求断开），触发后杀掉子进程 */
  signal?: AbortSignal;
  /** 用 shell 执行：`cmd` 作为**完整命令行**（支持管道 / 重定向 / &&），`args` 忽略。
   *  **只给终端用** —— 其他调用点都走"命令 + 参数"数组形式，不经 shell 是刻意的
   *  （避免文件名/用户输入被当成 shell 语法解释）。 */
  shell?: boolean;
  /** 额外环境变量（合并到 process.env，如 GIT_ASKPASS） */
  env?: Record<string, string>;
  /** 输出解码方式：
   *  - 'utf8'（默认，与改动前完全一致）：一律按 UTF-8 解。
   *    **凡是带路径的机器输出都必须保持这个**（status / log --name-status / ls-tree / --xml …）——
   *    路径是"字节身份"，猜编码解出来的字符串在 Linux 上永远匹配不上 fs 里的真实文件名；
   *    Windows 上 git 本来就用 UTF-8 输出路径，猜只会引入误判。
   *  - 'auto'：先按 UTF-8 试，不是合法 UTF-8 再按 GB18030（见 shared/text.ts）。
   *    **只给"内容型"调用点用**：cat / show / diff / blame / diffHunks 等，以及 stderr（本地化报错消息）。 */
  decode?: 'utf8' | 'auto';
  /** 原样保留 stdout 字节（在结果里给 stdoutBuf）：二进制搬运专用（svn cat 写回工作区），不经字符串往返 */
  raw?: boolean;
  /** 子进程创建后回调（终端面板据此登记进程组，供进程排行打「本应用终端」标签）。
   *  Unix 下子进程是独立进程组组长（负 pid = 组），pid 即整个进程树的 pgrp。 */
  onSpawn?: (pid: number | undefined) => void;
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  /** raw 模式下的原始 stdout 字节 */
  stdoutBuf?: Buffer;
  /** 超时被杀 */
  timedOut?: boolean;
  /** 被取消（signal abort） */
  aborted?: boolean;
}

/** 流式执行（spawn/超时/取消/组杀与 run 一致）：
 *  stdout **按行回调**（字节层按 \n 拆行、剥行尾 \r、decodeMixedText 解码），不累积——
 *  给"边收边筛、够数就停"的大输出场景用（如远程仓库递归搜索：匹配满上限立即杀进程，
 *  大目录不用遍历完）。onLine 返回 true = 提前停止（杀进程组；调用方自己记早停标记）。
 *  结果里 stdout 恒为空串（内容已随行消费）；stderr 照常收集（报错消息用）。 */
export interface StreamRunOptions extends RunOptions {
  onLine: (line: string) => boolean | void;
  /** stderr 按行实时回调（终端实时输出用）；stderr 照常收集在结果里（报错摘要）。 */
  onStderrLine?: (line: string) => void;
}

export function runStream(cmd: string, args: string[], opts: StreamRunOptions): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const spawnOpts = {
      cwd: opts.cwd,
      stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      // 独立进程组：超时/取消/早停都要能连孙进程一起杀（与 run 一致）
      detached: process.platform !== 'win32',
      // **别让子进程弹黑窗**：后台常驻模式（-d / 打包版）的宿主进程没有控制台，
      // 它起的每个控制台程序（git.exe，尤其 cmd 目录下那个 git.cmd——批处理必须新建控制台）
      // 都会各开一个黑窗口，一屏接一屏（用户实报"一直弹这个窗，很多个"）。
      // 有控制台的宿主（终端里跑）本来就不弹，所以以前没暴露。
      windowsHide: true,
    };
    const child = opts.shell ? spawn(cmd, { ...spawnOpts, shell: true }) : spawn(cmd, args, spawnOpts);
    trackChild(child);
    opts.onSpawn?.(child.pid);

    const killTree = (graceful = false) => killProcessTree(child, graceful);

    const stderr: Buffer[] = [];
    let stderrLen = 0;
    let done = false;
    /** onLine 返回过 true（提前停止）：之后的输出不再回调 */
    let stopped = false;
    /** 未成行的残留字节（一个 chunk 可能截断在多字节字符/行中间） */
    let pending: Buffer = Buffer.alloc(0);
    /** stderr 行回调用：未成行的残留字节 */
    let pendingErr: Buffer = Buffer.alloc(0);
    const finish = (code: number, extra: Partial<RunResult> = {}): RunResult => ({
      code,
      stdout: '',
      // 行/错误都走 decodeMixedText（UTF-8 优先，GB18030 兜底）——Windows 上 svn 的本地化报错是 GBK
      stderr: decodeMixedText(Buffer.concat(stderr)),
      ...extra,
    });

    const maxStderr = opts.maxBuffer ?? 1024 * 1024;
    const timeout = opts.timeoutMs
      ? setTimeout(() => {
          if (!done) {
            killTree();
            resolve(finish(-1, { timedOut: true }));
          }
        }, opts.timeoutMs)
      : null;

    const onAbort = () => {
      if (!done) {
        killTree(true); // 优雅中断：SIGINT 让 docker exec 把信号转进容器，宽限后再 SIGKILL
        resolve(finish(-1, { aborted: true }));
      }
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    const finalize = () => {
      if (done) return;
      done = true;
      if (timeout) clearTimeout(timeout);
      opts.signal?.removeEventListener('abort', onAbort);
    };

    child.stdout.on('data', (d: Buffer) => {
      if (stopped) return;
      pending = pending.length > 0 ? Buffer.concat([pending, d]) : d;
      for (;;) {
        const nl = pending.indexOf(10); // \n
        if (nl < 0) break;
        let line = pending.subarray(0, nl);
        pending = pending.subarray(nl + 1);
        if (line.length > 0 && line[line.length - 1] === 13) line = line.subarray(0, line.length - 1); // \r
        if (opts.onLine(decodeMixedText(line)) === true) {
          stopped = true;
          killTree(); // 够数了：不再等它跑完
          break;
        }
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      if (stderrLen < maxStderr) {
        stderr.push(d);
        stderrLen += d.length;
      }
      // 实时回调：按 \r / \n 拆行（git 的进度也用 \r 刷新），解码与 onLine 同一口径
      if (!opts.onStderrLine) return;
      pendingErr = pendingErr.length > 0 ? Buffer.concat([pendingErr, d]) : d;
      for (;;) {
        let idx = -1;
        for (let i = 0; i < pendingErr.length; i++) {
          const b = pendingErr[i];
          if (b === 10 || b === 13) {
            idx = i;
            break;
          }
        }
        if (idx < 0) break;
        const line = pendingErr.subarray(0, idx);
        pendingErr = pendingErr.subarray(idx + 1);
        // \r\n：把紧跟的 \n 也吃掉，避免产出一行空
        if (pendingErr[0] === 10) pendingErr = pendingErr.subarray(1);
        if (line.length > 0) opts.onStderrLine(decodeMixedText(line));
      }
      // 异常输出（迟迟没有分隔符）：丢弃，别无限涨
      if (pendingErr.length > 8192) pendingErr = Buffer.alloc(0);
    });

    child.on('error', (err) => {
      finalize();
      reject(err);
    });

    child.on('close', (code) => {
      // 最后一行没有换行结尾（如 `echo -n abc`）：补一次回调，别丢
      if (!stopped && pending.length > 0) opts.onLine(decodeMixedText(pending));
      if (opts.onStderrLine && pendingErr.length > 0) opts.onStderrLine(decodeMixedText(pendingErr));
      finalize();
      resolve(finish(code ?? -1));
    });

    if (opts.stdinData !== undefined) {
      child.stdin.on('error', () => {
        /* 子进程提前退出时忽略 */
      });
      child.stdin.write(opts.stdinData);
      child.stdin.end();
    } else if (!opts.openStdin) {
      child.stdin.end();
    }
    if (opts.openStdin && opts.onStdinReady) {
      // 进程提前退出/管道关闭时写入会报 EPIPE：吞掉，由 close 事件收尾
      child.stdin.on('error', () => {
        /* 子进程已退出：忽略 */
      });
      opts.onStdinReady((data) => {
        if (child.stdin.writable) {
          try {
            child.stdin.write(data);
          } catch {
            /* 已关闭：忽略 */
          }
        }
      });
    }
  });
}

export function run(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    // 继承系统 locale（不能强制 LC_ALL=C：C locale 下 svn 无法转换中文文件名导致 E000022）
    // 解析全部使用 XML/porcelain 机器格式，与输出语言无关
    const spawnOpts = {
      cwd: opts.cwd,
      stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
      // 独立进程组（Unix）：取消/超时能连**孙进程**一起杀——如 git push 派生的
      // git-remote-https helper，只杀直接子进程会留下孤儿 helper 挂到 TCP 超时。
      // Windows 无进程组语义，保持原行为（child.kill 单杀）
      detached: process.platform !== 'win32',
      // 别让子进程弹黑窗（同 runStream 的说明：后台常驻模式没有控制台，子进程会各开一个）
      windowsHide: true,
    };
    // shell 模式见 RunOptions.shell：cmd 是完整命令行，args 忽略
    const child = opts.shell ? spawn(cmd, { ...spawnOpts, shell: true }) : spawn(cmd, args, spawnOpts);
    trackChild(child);
    opts.onSpawn?.(child.pid);

    /** 杀整个进程组（detached 起的子进程是组长，负 pid = 组）；已退出/无 pid 时静默 */
    const killTree = (graceful = false) => killProcessTree(child, graceful);

    // 输出解码：默认 utf8（与改动前一致）；'auto' 走探测（UTF-8 → GB18030），只给内容型调用点用
    const dec = (b: Buffer) => (opts.decode === 'auto' ? decodeMixedText(b) : b.toString('utf8'));
    const finish = (code: number, extra: Partial<RunResult> = {}): RunResult => {
      const out = Buffer.concat(stdout);
      const err = Buffer.concat(stderr);
      return { code, stdout: dec(out), stderr: dec(err), ...(opts.raw ? { stdoutBuf: out } : {}), ...extra };
    };

    const maxBuffer = opts.maxBuffer ?? 64 * 1024 * 1024;
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutLen = 0;
    let stderrLen = 0;
    let done = false;

    const timeout = opts.timeoutMs
      ? setTimeout(() => {
          if (!done) {
            killTree();
            resolve(finish(-1, { timedOut: true }));
          }
        }, opts.timeoutMs)
      : null;

    // 取消信号：请求断开（如用户取消更新/推送）→ 杀掉子进程（整组，含孙进程）
    const onAbort = () => {
      if (!done) {
        killTree(true); // 优雅中断：SIGINT 让 docker exec 把信号转进容器，宽限后再 SIGKILL
        resolve(finish(-1, { aborted: true }));
      }
    };
    if (opts.signal) {
      if (opts.signal.aborted) onAbort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    const finalize = () => {
      if (done) return;
      done = true;
      if (timeout) clearTimeout(timeout);
      opts.signal?.removeEventListener('abort', onAbort);
    };

    /** 行回调的缓冲器：`\r` 与 `\n` 都切行（git clone --progress 靠 \r 原地刷同一行，
     *  只认 \n 会攒到结束才拿到）；迟迟不出分隔符（异常输出）直接丢弃，别无限涨。 */
    const makeLineSplitter = (cb: (line: string) => void) => {
      let pending = '';
      return (d: Buffer) => {
        pending += d.toString('utf8');
        for (;;) {
          const i = pending.search(/[\r\n]/);
          if (i < 0) break;
          const line = pending.slice(0, i).trim();
          pending = pending.slice(i + 1);
          if (line) cb(line);
        }
        if (pending.length > 8192) pending = '';
      };
    };
    const stdoutLine = opts.onStdoutLine ? makeLineSplitter(opts.onStdoutLine) : null;
    const stderrLine = opts.onStderrLine ? makeLineSplitter(opts.onStderrLine) : null;

    child.stdout.on('data', (d: Buffer) => {
      if (stdoutLen < maxBuffer) {
        stdout.push(d);
        stdoutLen += d.length;
      }
      stdoutLine?.(d);
    });
    /** onStderrLine 的行缓冲。**`\r` 也要切行**：git clone --progress 就是靠 \r 原地刷同一行，
     *  只认 \n 的话整段进度会攒成一行、直到结束才拿到（那就等于没有进度）。 */
    child.stderr.on('data', (d: Buffer) => {
      if (stderrLen < maxBuffer) {
        stderr.push(d);
        stderrLen += d.length;
      }
      stderrLine?.(d);
    });

    child.on('error', (err) => {
      finalize();
      reject(err);
    });

    child.on('close', (code) => {
      finalize();
      resolve(finish(code ?? -1));
    });

    if (opts.stdinData !== undefined) {
      child.stdin.on('error', () => {
        /* 子进程提前退出时忽略 */
      });
      child.stdin.write(opts.stdinData);
      child.stdin.end();
    } else if (!opts.openStdin) {
      child.stdin.end();
    }
    if (opts.openStdin && opts.onStdinReady) {
      // 进程提前退出/管道关闭时写入会报 EPIPE：吞掉，由 close 事件收尾
      child.stdin.on('error', () => {
        /* 子进程已退出：忽略 */
      });
      opts.onStdinReady((data) => {
        if (child.stdin.writable) {
          try {
            child.stdin.write(data);
          } catch {
            /* 已关闭：忽略 */
          }
        }
      });
    }
  });
}
