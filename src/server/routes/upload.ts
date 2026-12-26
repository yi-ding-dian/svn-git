/** 文件拖入上传端点：冲突预检 + 流式落盘。
 *
 *  为什么单独一个模块：上传的 body 是**原始二进制**（不是 JSON），必须流式写盘——
 *  不能走 util.readBody（那是文本拼接 + 10MB 上限，会把整个文件读进内存）。
 *
 *  协议：
 *  - POST /api/upload-check  body={dir, paths[]}                → { conflicts: string[] }
 *    只探路不传内容：先把冲突挑出来问用户，再决定怎么传，避免白传一遍。
 *  - POST /api/upload?dir=&path=&mode=   body=文件原始字节     → { ok, savedAs, skipped? }
 *    mode: overwrite（默认）/ rename（a.txt → a (1).txt）/ skip
 *  - POST /api/copy-into     body={dir, src, path?, mode?}     → { ok, savedAs, skipped? }
 *    打包版快路径：src 是源绝对路径（Electron webUtils 提供），后端 fs.cp 直接复制，
 *    不经 HTTP 传内容——大文件零拷贝、目录整树复制，且保留权限位与时间戳。
 *
 *  目录结构由调用方保留在 path 里（拖入 foo/bar/a.txt → path=foo/bar/a.txt，落在 <dir>/foo/bar/a.txt）。
 *  不做大小限制（流式写盘不占内存），磁盘满/写失败时删掉半截文件避免留下损坏文件。
 *
 *  浏览器版拖入文件夹作为新 DIR 项目（拿不到本机绝对路径，只能复制导入）：
 *  - POST /api/folder-import/init  body={name}                 → { dir, name }
 *    在 ~/svn-git-projects/ 下新建目录（重名自动加 (2)… 不覆盖已有项目）
 *  - POST /api/folder-import/file?dir=&path=  body=文件原始字节 → { ok }
 *    写入该导入目录内对应相对路径（保留子目录结构）
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type http from 'node:http';
import { sendJson, readBody } from '../http/response.js';
import { vcsOf, invalidateStatusCache } from '../repo-context.js';
import { inRepoRoot } from '../path-safety.js';
import { MSG_PATH_OUT_OF_BOUNDS } from '../errors.js';
import { t } from '../../shared/i18n/index.js';
import type { Ctx } from '../http/response.js';

/** dir/path 拼成绝对路径并校验落在仓库根内；越界或不合法返回 null。
 *  dir 为相对仓库根的目录（'' = 根），rel 是相对 dir 的路径（可含子目录）。 */
function targetOf(repoRoot: string, dir: string, rel: string): string | null {
  // 绝对路径会让 resolve 直接丢弃前面的参数（rel=/etc/passwd → 落到 /etc/passwd），必须先挡掉
  if (!rel || path.isAbsolute(rel) || path.isAbsolute(dir)) return null;
  const abs = path.resolve(repoRoot, dir, rel);
  return inRepoRoot(repoRoot, abs) ? abs : null;
}

/** 浏览器拖入文件夹的导入根目录：~/svn-git-projects（每个拖入的文件夹成为其中一个 DIR 项目） */
function projectsRoot(): string {
  return path.join(os.homedir(), 'svn-git-projects');
}

/** 文件夹名净化：去掉路径分隔符/控制字符/Windows 非法字符，避免拼出目录外路径 */
function sanitizeFolderName(raw: string): string {
  const base = raw
    .replace(/[\\/]+/g, ' ')
    .split('')
    .filter((ch) => {
      const code = ch.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f && !'<>:"|?*'.includes(ch);
    })
    .join('')
    .trim()
    .replace(/^\.+/, '') // 去掉前导点：避免生成 "." / ".." 或以点开头的目录名
    .trim();
  return base.slice(0, 100);
}

/** 同名时的备用名：a.txt → a (1).txt → a (2).txt …… */
function uniquePath(abs: string): string {
  const dir = path.dirname(abs);
  const ext = path.extname(abs);
  const base = path.basename(abs, ext);
  for (let i = 1; i < 1000; i++) {
    const cand = path.join(dir, `${base} (${i})${ext}`);
    if (!fs.existsSync(cand)) return cand;
  }
  return path.join(dir, `${base} (${Date.now()})${ext}`);
}

/** 同目录临时名：与目标位于同一文件系统，rename 才是原子替换 */
function tempPathFor(abs: string): string {
  return path.join(path.dirname(abs), `.${path.basename(abs)}.svngit-tmp-${randomUUID()}`);
}

/** 用临时文件/目录原子替换目标：失败时原内容保持不变。
 *  POSIX 的 rename 可直接覆盖文件（原子）；目标已存在且 replace 失败（Windows 文件 /
 *  任何平台的非空目录）时走两段式：旧目标先改名备份 → 新目标就位 → 删备份；
 *  新目标就位失败则把备份改回去。 */
function replaceAtomically(tmp: string, target: string): void {
  try {
    fs.renameSync(tmp, target);
    return;
  } catch (e) {
    if (!fs.existsSync(target)) throw e;
  }
  const bak = tempPathFor(target);
  fs.renameSync(target, bak);
  try {
    fs.renameSync(tmp, target);
  } catch (e) {
    try {
      fs.renameSync(bak, target); // 新内容就位失败：恢复原文件/目录
    } catch {
      /* 恢复失败：bak 仍留在磁盘上，原数据没有丢 */
    }
    throw e;
  }
  try {
    fs.rmSync(bak, { recursive: true, force: true });
  } catch {
    /* 旧内容删不掉不影响新内容 */
  }
}

/** 目录整树复制的原子替换：先复制到同父目录的临时名，完成后再换入目标。
 *  复制失败只清理临时目录，原目录不受影响（旧实现是先删原目录再 cp，失败即丢失）。 */
async function copyIntoAtomically(src: string, target: string): Promise<void> {
  const tmp = tempPathFor(target);
  try {
    await fs.promises.cp(src, tmp, { recursive: true, force: true });
    replaceAtomically(tmp, target);
  } catch (e) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch {
      /* 临时目录清理失败：忽略 */
    }
    throw e;
  }
}

/** 把请求体流式写入目标（先写同目录临时文件，完成后再原子替换）。
 *  失败只删临时文件——上传中断/磁盘满不能把用户原来的文件删掉。 */
function pipeToFile(req: http.IncomingMessage, abs: string): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = tempPathFor(abs);
    const ws = fs.createWriteStream(tmp);
    let settled = false;
    const fail = (e: Error) => {
      if (settled) return;
      settled = true;
      ws.destroy();
      try {
        fs.unlinkSync(tmp); // 半截临时文件比没有更糟：留着会被当成「已上传成功」
      } catch {
        /* 文件尚未建成，忽略 */
      }
      reject(e);
    };
    req.on('error', fail);
    // 客户端中途取消（XHR abort / 关页面）：不清理会留下半截文件，被当成"已上传成功"
    req.on('aborted', () => fail(new Error('aborted')));
    req.on('close', () => {
      if (!req.complete) fail(new Error('aborted'));
    });
    ws.on('error', fail);
    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      try {
        replaceAtomically(tmp, abs);
        resolve();
      } catch (e) {
        try {
          fs.unlinkSync(tmp);
        } catch {
          /* 已被 rename 走或创建失败：忽略 */
        }
        reject(e as Error);
      }
    });
    req.pipe(ws);
  });
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, url, p } = ctx;

  // ---------- 冲突预检：只传路径列表，返回已存在的目标 ----------
  if (p === '/api/upload-check' && req.method === 'POST') {
    const { repo } = vcsOf();
    const body = await readBody(req);
    const dir = String(body.dir ?? '');
    const paths = Array.isArray(body.paths) ? body.paths.map(String) : [];
    const conflicts: string[] = [];
    for (const rel of paths) {
      const abs = targetOf(repo.root, dir, rel);
      if (!abs) {
        sendJson(res, 403, { error: MSG_PATH_OUT_OF_BOUNDS() });
        return true;
      }
      if (fs.existsSync(abs)) conflicts.push(rel);
    }
    sendJson(res, 200, { conflicts });
    return true;
  }

  // ---------- 上传单个文件：body 是原始字节，流式落盘 ----------
  if (p === '/api/upload' && req.method === 'POST') {
    const { repo } = vcsOf();
    const dir = url.searchParams.get('dir') ?? '';
    const rel = url.searchParams.get('path') ?? '';
    const mode = url.searchParams.get('mode') ?? 'overwrite';
    const abs0 = targetOf(repo.root, dir, rel);
    if (!abs0) {
      sendJson(res, 403, { error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }

    let abs = abs0;
    if (fs.existsSync(abs)) {
      if (mode === 'skip') {
        req.resume(); // 丢弃 body 也要读完，否则连接不干净
        // 已跳过（同名文件已存在）
        sendJson(res, 200, { ok: true, skipped: true, savedAs: rel, message: t('srv.uploadSkipped') });
        return true;
      }
      if (mode === 'rename') abs = uniquePath(abs);
      // overwrite：同名目录不能被文件名替换（旧的流式写入会 EISDIR 失败，这里给明确原因）
      else if (fs.statSync(abs).isDirectory()) {
        req.resume();
        sendJson(res, 400, { error: t('srv.uploadTargetIsDir') });
        return true;
      }
    }

    try {
      await pipeToFile(req, abs);
    } catch (e) {
      // 写入失败: {msg}
      sendJson(res, 500, { ok: false, error: t('srv.writeFailed', { msg: (e as Error).message }) });
      return true;
    }
    // 磁盘文件集变了（新文件 ? / 覆盖后 M），状态缓存必须失效：
    // 否则前端落地后的刷新仍拿旧状态，新文件没有 code，列表显示成干净的 ✓（用户实报）
    invalidateStatusCache(repo.root);
    // 已上传
    sendJson(res, 200, { ok: true, savedAs: path.relative(repo.root, abs), message: t('srv.uploaded') });
    return true;
  }

  // ---------- 打包版快路径：源已在磁盘上（Electron 拿到绝对路径），直接复制 ----------
  // 不走 HTTP 传内容：大文件零拷贝、目录一条命令整树复制，且保留权限位（可执行位）与时间戳——
  // 走上传写出来的文件是默认权限，脚本的 +x 会丢。
  // body = { dir, src, path?, mode? }；src 是源**绝对路径**（文件或目录），path 缺省用 basename。
  if (p === '/api/copy-into' && req.method === 'POST') {
    const { repo } = vcsOf();
    const body = await readBody(req);
    const dir = String(body.dir ?? '');
    const src = String(body.src ?? '');
    const mode = String(body.mode ?? 'overwrite');
    const rel = String(body.path ?? '') || path.basename(src);

    if (!src || !path.isAbsolute(src) || !fs.existsSync(src)) {
      // 源路径无效或不存在
      sendJson(res, 400, { error: t('srv.srcInvalid') });
      return true;
    }
    const abs0 = targetOf(repo.root, dir, rel);
    if (!abs0) {
      sendJson(res, 403, { error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    // 防「复制到自己里面」：目标等于源、或源是目标的祖先，cp 会无限递归
    const realSrc = fs.realpathSync(src);
    const dst = path.resolve(abs0);
    if (dst === realSrc || dst.startsWith(realSrc + path.sep)) {
      // 源与目标位置冲突
      sendJson(res, 400, { error: t('srv.srcDstConflict') });
      return true;
    }

    let abs = abs0;
    if (fs.existsSync(abs)) {
      if (mode === 'skip') {
        // 已跳过（同名已存在）
        sendJson(res, 200, { ok: true, skipped: true, savedAs: rel, message: t('srv.copySkipped') });
        return true;
      }
      if (mode === 'rename') abs = uniquePath(abs);
      // overwrite：不在这里先删——复制完成后由 copyIntoAtomically 原子替换；
      // 复制中途失败时原文件/目录保持不变（旧实现先 rm 再 cp，失败即丢失）
    }
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      await copyIntoAtomically(src, abs);
    } catch (e) {
      // 复制失败: {msg}
      sendJson(res, 500, { ok: false, error: t('srv.copyFailed', { msg: (e as Error).message }) });
      return true;
    }
    // 同 /api/upload：落盘后状态集变了，30s 缓存不失效会让新文件显示成干净的 ✓（用户实报）
    invalidateStatusCache(repo.root);
    // 已复制
    sendJson(res, 200, { ok: true, savedAs: path.relative(repo.root, abs), message: t('srv.copied') });
    return true;
  }

  // ---------- 浏览器版拖入文件夹：导入为新 DIR 项目（~/svn-git-projects/<名>） ----------
  // 初始化：建导入目录（重名自动加 (2)…，不覆盖已有项目）
  if (p === '/api/folder-import/init' && req.method === 'POST') {
    const body = await readBody(req);
    const name = sanitizeFolderName(String(body.name ?? ''));
    if (!name) {
      sendJson(res, 400, { error: t('srv.folderImportBadName') });
      return true;
    }
    const root = projectsRoot();
    let finalName = name;
    let dir = path.join(root, finalName);
    try {
      fs.mkdirSync(root, { recursive: true });
      for (let i = 2; fs.existsSync(dir) && i < 1000; i++) {
        finalName = `${name} (${i})`;
        dir = path.join(root, finalName);
      }
      fs.mkdirSync(dir);
    } catch (e) {
      // 写入失败: {msg}
      sendJson(res, 500, { error: t('srv.writeFailed', { msg: (e as Error).message }) });
      return true;
    }
    sendJson(res, 200, { ok: true, dir, name: finalName });
    return true;
  }

  // 导入目录内写入一个文件（body = 原始字节，流式落盘）
  if (p === '/api/folder-import/file' && req.method === 'POST') {
    const root = path.resolve(projectsRoot());
    const dirRaw = url.searchParams.get('dir') ?? '';
    const rel = url.searchParams.get('path') ?? '';
    const dir = path.resolve(dirRaw);
    if (!dirRaw || !path.isAbsolute(dirRaw) || dir === root || !inRepoRoot(root, dir)) {
      req.resume();
      sendJson(res, 403, { error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
      req.resume();
      sendJson(res, 400, { error: t('srv.folderImportDirInvalid') });
      return true;
    }
    if (!rel || path.isAbsolute(rel)) {
      req.resume();
      sendJson(res, 403, { error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    const abs = path.resolve(dir, rel);
    if (abs === dir || !inRepoRoot(dir, abs)) {
      req.resume();
      sendJson(res, 403, { error: MSG_PATH_OUT_OF_BOUNDS() });
      return true;
    }
    try {
      await pipeToFile(req, abs);
    } catch (e) {
      // 写入失败: {msg}
      sendJson(res, 500, { ok: false, error: t('srv.writeFailed', { msg: (e as Error).message }) });
      return true;
    }
    sendJson(res, 200, { ok: true });
    return true;
  }

  return false;
}
