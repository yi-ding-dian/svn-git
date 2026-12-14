/** 安装包下载与镜像测速（Windows 环境安装用）。
 *
 *  为什么需要这层：win 环境安装原来走 winget，下载源固定 GitHub、进度不可控；
 *  国内网络下 Git for Windows 的 GitHub release 经常几十 KB/s 或直接超时。
 *  这里提供三件事：
 *  - probeMirror：Range 请求前若干字节测速（用于「哪个镜像好用用哪个」）
 *  - rankMirrors：并发测速、按速度排序
 *  - downloadFromMirrors：按顺序尝试下载，实时进度；连接无数据/持续低速自动换下一个
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

export interface Mirror {
  name: string;
  url: string;
}

export interface MirrorProbe {
  mirror: Mirror;
  /** 字节/秒；失败为 0 */
  speed: number;
  ok: boolean;
}

export interface DownloadProgress {
  received: number;
  total: number;
  /** 字节/秒（滑动窗口） */
  speed: number;
  /** 0-100；总量未知时为 0 */
  percent: number;
}

interface ResponseInfo {
  res: http.IncomingMessage;
  finalUrl: string;
}

/** 国内高校镜像对「无 UA」的请求直接 403（USTC 实测）：带上明确 UA，
 *  既是礼貌也避免被 WAF 误判成爬虫。 */
const DEFAULT_HEADERS: Record<string, string> = {
  'User-Agent': 'svn-git-installer/1.0 (+https://github.com/yi-ding-dian/svn-git)',
};

/** GET 并跟随重定向（最多 5 跳）；只关心响应流，调用方自己读完/销毁 */
function open(url: string, headers: Record<string, string> = {}, redirects = 5): Promise<ResponseInfo> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith('https:') ? https : http;
    const req = mod.get(url, { headers: { ...DEFAULT_HEADERS, ...headers } }, (res) => {
      const code = res.statusCode ?? 0;
      const loc = res.headers.location;
      if (code >= 300 && code < 400 && loc) {
        res.resume();
        if (redirects <= 0) {
          reject(new Error('too many redirects'));
          return;
        }
        resolve(open(new URL(loc, url).toString(), headers, redirects - 1));
        return;
      }
      resolve({ res, finalUrl: url });
    });
    req.on('error', reject);
    // 连接阶段超时：镜像站偶尔卡在 TLS 握手，不能无限等
    req.setTimeout(20_000, () => req.destroy(new Error('connect timeout')));
  });
}

/** 读一小段文本（目录页 / API JSON），超过上限即停 */
async function readLimited(url: string, limit: number, timeoutMs: number): Promise<string> {
  const { res } = await open(url);
  if ((res.statusCode ?? 0) >= 400) {
    res.resume();
    throw new Error(`HTTP ${res.statusCode}`);
  }
  return new Promise<string>((resolve, reject) => {
    let text = '';
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      res.destroy();
      if (err) reject(err);
      else resolve(text);
    };
    const timer = setTimeout(() => finish(new Error('timeout')), timeoutMs);
    res.on('data', (d: Buffer) => {
      text += d.toString('utf8');
      if (text.length >= limit) finish();
    });
    res.on('end', () => finish());
    res.on('error', (e) => finish(e));
  });
}

/** 单个镜像测速：请求前 bytes 字节，算实际下载速度 */
export async function probeMirror(m: Mirror, bytes = 256 * 1024, timeoutMs = 6_000): Promise<MirrorProbe> {
  const started = Date.now();
  try {
    const { res } = await open(m.url, { Range: `bytes=0-${bytes - 1}` });
    if ((res.statusCode ?? 0) >= 400) {
      res.resume();
      return { mirror: m, speed: 0, ok: false };
    }
    const got = await new Promise<number>((resolve) => {
      let n = 0;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        res.destroy();
        resolve(n);
      };
      const timer = setTimeout(finish, timeoutMs);
      res.on('data', (d: Buffer) => {
        n += d.length;
        if (n >= bytes) finish();
      });
      res.on('end', finish);
      res.on('error', finish);
      res.on('close', finish);
    });
    const sec = Math.max(0.001, (Date.now() - started) / 1000);
    return { mirror: m, speed: got / sec, ok: got > 0 };
  } catch {
    return { mirror: m, speed: 0, ok: false };
  }
}

/** 并发测速并按速度降序排序（失败的排最后） */
export async function rankMirrors(
  mirrors: Mirror[],
  opts: { bytes?: number; timeoutMs?: number } = {},
): Promise<MirrorProbe[]> {
  const rs = await Promise.all(mirrors.map((m) => probeMirror(m, opts.bytes, opts.timeoutMs)));
  return rs.sort((a, b) => Number(b.ok) - Number(a.ok) || b.speed - a.speed);
}

export interface DownloadOptions {
  onProgress?: (p: DownloadProgress & { mirror: Mirror }) => void;
  /** 换源回调：from 失败/过慢，改试 to */
  onSwitch?: (from: Mirror, to: Mirror, reason: string) => void;
  /** 连接多久没有新数据算卡死（默认 15s） */
  idleTimeoutMs?: number;
  /** 低于这个速度且持续 lowSpeedWindowMs 就换源（默认 100 KB/s） */
  lowSpeedBps?: number;
  lowSpeedWindowMs?: number;
  signal?: AbortSignal;
}

/** 依次尝试各镜像下载到 dest；全部失败才抛错。返回实际使用的镜像与字节数。 */
export async function downloadFromMirrors(
  mirrors: Mirror[],
  dest: string,
  opts: DownloadOptions = {},
): Promise<{ mirror: Mirror; bytes: number }> {
  let lastErr = '';
  for (let i = 0; i < mirrors.length; i++) {
    const m = mirrors[i]!;
    if (opts.signal?.aborted) throw new Error('aborted');
    try {
      const bytes = await downloadOne(m, dest, opts);
      return { mirror: m, bytes };
    } catch (e) {
      lastErr = (e as Error).message;
      const next = mirrors[i + 1];
      if (next) opts.onSwitch?.(m, next, lastErr);
    }
  }
  throw new Error(lastErr || 'download failed');
}

async function downloadOne(m: Mirror, dest: string, opts: DownloadOptions): Promise<number> {
  const idleTimeoutMs = opts.idleTimeoutMs ?? 15_000;
  const lowSpeedBps = opts.lowSpeedBps ?? 100 * 1024;
  const lowSpeedWindowMs = opts.lowSpeedWindowMs ?? 5_000;
  try {
    fs.rmSync(dest, { force: true });
  } catch {
    /* 删不掉就让写入失败，走换源 */
  }

  const { res } = await open(m.url);
  const code = res.statusCode ?? 0;
  if (code >= 400) {
    res.resume();
    throw new Error(`HTTP ${code}`);
  }
  const total = Number(res.headers['content-length'] ?? 0) || 0;
  const out = fs.createWriteStream(dest);

  return new Promise<number>((resolve, reject) => {
    let received = 0;
    let lastTick = Date.now();
    let lastBytes = 0;
    let lastDataAt = Date.now();
    let settled = false;
    let window: { t: number; b: number }[] = [{ t: Date.now(), b: 0 }];

    const cleanup = () => {
      clearInterval(ticker);
      opts.signal?.removeEventListener('abort', onAbort);
    };
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      res.destroy();
      out.destroy();
      try {
        fs.rmSync(dest, { force: true });
      } catch {
        /* 忽略 */
      }
      reject(err);
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      cleanup();
      out.on('close', () => resolve(received));
      out.end();
    };
    const onAbort = () => fail(new Error('aborted'));
    opts.signal?.addEventListener('abort', onAbort, { once: true });

    res.on('data', (d: Buffer) => {
      received += d.length;
      lastDataAt = Date.now();
      out.write(d);
      const now = Date.now();
      if (now - lastTick >= 500) {
        const sec = Math.max(0.001, (now - lastTick) / 1000);
        opts.onProgress?.({
          received,
          total,
          speed: (received - lastBytes) / sec,
          percent: total > 0 ? Math.min(100, (received / total) * 100) : 0,
          mirror: m,
        });
        lastTick = now;
        lastBytes = received;
      }
    });
    res.on('end', finish);
    res.on('error', (e) => fail(e));
    out.on('error', (e) => fail(e));

    // 每秒检查：无数据超时 / 持续低速
    const ticker = setInterval(() => {
      if (Date.now() - lastDataAt > idleTimeoutMs) {
        fail(new Error('idle timeout'));
        return;
      }
      const now = Date.now();
      window.push({ t: now, b: received });
      window = window.filter((x) => now - x.t <= lowSpeedWindowMs);
      if (window.length >= 2) {
        const a = window[0]!;
        const b = window[window.length - 1]!;
        const sec = Math.max(0.001, (b.t - a.t) / 1000);
        if (b.t - a.t >= lowSpeedWindowMs && (b.b - a.b) / sec < lowSpeedBps) {
          fail(new Error(`slow (${Math.round((b.b - a.b) / sec / 1024)} KB/s)`));
        }
      }
    }, 1000);
  });
}

export { open as openUrlStream, readLimited as readLimitedText };
