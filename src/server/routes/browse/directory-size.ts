/** 目录大小统计端点：GET /api/dir-size?path=<rel>[&force=1]
 *
 *  文件浏览里给文件夹项显示总大小用（列表/网格异步拉取）。递归累加普通文件大小：
 *  - 不跟随符号链接（防循环/越界），读不了的子项跳过；
 *  - 文件数 / 时间上限，超限提前停止并返回 partial=true（前端显示 "123 MB+"）；
 *  - 进程级 30 秒缓存（同一目录反复渲染/切换不重复扫盘；force=1 跳过缓存）。 */
import fs from 'node:fs';
import path from 'node:path';
import { inRepoRootLexical } from '../../path-safety.js';
import { sendJson, type Ctx } from '../../http/response.js';
import { vcsOf } from '../../repo-context.js';
import { t } from '../../../shared/i18n/index.js';
import { MSG_PATH_OUT_OF_BOUNDS } from '../../errors.js';

/** 单次统计上限：文件数 / 耗时（超限返回已统计部分 + partial） */
const MAX_FILES = 50_000;
const MAX_MS = 3_000;
const CACHE_TTL_MS = 30_000;
const CACHE_MAX = 500;

interface DirSizeResult {
  size: number;
  files: number;
  partial: boolean;
}

const cache = new Map<string, DirSizeResult & { ts: number }>();

async function calcDirSize(dir: string): Promise<DirSizeResult> {
  const started = Date.now();
  let size = 0;
  let files = 0;
  let partial = false;
  const stack: string[] = [dir];
  while (stack.length > 0) {
    if (files >= MAX_FILES || Date.now() - started >= MAX_MS) {
      partial = true;
      break;
    }
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(cur, { withFileTypes: true });
    } catch {
      continue; // 无权限/统计期间被删除
    }
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue;
      const abs = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (!ent.isFile()) continue;
      try {
        const st = await fs.promises.lstat(abs);
        size += st.size;
        files += 1;
      } catch {
        continue;
      }
      if (files >= MAX_FILES) {
        partial = true;
        break;
      }
    }
  }
  return { size, files, partial };
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { res, req, url, p } = ctx;
  if (p !== '/api/dir-size') return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const { repo } = vcsOf();
  const rel = url.searchParams.get('path') || '';
  const root = path.resolve(repo.root);
  const abs = path.resolve(root, rel);
  // 词法边界（同 /api/media）：允许仓库内的符号链接目录项；../ 与绝对路径越界仍拦截
  if (!inRepoRootLexical(root, abs)) {
    sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
    return true;
  }
  let st: fs.Stats;
  try {
    st = fs.statSync(abs);
  } catch {
    sendJson(res, 404, { error: t('srv.fileNotFound') });
    return true;
  }
  if (!st.isDirectory()) {
    sendJson(res, 400, { error: t('srv.dirSizeNotDir') });
    return true;
  }
  const force = url.searchParams.get('force') === '1';
  const hit = cache.get(abs);
  if (!force && hit && Date.now() - hit.ts < CACHE_TTL_MS) {
    sendJson(res, 200, { ok: true, size: hit.size, files: hit.files, partial: hit.partial });
    return true;
  }
  const result = await calcDirSize(abs);
  cache.delete(abs);
  cache.set(abs, { ...result, ts: Date.now() });
  if (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  sendJson(res, 200, { ok: true, ...result });
  return true;
}
