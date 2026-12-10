/** 系统资源（CPU / 内存）实时采样：远程访问顶栏状态条用。
 *
 *  CPU 用后台定时采样（cpus() times 差值），避免每次请求都等一个采样窗口；
 *  内存每次请求即时读取。两个指标都是「应用所在环境」口径：WSL 里就是 WSL 虚拟机，
 *  上限由 Windows 侧 .wslconfig 的 memory/processors 决定。
 */
import fs from 'node:fs';
import os from 'node:os';
import type { SystemStats } from '../../shared/system.js';
import { sendJson, type Ctx } from '../http/response.js';
import { topProcessSummary } from '../processes/sampler.js';

/** CPU 采样周期 */
const SAMPLE_MS = 2000;

/** CPU 达到这个水平才顺带采样进程排行，给高负载横幅点名（平时不跑遍历） */
const TOP_PROCESS_PERCENT = 80;

const CORES = os.cpus().length;
const CPU_MODEL = os.cpus()[0]?.model ?? '';
const LOAD_SUPPORTED = process.platform !== 'win32';

function cpuTimes(): { idle: number; total: number } {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

let previous = cpuTimes();
let cpuPercent = 0;

/** 网络：/proc/net/dev 两次采样的字节差。虚拟网卡不算（docker/veth/回环等） */
const VIRTUAL_IFACE_RE = /^(lo|docker|veth|br-|virbr|vmnet|tun|tap|vnet)/i;

interface NetCounters {
  name: string;
  /** 累计接收字节 */
  rx: number;
  /** 累计发送字节 */
  tx: number;
}

function readNetCounters(): NetCounters[] | null {
  try {
    const text = fs.readFileSync('/proc/net/dev', 'utf8');
    const out: NetCounters[] = [];
    for (const line of text.split('\n')) {
      const colon = line.indexOf(':');
      if (colon < 0) continue;
      const name = line.slice(0, colon).trim();
      if (!name || VIRTUAL_IFACE_RE.test(name)) continue;
      // 冒号后：接收 bytes packets errs drop fifo frame compressed multicast | 发送 bytes packets …
      const f = line.slice(colon + 1).trim().split(/\s+/);
      out.push({ name, rx: Number(f[0]) || 0, tx: Number(f[8]) || 0 });
    }
    return out.length ? out : null;
  } catch {
    /* 非 Linux：不提供网络速率 */
    return null;
  }
}

let previousNet = readNetCounters();
let previousNetAt = Date.now();
/** 各网卡实时速率（字节/秒） */
let netRates: { name: string; rx: number; tx: number }[] = [];
/** 累计流量（按网卡计数求和） */
let netTotals = { rx: 0, tx: 0 };

setInterval(() => {
  const now = cpuTimes();
  const total = now.total - previous.total;
  const idle = now.idle - previous.idle;
  cpuPercent = total > 0 ? Math.min(100, Math.max(0, (1 - idle / total) * 100)) : 0;
  previous = now;

  // 网络速率与 CPU 同一采样窗口
  const nowNet = readNetCounters();
  const nowMs = Date.now();
  if (nowNet) {
    const dt = (nowMs - previousNetAt) / 1000;
    const prevByName = new Map((previousNet ?? []).map((n) => [n.name, n]));
    netRates = nowNet.map((n) => {
      const prev = prevByName.get(n.name);
      return {
        name: n.name,
        rx: prev && dt > 0 ? Math.max(0, (n.rx - prev.rx) / dt) : 0,
        tx: prev && dt > 0 ? Math.max(0, (n.tx - prev.tx) / dt) : 0,
      };
    });
    netTotals = {
      rx: nowNet.reduce((s, n) => s + n.rx, 0),
      tx: nowNet.reduce((s, n) => s + n.tx, 0),
    };
    previousNet = nowNet;
    previousNetAt = nowMs;
  }
}, SAMPLE_MS).unref();

/** 是否 WSL：/proc/version 带 microsoft（WSL1/2 都有） */
const IS_WSL = (() => {
  try {
    return /microsoft/i.test(fs.readFileSync('/proc/version', 'utf8'));
  } catch {
    return false;
  }
})();

/** 内存：Linux/WSL 用 MemTotal - MemAvailable；其他平台回退 os */
function memory(): { total: number; used: number; percent: number } {
  try {
    const info = fs.readFileSync('/proc/meminfo', 'utf8');
    const pick = (key: string): number | null => {
      const m = info.match(new RegExp(`^${key}:\\s+(\\d+) kB`, 'm'));
      return m ? Number(m[1]) * 1024 : null;
    };
    const total = pick('MemTotal');
    const available = pick('MemAvailable');
    if (total && available != null) {
      const used = Math.max(0, total - available);
      return { total, used, percent: (used / total) * 100 };
    }
  } catch {
    /* 非 Linux：走下面的回退 */
  }
  const total = os.totalmem();
  const used = Math.max(0, total - os.freemem());
  return { total, used, percent: total > 0 ? (used / total) * 100 : 0 };
}

function snapshot(): SystemStats {
  const mem = memory();
  return {
    cpu: Math.round(cpuPercent * 10) / 10,
    cores: CORES,
    cpuModel: CPU_MODEL,
    memory: {
      total: mem.total,
      used: mem.used,
      percent: Math.round(mem.percent * 10) / 10,
    },
    load: os.loadavg(),
    loadSupported: LOAD_SUPPORTED,
    uptime: os.uptime(),
    wsl: IS_WSL,
    // 只在真正高负载时点名元凶：正常水平无需为遍历 /proc 付出任何开销
    topProcess: cpuPercent >= TOP_PROCESS_PERCENT ? topProcessSummary() : null,
    network: previousNet
      ? {
          rx: Math.round(netRates.reduce((s, n) => s + n.rx, 0)),
          tx: Math.round(netRates.reduce((s, n) => s + n.tx, 0)),
          rxTotal: netTotals.rx,
          txTotal: netTotals.tx,
          interfaces: netRates.map((n) => ({
            name: n.name,
            rx: Math.round(n.rx),
            tx: Math.round(n.tx),
          })),
        }
      : null,
  };
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, p } = ctx;
  if (p !== '/api/system/stats') return false;
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'method not allowed' });
    return true;
  }
  sendJson(res, 200, snapshot());
  return true;
}
