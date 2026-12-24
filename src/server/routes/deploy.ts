/** 远程部署（发布弹窗「远程部署」tab 的后端）：仅开发机可用。
 *
 *  复用仓库里的 deploy/wsl-preconfig.mjs（与 --ui / CLI 同一套逻辑，不另写一份）：
 *  应用根存在该脚本才 available —— 普通用户的发布版（AppImage/exe/wsl 包）不带 deploy/，自动不可用。
 *  安全边界：本机专属（access-control 的 LOCAL_ONLY_PREFIXES 已拦远程调用）；SSH 密码只在本次请求内存中使用。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readBody, sendJson, type Ctx } from '../http/response.js';
import { t } from '../../shared/i18n/index.js';

/** 应用自身根目录：dist/server/routes → 项目根（开发与打包结构一致） */
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRIPT_PATH = path.join(APP_ROOT, 'deploy', 'wsl-preconfig.mjs');
const RELEASE_DIR = path.join(APP_ROOT, 'deploy', 'release');
const MAX_PACKAGES = 50;
/** 上次测试/部署连接过的服务器（只存地址/端口/用户名，不存密码） */
const TARGET_FILE = path.join(os.homedir(), '.config', 'svngit', 'deploy-target.json');

interface DeployTarget {
  host: string;
  port: number;
  user: string;
}

function loadTarget(): DeployTarget | null {
  try {
    const raw = JSON.parse(fs.readFileSync(TARGET_FILE, 'utf8')) as Record<string, unknown>;
    const host = typeof raw.host === 'string' ? raw.host.trim() : '';
    const user = typeof raw.user === 'string' ? raw.user.trim() : '';
    const port = Number(raw.port);
    if (!host || !user) return null;
    return { host, port: Number.isFinite(port) && port > 0 ? Math.floor(port) : 22, user };
  } catch {
    return null;
  }
}

function saveTarget(ssh: unknown): void {
  try {
    const o = (ssh ?? {}) as Record<string, unknown>;
    const host = String(o.host ?? '').trim();
    const user = String(o.user ?? '').trim();
    if (!host || !user) return;
    const port = Number(o.port) > 0 ? Math.floor(Number(o.port)) : 22;
    fs.mkdirSync(path.dirname(TARGET_FILE), { recursive: true });
    fs.writeFileSync(TARGET_FILE, JSON.stringify({ host, port, user }, null, 2) + '\n');
    fs.chmodSync(TARGET_FILE, 0o600);
  } catch {
    /* 记住服务器失败不影响部署/测试本身 */
  }
}

interface DeployPackageItem {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
  mtime: string;
}

function fmtMtime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function available(): boolean {
  try {
    return fs.statSync(SCRIPT_PATH).isFile();
  } catch {
    return false;
  }
}

/** 本地部署包候选：deploy/release 下的 wsl 包（排除预配置产物），按修改时间倒序 */
function listWslPackages(): DeployPackageItem[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(RELEASE_DIR);
  } catch {
    return [];
  }
  const items: DeployPackageItem[] = [];
  for (const name of names) {
    if (!/\.tar\.gz$/i.test(name) || /-preconfig\.tar\.gz$/i.test(name)) continue;
    const abs = path.join(RELEASE_DIR, name);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) continue;
      items.push({ name, path: abs, size: st.size, mtimeMs: st.mtimeMs, mtime: fmtMtime(st.mtimeMs) });
    } catch {
      /* 竞态删除：跳过 */
    }
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items.slice(0, MAX_PACKAGES);
}

/** wsl-preconfig.mjs 的导出函数（动态 import：仅开发机存在时才加载） */
interface DeployCore {
  sshTest(sshInput: unknown): Promise<{
    host: string;
    port: number;
    user: string;
    target: string;
    home: string;
    keyPath: string;
  }>;
  sshBrowse(ssh: unknown, dir: unknown): Promise<Record<string, unknown>>;
  sshPreview(input: Record<string, unknown>): Promise<Record<string, unknown>>;
  sshDeploy(input: Record<string, unknown>, logs: { push: (...items: unknown[]) => void }): Promise<{
    ok: boolean;
    summary: unknown;
    warning?: string;
  }>;
  defaultIdentityFile(host: string, port: number, user: string): string;
}

let corePromise: Promise<DeployCore> | null = null;

function loadCore(): Promise<DeployCore> {
  if (!corePromise) {
    corePromise = import(pathToFileURL(SCRIPT_PATH).href).then((m) => m as DeployCore);
    corePromise.catch(() => {
      corePromise = null; // 加载失败允许下次重试
    });
  }
  return corePromise;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** 同一时间只允许一个部署任务（避免两条部署并发解压/重启） */
let deploying = false;

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, p } = ctx;
  if (!p.startsWith('/api/deploy/')) return false;

  if (p === '/api/deploy/status' && req.method === 'GET') {
    const ok = available();
    if (!ok) {
      sendJson(res, 200, { available: false, packages: [], defaultKey: '', saved: null });
      return true;
    }
    let defaultKey = '';
    try {
      const core = await loadCore();
      defaultKey = typeof core.defaultIdentityFile === 'function' ? core.defaultIdentityFile('', 0, '') : '';
    } catch {
      /* 加载失败：前端仍可手填私钥路径 */
    }
    sendJson(res, 200, { available: true, packages: listWslPackages(), defaultKey, saved: loadTarget() });
    return true;
  }

  if (!available()) {
    sendJson(res, 404, { error: t('srv.deployUnavailable') });
    return true;
  }

  if (p === '/api/deploy/test' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}) as Record<string, unknown>);
    try {
      const core = await loadCore();
      const r = await core.sshTest(body.ssh ?? {});
      saveTarget(body.ssh ?? {});
      sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: errMsg(e) });
    }
    return true;
  }

  if (p === '/api/deploy/browse' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}) as Record<string, unknown>);
    try {
      const core = await loadCore();
      const r = await core.sshBrowse(body.ssh ?? {}, body.dir);
      sendJson(res, 200, { ok: true, ...r });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: errMsg(e) });
    }
    return true;
  }

  if (p === '/api/deploy/preview' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}) as Record<string, unknown>);
    try {
      const core = await loadCore();
      const preview = await core.sshPreview(body);
      saveTarget(body.ssh ?? {});
      sendJson(res, 200, { ok: true, preview });
    } catch (e) {
      sendJson(res, 200, { ok: false, error: errMsg(e) });
    }
    return true;
  }

  if (p === '/api/deploy/run' && req.method === 'POST') {
    const body = await readBody(req).catch(() => ({}) as Record<string, unknown>);
    if (deploying) {
      sendJson(res, 409, { error: t('srv.deployRunning') });
      return true;
    }
    deploying = true;
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    const gone = () => res.writableEnded || res.destroyed;
    const send = (ev: unknown) => {
      if (gone()) return;
      try {
        res.write(JSON.stringify(ev) + '\n');
      } catch {
        /* 连接已断 */
      }
    };
    // sshDeploy 的 logs 只用到 push：转发到 NDJSON 流（多行拆成多条 log 事件）
    const logs = {
      push: (...items: unknown[]) => {
        for (const it of items) {
          for (const line of String(it).split('\n')) send({ type: 'log', line });
        }
      },
    };
    try {
      const core = await loadCore();
      const result = await core.sshDeploy(body, logs);
      send({ type: 'done', ok: true, summary: result.summary ?? null, warning: result.warning ?? null });
    } catch (e) {
      send({ type: 'error', message: errMsg(e) });
    } finally {
      deploying = false;
      if (!gone()) {
        try {
          res.end();
        } catch {
          /* 已断开 */
        }
      }
    }
    return true;
  }

  return false;
}
