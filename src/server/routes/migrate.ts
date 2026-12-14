/** 工作台迁移：导出（凭据 + 用户勾选的 git 项目）与导入。
 *
 *  只承担「读写本机状态」：口令加密/解密在前端 Web Crypto 完成（口令不经过服务端），
 *  本端点返回/接收的是明文 payload。导出会回传 token，**必须本地访问**——
 *  已在 access-control 的 LOCAL_ONLY_PATHS 里登记，远程共享一律 403。
 *  只迁移 git 项目（导入后靠 GitHub 克隆恢复；svn / 文件夹项目不在本功能范围）。
 */
import { sendJson, readBody, type Ctx } from '../http/response.js';
import fs from 'node:fs';
import path from 'node:path';
import { run } from '../../vcs/exec.js';
import { loadConfig, saveConfig } from '../../config.js';
import { loadHistory, importHistory, type HistoryItem } from '../recent/history-store.js';
import { clearGithubIdentityCache } from '../github/cache.js';
import { t, setLang, isLang } from '../../shared/i18n/index.js';
import type { MigrateCredentials, MigrateProject } from '../../shared/migrate.js';

/** 读项目仓库的 origin（写进迁移文件，供新电脑逐项克隆）。
 *  失败返回 undefined，不阻塞导出；先确认目录里有 .git，避免在普通目录里让 git 向上找到别的仓库。 */
async function originOf(dir: string): Promise<string | undefined> {
  try {
    if (!fs.existsSync(path.join(dir, '.git'))) return undefined;
    const r = await run('git', ['-C', dir, 'config', '--get', 'remote.origin.url']);
    const url = r.code === 0 ? r.stdout.trim() : '';
    return url || undefined;
  } catch {
    return undefined;
  }
}

/** 只保留可迁移的配置字段：git 凭据（明文）+ 语言 + 下载加速。
 *  SSH 私钥路径、共享监听配置等本机相关信息不迁移。 */
function exportCredentials(): MigrateCredentials {
  const cfg = loadConfig();
  const out: MigrateCredentials = {};
  if (cfg.git?.username && cfg.git?.password) {
    out.git = { username: cfg.git.username, password: cfg.git.password };
  }
  out.lang = cfg.lang;
  out.update = {
    githubDownloadProxy: cfg.update?.githubDownloadProxy,
    githubDownloadProxyUrl: cfg.update?.githubDownloadProxyUrl ?? '',
  };
  return out;
}

/** 导入的项目条目清洗：只认 git、路径非空、lastOpened 是数字 */
function cleanProjects(raw: unknown): MigrateProject[] {
  if (!Array.isArray(raw)) return [];
  const out: MigrateProject[] = [];
  for (const item of raw) {
    const p = item as Partial<MigrateProject> | null;
    if (!p || typeof p.path !== 'string' || !p.path || p.type !== 'git') continue;
    out.push({
      path: p.path,
      type: 'git',
      scope: typeof p.scope === 'string' && p.scope ? p.scope : undefined,
      fav: p.fav === true,
      remark: typeof p.remark === 'string' && p.remark ? p.remark : undefined,
      lastOpened: typeof p.lastOpened === 'number' && Number.isFinite(p.lastOpened) ? p.lastOpened : Date.now(),
      url: typeof p.url === 'string' && p.url.trim() ? p.url.trim() : undefined,
    });
  }
  return out;
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, url } = ctx;
  const p = url.pathname;

  if (p === '/api/migrate-export' && req.method === 'POST') {
    const body = await readBody(req);
    const paths = Array.isArray(body.paths) ? body.paths.filter((x): x is string => typeof x === 'string') : [];
    const wanted = new Set(paths);
    // 前端提交的是用户在弹窗里勾选的项目；服务端只按清单过滤真实存在的历史记录，不信任其他字段
    const items = loadHistory().filter((h) => h.type === 'git' && wanted.has(h.path));
    const projects: MigrateProject[] = await Promise.all(
      items.map(async (h) => ({
        path: h.path,
        type: 'git' as const,
        scope: h.scope,
        fav: h.fav,
        remark: h.remark,
        lastOpened: h.lastOpened,
        url: await originOf(h.path),
      })),
    );
    sendJson(res, 200, { ok: true, credentials: exportCredentials(), projects });
    return true;
  }

  if (p === '/api/migrate-import' && req.method === 'POST') {
    const body = await readBody(req);
    const cred = (body.credentials ?? {}) as MigrateCredentials;
    const cfg = loadConfig();
    let credentialsImported = false;
    let credentialsKept = false;
    if (
      cred.git &&
      typeof cred.git.username === 'string' &&
      typeof cred.git.password === 'string' &&
      cred.git.username &&
      cred.git.password
    ) {
      // **不覆盖本机已有的全局凭据**（用户定稿）：本机配过就继续用本机的，
      // 导入的项目也走本机凭据；只有本机没配（用户名/令牌缺一）时才拿文件里的补上。
      const hasGlobal = Boolean(cfg.git?.username && cfg.git?.password);
      if (hasGlobal) {
        credentialsKept = true;
      } else {
        // 只换账号密码：本机的 SSH 私钥路径、终端使用开关等保留
        cfg.git = {
          ...cfg.git,
          username: cred.git.username,
          password: cred.git.password,
          sshKeyPath: cfg.git?.sshKeyPath ?? '',
        };
        credentialsImported = true;
      }
    }
    if (cred.update && typeof cred.update === 'object') {
      cfg.update = {
        githubDownloadProxy:
          cred.update.githubDownloadProxy === undefined
            ? (cfg.update?.githubDownloadProxy ?? true)
            : Boolean(cred.update.githubDownloadProxy),
        githubDownloadProxyUrl:
          typeof cred.update.githubDownloadProxyUrl === 'string'
            ? cred.update.githubDownloadProxyUrl
            : (cfg.update?.githubDownloadProxyUrl ?? ''),
      };
    }
    if (typeof cred.lang === 'string' && isLang(cred.lang)) {
      cfg.lang = cred.lang;
      setLang(cred.lang);
    }
    saveConfig(cfg);
    // 凭据变了：顶栏 GitHub 身份缓存作废，否则可能拿旧身份顶 30 分钟
    if (credentialsImported) clearGithubIdentityCache();

    const projects = cleanProjects(body.projects);
    const projectsImported = importHistory(projects as HistoryItem[]);
    // 本机还不存在的项目：导入不自动克隆，前端列出并带上 origin 地址，让用户逐项克隆
    const missing = projects.filter((p) => !fs.existsSync(p.path)).map((p) => ({ path: p.path, url: p.url }));
    sendJson(res, 200, {
      ok: true,
      credentialsImported,
      credentialsKept,
      projectsImported,
      missing,
      // 导入完成提示（服务端统一文案出口，前端直接展示）
      message: t('srv.migrateImported', { n: projectsImported }),
    });
    return true;
  }

  return false;
}
