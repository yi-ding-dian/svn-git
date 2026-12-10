/** 进程级 CPU / 内存采样：顶栏资源浮层与高负载横幅点名共用。
 *
 *  纯 Node 读 /proc，不依赖 ps / top（WSL 精简环境与共享机未必装了）。
 *  **按需采样**：浮层轮询 /api/system/processes 时驱动，系统 CPU 高时横幅也会顺带触发；
 *  内部节流 1 秒，没有订阅者时完全静止（不占后台 CPU）。
 *
 *  CPU 为单核百分比（100 = 占满一个核），与 top / htop 口径一致。
 *  首次出现的进程用「自启动以来的平均值」估值，下一轮即为区间真实值。
 */
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import type { ProcessSnapshot, ProcessStat } from '../../shared/process-stats.js';

const IS_LINUX = process.platform === 'linux';
const CORES = os.cpus().length || 1;
/** 返回条数上限 */
const TOP_LIMIT = 20;
/** 两次采样最小间隔：短于此的请求直接复用上一份快照 */
const SAMPLE_THROTTLE_MS = 1000;
/** 命令行最长保留字符数（界面只显示尾部/悬停看全文） */
const COMMAND_LIMIT = 400;

function sysconf(name: string, fallback: number): number {
  try {
    const v = Number(execFileSync('getconf', [name], { encoding: 'utf8', timeout: 1000, windowsHide: true }).trim());
    return Number.isFinite(v) && v > 0 ? v : fallback;
  } catch {
    return fallback;
  }
}

/** 每秒时钟滴答数与内存页大小：Linux 上一般恒为 100 / 4096，仍按 getconf 取以免特殊架构偏差 */
const CLK_TCK = IS_LINUX ? sysconf('CLK_TCK', 100) : 100;
const PAGE_SIZE = IS_LINUX ? sysconf('PAGESIZE', 4096) : 4096;

/** 系统启动时刻（毫秒）：用它把 starttime（开机后的滴答数）换算成进程运行时长 */
const BOOT_TIME_MS = (() => {
  try {
    const m = fs.readFileSync('/proc/stat', 'utf8').match(/^btime\s+(\d+)/m);
    if (m) return Number(m[1]) * 1000;
  } catch {
    /* 非 Linux：走下面回退 */
  }
  return Date.now() - os.uptime() * 1000;
})();

interface ParsedProc {
  pid: number;
  ppid: number;
  /** 进程组 id（终端命令以独立进程组启动，子孙进程继承） */
  pgrp: number;
  name: string;
  /** utime + stime（每秒时钟滴答数） */
  ticks: number;
  /** 进程启动时刻（开机后的滴答数） */
  startTicks: number;
  memory: number;
  command: string;
}

interface PreviousTicks {
  ticks: number;
  at: number;
}

/** 上一次采样各进程的 CPU 滴答数，用来算区间占用 */
let previous = new Map<number, PreviousTicks>();
let latest: ProcessSnapshot | null = null;
let latestAt = 0;

/** 本应用终端发起的进程组（登记后其整个进程树都标记 fromTerminal） */
const terminalGroups = new Set<number>();

export function markTerminalProcessGroup(pgid: number): void {
  terminalGroups.add(pgid);
}

export function unmarkTerminalProcessGroup(pgid: number): void {
  terminalGroups.delete(pgid);
}

/** uid → 用户名缓存（/etc/passwd 读一次，缺权限时回退成数字） */
let userNames: Map<number, string> | null = null;

function userName(uid: number): string {
  if (!userNames) {
    userNames = new Map();
    try {
      for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
        const parts = line.split(':');
        if (parts.length >= 3 && parts[0]) userNames.set(Number(parts[2]), parts[0]);
      }
    } catch {
      /* 读不到就只用 uid */
    }
  }
  return userNames.get(uid) ?? String(uid);
}

function readUid(pid: number): number | null {
  try {
    const m = fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/^Uid:\s+(\d+)/m);
    return m ? Number(m[1]) : null;
  } catch {
    return null;
  }
}

/** 读单个进程的 stat / statm / cmdline。进程已退出、无权限、内核线程（无 cmdline）均返回 null */
function readProc(pid: number): ParsedProc | null {
  try {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    // comm 可能含空格和括号，必须以最后一个 ') ' 切分；其后字段均为无空格数字
    const open = stat.indexOf('(');
    const close = stat.lastIndexOf(')');
    if (open < 0 || close < open) return null;
    const name = stat.slice(open + 1, close);
    // fields[0] = state（第 3 字段）：ppid=1、pgrp=2、utime=11、stime=12、starttime=19
    const fields = stat.slice(close + 2).trim().split(/\s+/);
    const ppid = Number(fields[1]);
    const pgrp = Number(fields[2]);
    const ticks = Number(fields[11]) + Number(fields[12]);
    const startTicks = Number(fields[19]);
    if (![ppid, pgrp, ticks, startTicks].every(Number.isFinite)) return null;

    let memory = 0;
    try {
      const statm = fs.readFileSync(`/proc/${pid}/statm`, 'utf8').trim().split(/\s+/);
      memory = (Number(statm[1]) || 0) * PAGE_SIZE;
    } catch {
      /* 刚退出：内存记 0，其余信息仍可用 */
    }

    let command = '';
    try {
      // cmdline 以 \0 分隔参数；内核线程为空
      command = fs
        .readFileSync(`/proc/${pid}/cmdline`)
        .toString('utf8')
        .split('\0')
        .filter(Boolean)
        .join(' ');
    } catch {
      return null;
    }
    if (!command) return null; // 内核线程：不参与排行，免得 kworker 抢走「元凶」位置

    return {
      pid,
      ppid,
      pgrp,
      name,
      ticks,
      startTicks,
      memory,
      command: command.length > COMMAND_LIMIT ? `${command.slice(0, COMMAND_LIMIT)}…` : command,
    };
  } catch {
    return null;
  }
}

/** 采样一次进程排行。节流窗口内直接返回上一份快照 */
export function sampleProcesses(): ProcessSnapshot {
  if (!IS_LINUX) return { supported: false, cores: CORES, processes: [] };

  const now = Date.now();
  if (latest && now - latestAt < SAMPLE_THROTTLE_MS) return latest;

  let pids: number[] = [];
  try {
    pids = fs
      .readdirSync('/proc')
      .filter((name) => /^\d+$/.test(name))
      .map(Number);
  } catch {
    return { supported: false, cores: CORES, processes: [] };
  }

  const parsed: ParsedProc[] = [];
  for (const pid of pids) {
    const p = readProc(pid);
    if (p) parsed.push(p);
  }

  const next = new Map<number, PreviousTicks>();
  const rows: { proc: ParsedProc; cpu: number }[] = [];
  for (const proc of parsed) {
    next.set(proc.pid, { ticks: proc.ticks, at: now });
    const prev = previous.get(proc.pid);
    let cpu: number;
    if (prev && now - prev.at >= 100) {
      // 区间真实占用：两次采样之间的滴答增量
      cpu = ((proc.ticks - prev.ticks) / CLK_TCK / ((now - prev.at) / 1000)) * 100;
    } else {
      // 首次出现：自启动以来的平均占用（刚起的进程下一轮就有真值）
      const startedMs = BOOT_TIME_MS + (proc.startTicks / CLK_TCK) * 1000;
      const lifeSec = Math.max(0.05, (now - startedMs) / 1000);
      cpu = (proc.ticks / CLK_TCK / lifeSec) * 100;
    }
    // 防御：计数回绕/负值归零；多线程进程可超过 100（按核数封顶）
    cpu = Math.max(0, Math.min(CORES * 100, cpu));
    rows.push({ proc, cpu });
  }
  previous = next;

  rows.sort((a, b) => b.cpu - a.cpu);
  const processes: ProcessStat[] = rows.slice(0, TOP_LIMIT).map(({ proc, cpu }) => {
    const uid = readUid(proc.pid);
    let cwd = '';
    try {
      cwd = fs.readlinkSync(`/proc/${proc.pid}/cwd`);
    } catch {
      /* 他人进程或已退出：无权限读 cwd */
    }
    const startedMs = BOOT_TIME_MS + (proc.startTicks / CLK_TCK) * 1000;
    return {
      pid: proc.pid,
      ppid: proc.ppid,
      name: proc.name,
      command: proc.command,
      cpu: Math.round(cpu * 10) / 10,
      memory: proc.memory,
      elapsed: Math.max(0, Math.round((now - startedMs) / 1000)),
      user: uid == null ? '' : userName(uid),
      cwd,
      fromTerminal: terminalGroups.has(proc.pgrp),
    };
  });

  latest = { supported: true, cores: CORES, processes };
  latestAt = now;
  return latest;
}

/** 高负载横幅点名：当前 CPU 最高的进程（内核线程已过滤）。无数据时返回 null */
export function topProcessSummary(): { pid: number; name: string } | null {
  if (!IS_LINUX) return null;
  const first = sampleProcesses().processes[0];
  return first ? { pid: first.pid, name: first.name } : null;
}
