/** 清理助手：只读扫描——大文件（按大小排序）与重复文件（大小分组 + SHA-1 比对）。
 *  改为内存任务 + 轮询，支持进度和取消：
 *    POST /api/cleanup-scan-start  { scope: 'project'|'dir', dir?, mode: 'large'|'duplicate', exclude?: string[] } -> { ok, id }
 *    GET  /api/cleanup-scan-status?id=...   -> { ok, state, phase, scanned, hashed, candidates, result?, error? }
 *    POST /api/cleanup-scan-cancel  { id }  -> { ok } */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { sendJson, readBody, type Ctx } from '../http/response.js';
import { vcsOf } from '../repo-context.js';
import { inRepoRoot } from '../path-safety.js';
import { MSG_PATH_OUT_OF_BOUNDS } from '../errors.js';

/** 始终跳过的版本库元数据目录（其余按请求 exclude 追加） */
const ALWAYS_SKIP = new Set(['.git', '.svn']);
const MAX_FILES = 60000;
const MAX_HASH_FILES = 400;
const MAX_HASH_BYTES = 64 * 1024 * 1024;
const TASK_TTL_MS = 10 * 60 * 1000;

interface ScanFile {
  rel: string;
  size: number;
  mtime: number;
}

interface CleanupTask {
  state: 'running' | 'done' | 'error' | 'canceled';
  phase: 'walk' | 'hash' | 'done';
  scanned: number;
  hashed: number;
  candidates: number;
  createdAt: number;
  canceled: boolean;
  result?: unknown;
  error?: string;
}

const tasks = new Map<string, CleanupTask>();

function pruneTasks(): void {
  const now = Date.now();
  for (const [id, t] of tasks) {
    if (now - t.createdAt > TASK_TTL_MS) tasks.delete(id);
  }
}

async function collectFiles(
  rootAbs: string,
  startAbs: string,
  skip: Set<string>,
  task: CleanupTask,
): Promise<{ files: ScanFile[]; truncated: boolean }> {
  const files: ScanFile[] = [];
  let truncated = false;
  const stack = [startAbs];
  while (stack.length > 0) {
    if (task.canceled) break;
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (task.canceled) break;
      if (files.length >= MAX_FILES) {
        truncated = true;
        break;
      }
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skip.has(e.name)) continue;
        stack.push(abs);
      } else if (e.isFile()) {
        try {
          const st = await fsp.stat(abs);
          files.push({
            rel: path.relative(rootAbs, abs).split(path.sep).join('/'),
            size: st.size,
            mtime: Math.round(st.mtimeMs),
          });
          task.scanned = files.length;
        } catch {
          /* 无权限/扫描过程中消失 */
        }
      }
    }
    if (truncated) break;
  }
  return { files, truncated };
}

function hashFile(abs: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    const rs = fs.createReadStream(abs);
    rs.on('data', (c) => h.update(c));
    rs.on('error', reject);
    rs.on('end', () => resolve(h.digest('hex')));
  });
}

async function runScan(
  task: CleanupTask,
  rootAbs: string,
  startAbs: string,
  mode: 'large' | 'duplicate',
  skip: Set<string>,
): Promise<void> {
  try {
    const { files, truncated } = await collectFiles(rootAbs, startAbs, skip, task);
    if (task.canceled) {
      task.state = 'canceled';
      return;
    }
    const totalBytes = files.reduce((a, f) => a + f.size, 0);
    if (mode === 'large') {
      const top = [...files].sort((a, b) => b.size - a.size).slice(0, 200);
      task.result = { mode, truncated, scanned: files.length, totalBytes, files: top };
      task.phase = 'done';
      task.state = 'done';
      return;
    }
    const bySize = new Map<number, ScanFile[]>();
    for (const f of files) {
      if (f.size <= 0 || f.size > MAX_HASH_BYTES) continue;
      const g = bySize.get(f.size);
      if (g) g.push(f);
      else bySize.set(f.size, [f]);
    }
    const candidates = [...bySize.values()].filter((l) => l.length > 1);
    task.candidates = candidates.reduce((a, l) => a + l.length, 0);
    task.phase = 'hash';
    const groups: { size: number; hash: string; files: ScanFile[] }[] = [];
    let hashBudget = MAX_HASH_FILES;
    for (const list of candidates.sort((a, b) => b[0]!.size * (b.length - 1) - a[0]!.size * (a.length - 1))) {
      if (task.canceled) break;
      if (hashBudget <= 0) break;
      const size = list[0]!.size;
      const byHash = new Map<string, ScanFile[]>();
      for (const f of list) {
        if (task.canceled || hashBudget <= 0) break;
        hashBudget -= 1;
        task.hashed += 1;
        try {
          const h = await hashFile(path.join(rootAbs, f.rel));
          const g = byHash.get(h);
          if (g) g.push(f);
          else byHash.set(h, [f]);
        } catch {
          /* 读取失败跳过 */
        }
      }
      for (const [hash, group] of byHash) {
        if (group.length > 1) groups.push({ size, hash, files: group });
      }
    }
    if (task.canceled) {
      task.state = 'canceled';
      return;
    }
    groups.sort((a, b) => b.size * (b.files.length - 1) - a.size * (a.files.length - 1));
    task.result = { mode, truncated, scanned: files.length, totalBytes, groups: groups.slice(0, 100) };
    task.phase = 'done';
    task.state = 'done';
  } catch (e) {
    task.state = 'error';
    task.error = (e as Error).message;
  }
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, p } = ctx;

  if (p === '/api/cleanup-scan-start' && req.method === 'POST') {
    pruneTasks();
    const { repo } = vcsOf();
    if (!repo?.root) {
      sendJson(res, 400, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    const body = await readBody(req);
    const rootAbs = path.resolve(repo.root);
    const scope = body.scope === 'dir' ? 'dir' : 'project';
    const dirRel = String(body.dir ?? '').replace(/^\/+|\/+$/g, '');
    const mode = body.mode === 'duplicate' ? 'duplicate' : 'large';
    const startAbs = scope === 'dir' ? path.resolve(rootAbs, dirRel) : rootAbs;
    if (!inRepoRoot(rootAbs, startAbs) || !fs.existsSync(startAbs) || !fs.statSync(startAbs).isDirectory()) {
      sendJson(res, 400, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    const skip = new Set(ALWAYS_SKIP);
    for (const raw of Array.isArray(body.exclude) ? body.exclude : []) {
      const name = String(raw);
      if (name && !/[\\/]/.test(name) && name !== '.' && name !== '..') skip.add(name);
    }
    const id = crypto.randomUUID();
    const task: CleanupTask = {
      state: 'running',
      phase: 'walk',
      scanned: 0,
      hashed: 0,
      candidates: 0,
      createdAt: Date.now(),
      canceled: false,
    };
    tasks.set(id, task);
    void runScan(task, rootAbs, startAbs, mode, skip);
    sendJson(res, 200, { ok: true, id });
    return true;
  }

  if (p === '/api/cleanup-scan-status' && req.method === 'GET') {
    const id = ctx.url.searchParams.get('id') || '';
    const task = tasks.get(id);
    if (!task) {
      sendJson(res, 404, { ok: false, error: t404() });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      state: task.state,
      phase: task.phase,
      scanned: task.scanned,
      hashed: task.hashed,
      candidates: task.candidates,
      ...(task.result ? { result: task.result } : {}),
      ...(task.error ? { error: task.error } : {}),
    });
    return true;
  }

  if (p === '/api/cleanup-scan-cancel' && req.method === 'POST') {
    const body = await readBody(req);
    const task = tasks.get(String(body.id ?? ''));
    if (task && task.state === 'running') task.canceled = true;
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}

function t404(): string {
  return 'task not found';
}
