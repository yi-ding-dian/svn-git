/** 压缩 / 解压端点（ZIP、tar、tar.gz）。
 *
 *  - POST /api/archive-compress  { dir, paths[], format: 'zip'|'tar.gz', name }
 *  - POST /api/archive-extract   { file, destDir }
 *
 *  安全：所有路径必须在工作副本内；解压前逐条校验包内路径（zip slip / tar slip）、
 *  符号链接跳过、条目数/总大小有上限；目标已存在（任一文件或目录）整批拒绝。
 *  进度：走 transfer-progress（通道 `archive:<输出/目标>`），失败/取消时删除半成品。
 */
import fs from 'node:fs';
import path from 'node:path';
import { sendJson, readBody, type Ctx } from '../http/response.js';
import { vcsOf, invalidateStatusCache } from '../repo-context.js';
import { inRepoRoot } from '../path-safety.js';
import { MSG_PATH_OUT_OF_BOUNDS } from '../errors.js';
import { t } from '../../shared/i18n/index.js';
import { progressStart, progressReport, progressDone } from '../../transfer-progress.js';
import {
  ARCHIVE_MAX_ENTRIES,
  ARCHIVE_MAX_TOTAL_BYTES,
  archiveKindOf,
  collectEntries,
  insideRoot,
  safeArcName,
} from '../archive/common.js';
import { createZip, extractZip, readZipEntries, readZipEntry } from '../archive/zip.js';
import { createTarGz, extractTar, readTarEntries, readTarEntry } from '../archive/tar.js';

type ZipEntryLike = { name: string; size: number; isDir: boolean };

function entrySize(e: unknown): number {
  const x = e as { usize?: number; size?: number };
  return x.usize ?? x.size ?? 0;
}

/** 客户端断开（取消/关页面）→ abort：req 与 res 都听，避免不同 Node 版本只触发其中一边 */
function bindAbort(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse): AbortController {
  const ac = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) ac.abort();
  };
  req.on('aborted', onClose);
  req.on('close', onClose);
  res.on('close', onClose);
  return ac;
}

/** 取消/失败后的半成品清理：删 created（含正在写的文件），再自底向上删本次建出来的空目录 */
function cleanupCreated(destAbs: string, created: string[]): void {
  const dirs = new Set<string>();
  for (const abs of created) {
    let d = path.dirname(abs);
    while (insideRoot(destAbs, d)) {
      dirs.add(d);
      d = path.dirname(d);
    }
  }
  for (const abs of [...created].reverse()) {
    try {
      fs.rmSync(abs, { recursive: true, force: true });
    } catch {
      /* 清不掉就留着，不让清理失败盖住原始错误 */
    }
  }
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) {
    try {
      fs.rmdirSync(d);
    } catch {
      /* 非空/已删：忽略 */
    }
  }
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, p } = ctx;

  // ---------------- 压缩 ----------------
  if (p === '/api/archive-compress' && req.method === 'POST') {
    const { repo } = vcsOf();
    const body = await readBody(req);
    const dirRel = String(body.dir ?? '').replace(/^\/+|\/+$/g, '');
    const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
    const format = body.format === 'tar.gz' ? 'tar.gz' : 'zip';
    let name = String(body.name ?? '').trim();
    if (!name || /[\\/]/.test(name) || name === '.' || name === '..' || name.includes('\0')) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveBadName') });
      return true;
    }
    const ext = format === 'zip' ? '.zip' : '.tar.gz';
    if (!name.toLowerCase().endsWith(ext)) name += ext;
    const dirAbs = path.resolve(repo.root, dirRel);
    if (!inRepoRoot(repo.root, dirAbs) || !fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) {
      sendJson(res, 400, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    const outAbs = path.join(dirAbs, name);
    if (!inRepoRoot(repo.root, outAbs)) {
      sendJson(res, 403, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    if (fs.existsSync(outAbs)) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveExists', { name }) });
      return true;
    }
    // 选中项是**相对仓库根**的路径（与文件列表里的 rel 一致）：按仓库根解析，
    // 再限制在当前目录内（防 ../ 与跨目录压缩）。
    for (const rel of paths) {
      const abs = path.resolve(repo.root, rel);
      if (!inRepoRoot(repo.root, abs) || !insideRoot(dirAbs, abs)) {
        sendJson(res, 403, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
        return true;
      }
    }
    const ac = bindAbort(req, res);
    let entries: { abs: string; name: string; size: number }[];
    try {
      entries = await collectEntries(repo.root, paths, ac.signal);
    } catch (e) {
      if (ac.signal.aborted) sendJson(res, 200, { ok: false, canceled: true, error: t('srv.archiveCanceled') });
      else sendJson(res, 500, { ok: false, error: t('srv.archiveFailed', { msg: (e as Error).message }) });
      return true;
    }
    if (entries.length === 0) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveEmpty') });
      return true;
    }
    if (entries.length > ARCHIVE_MAX_ENTRIES) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveTooMany') });
      return true;
    }
    const total = entries.reduce((n, e) => n + e.size, 0);
    if (total > ARCHIVE_MAX_TOTAL_BYTES) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveTooLarge') });
      return true;
    }
    const chan = `archive:${outAbs}`;
    progressStart(chan, total);
    const onProgress = (files: number, bytes: number) => progressReport(chan, files, bytes, 'archive');
    try {
      if (format === 'zip') await createZip(entries, outAbs, { total, signal: ac.signal, onProgress });
      else await createTarGz(entries, outAbs, { total, signal: ac.signal, onProgress });
      invalidateStatusCache(repo.root);
      sendJson(res, 200, {
        ok: true,
        path: path.relative(repo.root, outAbs),
        files: entries.length,
        bytes: total,
      });
    } catch (e) {
      try {
        fs.unlinkSync(outAbs);
      } catch {
        /* 半成品可能还没建出来 */
      }
      if (ac.signal.aborted) sendJson(res, 200, { ok: false, canceled: true, error: t('srv.archiveCanceled') });
      else sendJson(res, 500, { ok: false, error: t('srv.archiveFailed', { msg: (e as Error).message }) });
    } finally {
      progressDone(chan);
    }
    return true;
  }

  // ---------------- 只读浏览：条目列表 / 单条目内容 ----------------
  if (p === '/api/archive-list' && req.method === 'POST') {
    const { repo } = vcsOf();
    const body = await readBody(req);
    const fileRel = String(body.file ?? '').replace(/^\/+/, '');
    const fileAbs = path.resolve(repo.root, fileRel);
    if (!inRepoRoot(repo.root, fileAbs) || !fs.existsSync(fileAbs) || !fs.statSync(fileAbs).isFile()) {
      sendJson(res, 400, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    const kind = archiveKindOf(fileAbs);
    if (!kind) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveUnsupported') });
      return true;
    }
    try {
      const list =
        kind === 'zip'
          ? readZipEntries(fileAbs).map((e) => ({ name: e.name, size: e.usize, isDir: e.isDir }))
          : (await readTarEntries(fileAbs, kind)).map((e) => ({ name: e.name, size: e.size, isDir: e.isDir }));
      if (list.length > ARCHIVE_MAX_ENTRIES) {
        sendJson(res, 400, { ok: false, error: t('srv.archiveTooMany') });
        return true;
      }
      sendJson(res, 200, { ok: true, kind, entries: list });
    } catch {
      sendJson(res, 400, { ok: false, error: t('srv.archiveUnsupported') });
    }
    return true;
  }
  if (p === '/api/archive-entry' && req.method === 'GET') {
    const { repo } = vcsOf();
    const fileRel = (ctx.url.searchParams.get('file') || '').replace(/^\/+/, '');
    const entry = ctx.url.searchParams.get('entry') || '';
    const fileAbs = path.resolve(repo.root, fileRel);
    if (!inRepoRoot(repo.root, fileAbs) || !fs.existsSync(fileAbs) || !fs.statSync(fileAbs).isFile()) {
      sendJson(res, 400, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    const kind = archiveKindOf(fileAbs);
    if (!kind) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveUnsupported') });
      return true;
    }
    const MAX_ENTRY = 50 * 1024 * 1024;
    try {
      const data =
        kind === 'zip' ? readZipEntry(fileAbs, entry, MAX_ENTRY) : await readTarEntry(fileAbs, kind, entry, MAX_ENTRY);
      if (!data) {
        sendJson(res, 404, { ok: false, error: t('srv.fileNotFound') });
        return true;
      }
      const ext = entry.split('.').pop()?.toLowerCase() ?? '';
      const IMG_MIME: Record<string, string> = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
        webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon', svg: 'image/svg+xml',
      };
      const TEXT_RE = /^(txt|md|markdown|log|json|jsonc|ya?ml|toml|ini|cfg|conf|env|xml|html?|css|scss|less|js|mjs|cjs|ts|tsx|jsx|vue|svelte|py|rb|php|java|kt|kts|scala|groovy|lua|r|dart|c|h|cc|cpp|cxx|hpp|hh|m|mm|cs|go|rs|swift|sh|bash|zsh|fish|bat|cmd|ps1|sql|graphql|proto|cmake|mk|gradle|csv|tsv)$/;
      const mime = IMG_MIME[ext] ?? (TEXT_RE.test(ext) ? 'text/plain; charset=utf-8' : 'application/octet-stream');
      res.writeHead(200, { 'Content-Type': mime, 'Content-Length': data.length, 'Cache-Control': 'no-store' });
      res.end(data);
      return true;
    } catch (e) {
      if ((e as { code?: string }).code === 'ELIMIT') {
        sendJson(res, 400, { ok: false, error: t('srv.archiveTooLarge') });
        return true;
      }
      sendJson(res, 400, { ok: false, error: t('srv.archiveUnsupported') });
      return true;
    }
  }

  // ---------------- 解压 ----------------
  if (p === '/api/archive-extract' && req.method === 'POST') {
    const { repo } = vcsOf();
    const body = await readBody(req);
    const fileRel = String(body.file ?? '').replace(/^\/+/, '');
    const destRel = String(body.destDir ?? '').replace(/^\/+|\/+$/g, '');
    const fileAbs = path.resolve(repo.root, fileRel);
    if (!inRepoRoot(repo.root, fileAbs) || !fs.existsSync(fileAbs) || !fs.statSync(fileAbs).isFile()) {
      sendJson(res, 400, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    const kind = archiveKindOf(fileAbs);
    if (!kind) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveUnsupported') });
      return true;
    }
    const destAbs = path.resolve(repo.root, destRel);
    // 目标目录允许不存在（如「解压到子文件夹 newdir/」）：extractZip/extractTar 内部会递归创建；存在则必须仍是目录
    if (!inRepoRoot(repo.root, destAbs) || (fs.existsSync(destAbs) && !fs.statSync(destAbs).isDirectory())) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveNoDest') });
      return true;
    }
    let zipEntries: ReturnType<typeof readZipEntries> | null = null;
    let entries: ZipEntryLike[];
    try {
      if (kind === 'zip') {
        zipEntries = readZipEntries(fileAbs);
        entries = zipEntries.map((e) => ({ name: e.name, size: e.usize, isDir: e.isDir }));
      } else {
        entries = await readTarEntries(fileAbs, kind);
      }
    } catch (e) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveUnsupported') });
      return true;
    }
    if (entries.length === 0) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveEmpty') });
      return true;
    }
    if (entries.length > ARCHIVE_MAX_ENTRIES) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveTooMany') });
      return true;
    }
    let total = 0;
    const conflicts: string[] = [];
    try {
      for (const e of entries) {
        const safe = safeArcName(e.name);
        if (!safe) throw new Error('unsafe');
        const target = path.resolve(destAbs, safe);
        if (!insideRoot(destAbs, target)) throw new Error('unsafe');
        if (fs.existsSync(target)) conflicts.push(safe);
        total += entrySize(e);
      }
    } catch {
      sendJson(res, 400, { ok: false, error: t('srv.archiveUnsafe') });
      return true;
    }
    if (conflicts.length > 0) {
      sendJson(res, 400, {
        ok: false,
        error: t('srv.archiveConflict', { n: conflicts.length }),
        conflicts: conflicts.slice(0, 10),
      });
      return true;
    }
    if (total > ARCHIVE_MAX_TOTAL_BYTES) {
      sendJson(res, 400, { ok: false, error: t('srv.archiveTooLarge') });
      return true;
    }
    const ac = bindAbort(req, res);
    const chan = `archive:${destAbs}`;
    progressStart(chan, total);
    const onProgress = (files: number, bytes: number) => progressReport(chan, files, bytes, 'archive');
    const created: string[] = [];
    try {
      if (kind === 'zip') {
        await extractZip(fileAbs, destAbs, zipEntries!, { signal: ac.signal, onProgress, created });
      } else {
        await extractTar(fileAbs, destAbs, kind, { signal: ac.signal, onProgress, created });
      }
      invalidateStatusCache(repo.root);
      // 本次解压创建的顶层条目名（相对解压目标目录）：前端解压完成后据此选中/高亮解压出的内容
      const topItems = new Set<string>();
      for (const c of created) {
        const rel = path.relative(destAbs, c);
        if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
        const first = rel.split(path.sep)[0];
        if (first) topItems.add(first);
      }
      sendJson(res, 200, {
        ok: true,
        dir: path.relative(repo.root, destAbs),
        files: created.length,
        items: [...topItems],
      });
    } catch (e) {
      // 半成品清理：记录的都是本次新建的路径（预检已保证目标原本不存在）
      cleanupCreated(destAbs, created);
      if (ac.signal.aborted) sendJson(res, 200, { ok: false, canceled: true, error: t('srv.archiveCanceled') });
      else sendJson(res, 500, { ok: false, error: t('srv.archiveExtractFailed', { msg: (e as Error).message }) });
    } finally {
      progressDone(chan);
    }
    return true;
  }

  return false;
}
