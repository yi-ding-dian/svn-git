/** SSH 密钥生成与连接测试（配置域扩展）：生成 ed25519（只落盘，不改应用配置），
 *  测试连接成功后才由前端调用 /api/git-ssh-key 设为应用私钥。
 *  也可把公钥一键添加到 GitHub 账号（POST /user/keys，用已配置的全局 Token，无需额外登录）。
 *  仅本机可用（access-control LOCAL_ONLY_PATHS）。 */
import fs from 'node:fs';
import { sendJson, readBody, type Ctx } from '../http/response.js';
import { loadConfig } from '../../config.js';
import { generateSshKey, defaultSshKeyPath, testGithubSsh, githubSshIdentity } from '../../ssh-keygen.js';
import { addSshKeyToGitHub } from '../github/keys.js';
import { FETCH_TIMEOUT_MS } from '../github/client.js';
import { t } from '../../shared/i18n/index.js';

/** 已存在的密钥：返回公钥文本（供「已存在 → 测试连接 → 设为应用私钥」流程使用） */
function existingPublicKey(keyPath: string): string | null {
  try {
    return fs.readFileSync(`${keyPath}.pub`, 'utf8').trim();
  } catch {
    return null;
  }
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, url } = ctx;
  const p = url.pathname;

  if (p === '/api/ssh-key-generate' && req.method === 'POST') {
    // **不直接修改应用配置**：只生成密钥文件并返回公钥；前端测试连接成功后再存为应用私钥，
    // 避免新 key 还没加到 GitHub 就把原本能用的旧私钥覆盖掉。
    // regenerate=true（用户二次确认过的「重新生成」）：服务端先备份旧密钥再替换，失败自动还原。
    const body = await readBody(req);
    const r = generateSshKey({ regenerate: body.regenerate === true });
    if (!r.ok) {
      if (r.code === 'EXISTS') {
        const keyPath = r.error ?? defaultSshKeyPath();
        const pub = existingPublicKey(keyPath);
        if (pub) {
          sendJson(res, 200, { ok: true, existing: true, keyPath, publicKey: pub });
          return true;
        }
        // 密钥文件已存在：{path}（重新生成请先删除它）
        sendJson(res, 400, { ok: false, error: t('srv.sshKeyExists', { path: keyPath }) });
      } else if (r.code === 'NO_KEYGEN') {
        // 未找到 ssh-keygen（请先安装 Git for Windows 或 openssh-client）
        sendJson(res, 400, { ok: false, error: t('srv.sshKeyNoKeygen') });
      } else {
        // 生成 SSH 密钥失败：{msg}
        sendJson(res, 400, { ok: false, error: t('srv.sshKeyGenFailed', { msg: r.error ?? '' }) });
      }
      return true;
    }
    sendJson(res, 200, { ok: true, keyPath: r.keyPath, publicKey: r.publicKey, backedUp: r.backedUp });
    return true;
  }

  if (p === '/api/github-ssh-key-add' && req.method === 'POST') {
    // 把公钥添加到 GitHub 账号（POST /user/keys，用已配置的全局 Token）；仅本机（access-control）
    const body = await readBody(req);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    const onClose = () => ctl.abort();
    res.on('close', onClose);
    try {
      const r = await addSshKeyToGitHub({
        publicKey: String(body.publicKey ?? ''),
        title: typeof body.title === 'string' ? body.title : '',
        signal: ctl.signal,
      });
      if (!res.destroyed && !res.writableEnded) sendJson(res, r.status, r.body);
    } finally {
      clearTimeout(timer);
      res.off('close', onClose);
    }
    return true;
  }

  if (p === '/api/ssh-test' && req.method === 'POST') {
    // keyPath 可选：测试指定私钥（刚生成、尚未保存为应用私钥）；缺省测当前配置的私钥
    const body = await readBody(req);
    const requested = String(body.keyPath ?? '').trim();
    const keyPath = requested && fs.existsSync(requested) ? requested : (loadConfig().git?.sshKeyPath ?? '');
    const r = testGithubSsh(keyPath);
    sendJson(res, 200, { ok: r.ok, message: r.message });
    return true;
  }

  if (p === '/api/ssh-identity' && req.method === 'GET') {
    // 当前配置私钥在 GitHub 上对应的账号（账户配置里显示，避免身份与仓库 owner 不一致时不明所以）
    const cfg = loadConfig();
    sendJson(res, 200, githubSshIdentity(cfg.git?.sshKeyPath ?? ''));
    return true;
  }

  return false;
}
