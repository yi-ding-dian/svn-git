/** 修改文件/目录权限（chmod）端点：POST /api/chmod。
 *
 *  权限规则（Linux/WSL）：
 *   - 当前运行用户就是文件所有者（或进程本身是 root）→ 直接 chmod，无需密码；
 *   - 文件属于其他用户（如 root）→ 先试 `sudo -n`（免密配置）；仍不行则要求前端提供
 *     当前系统用户的 sudo 密码（Ubuntu/WSL 默认是登录用户自己的密码，不是 root 密码）；
 *   - 密码只经 stdin 传给 `sudo -S`（不进命令行参数、不落日志），成功后 `sudo -K` 清时间戳缓存。
 *  路径限制在仓库根内且拒绝符号链接；共享访问沿用统一门禁（只读 403，可写允许）。 */
import fs from 'node:fs';
import path from 'node:path';
import { sendJson, readBody, type Ctx } from '../http/response.js';
import { vcsOf } from '../repo-context.js';
import { inRepoRoot } from '../path-safety.js';
import { MSG_PATH_OUT_OF_BOUNDS } from '../errors.js';
import { accessFlags, modeOctal, ownerText, permText } from '../file-metadata.js';
import { run } from '../../vcs/exec.js';
import { t } from '../../shared/i18n/index.js';

const SUDO_TIMEOUT_MS = 15_000;

function statFlags(abs: string) {
  const st = fs.statSync(abs);
  const canX = (): boolean => {
    try {
      fs.accessSync(abs, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  return {
    perm: permText(st) || undefined,
    owner: ownerText(st) || undefined,
    mode: modeOctal(st),
    ...accessFlags(abs),
    executable: canX(),
  };
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, url } = ctx;
  if (url.pathname !== '/api/chmod' || req.method !== 'POST') return false;

  if (process.platform === 'win32' || typeof process.geteuid !== 'function') {
    sendJson(res, 400, { ok: false, error: t('srv.chmodUnsupported') });
    return true;
  }

  const body = await readBody(req);
  const rel = String(body.path ?? '');
  const mode = Number(body.mode);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!rel) {
    sendJson(res, 400, { ok: false, error: t('srv.missingPath') });
    return true;
  }
  if (!Number.isInteger(mode) || mode < 0 || mode > 0o777) {
    sendJson(res, 400, { ok: false, error: t('srv.chmodBadMode') });
    return true;
  }
  const { repo } = vcsOf();
  const abs = path.resolve(repo.root, rel);
  if (!inRepoRoot(repo.root, abs)) {
    sendJson(res, 400, { ok: false, error: MSG_PATH_OUT_OF_BOUNDS() });
    return true;
  }
  let st: fs.Stats;
  try {
    st = fs.lstatSync(abs);
  } catch {
    sendJson(res, 404, { ok: false, error: t('srv.fileNotFound') });
    return true;
  }
  if (st.isSymbolicLink()) {
    sendJson(res, 400, { ok: false, error: t('srv.chmodSymlink') });
    return true;
  }

  const euid = process.geteuid();
  const octal = mode.toString(8).padStart(3, '0');
  let ok = false;
  let errMsg = '';
  let needPassword = false;

  const runSudo = (args: string[], stdinData?: string) =>
    run('sudo', args, { ...(stdinData !== undefined ? { stdinData } : null), timeoutMs: SUDO_TIMEOUT_MS });

  try {
    if (euid === 0 || st.uid === euid) {
      // 自己拥有的文件（或进程本身是 root）：直接改，不涉及密码
      await fs.promises.chmod(abs, mode);
      ok = true;
    } else if (password) {
      const r = await runSudo(['-S', '-p', '', '--', 'chmod', octal, abs], `${password}\n`);
      if (r.code === 0) {
        ok = true;
        // 清掉 sudo 时间戳缓存（尽力而为，不让后续命令免密复用）
        void run('sudo', ['-K'], { timeoutMs: 3000 }).catch(() => {});
      } else if (r.timedOut) {
        errMsg = t('srv.chmodTimeout');
      } else {
        const err = (r.stderr || '').replace(/[\r\n]+/g, ' ').trim();
        if (/sorry|incorrect|try again|密码|抱歉/i.test(err)) errMsg = t('srv.chmodWrongPassword');
        else if (/not in the sudoers|not allowed|may not run sudo|未经允许/i.test(err)) errMsg = t('srv.chmodNoSudo');
        else errMsg = t('srv.chmodFailed', { msg: err.slice(0, 200) || t('srv.chmodFailedNoMsg') });
      }
    } else {
      // 未提供密码：先试免密 sudo；不行则告诉前端需要输入密码
      const r = await runSudo(['-n', '-p', '', '--', 'chmod', octal, abs]);
      if (r.code === 0) {
        ok = true;
      } else {
        needPassword = true;
        errMsg = t('srv.chmodNeedPassword');
      }
    }
  } catch (e) {
    errMsg = t('srv.chmodFailed', { msg: (e as Error).message });
  }

  if (!ok) {
    sendJson(res, 200, { ok: false, error: errMsg, ...(needPassword ? { needPassword: true } : {}) });
    return true;
  }
  try {
    sendJson(res, 200, { ok: true, ...statFlags(abs), needSudo: st.uid !== euid });
  } catch (e) {
    sendJson(res, 200, { ok: false, error: t('srv.chmodFailed', { msg: (e as Error).message }) });
  }
  return true;
}
