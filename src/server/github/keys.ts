/** 把 SSH 公钥添加到 GitHub 账号（POST /api/github-ssh-key-add，仅本机）：
 *  用应用里已配置的全局 GitHub Token 调 GitHub 官方接口 POST /user/keys——**不需要额外登录**。
 *  权限要求：classic Token 需要 write:public_key（或 admin:public_key）；fine-grained Token
 *  需要 Git SSH keys = write。没权限时返回 PERMISSION，前端提示手动复制公钥添加。 */
import os from 'node:os';
import { loadConfig } from '../../config.js';
import { t } from '../../shared/i18n/index.js';
import { githubFetchRaw, type ServiceResult } from './client.js';

export interface GithubSshKeyAddResult {
  ok: boolean;
  /** 公钥已在账号上（GitHub 422 "key is already in use"）：目标已达成，不算失败 */
  alreadyExists?: boolean;
  /** 实际写入的标题（GitHub 设置页里辨认用） */
  title?: string;
  /** 失败分类：NO_AUTH=没配 Token / BAD_TOKEN=Token 无效 / PERMISSION=缺权限 / FAILED=其他 */
  code?: 'NO_AUTH' | 'BAD_TOKEN' | 'PERMISSION' | 'FAILED';
  message?: string;
}

/** 校验公钥基本格式（算法名 + base64 主体）；不合规的交给 GitHub 也只会 422 */
const PUBLIC_KEY_RE = /^(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+\S+/;

export async function addSshKeyToGitHub(ctx: {
  publicKey: string;
  title?: string;
  signal: AbortSignal;
}): Promise<ServiceResult<GithubSshKeyAddResult>> {
  const key = ctx.publicKey.trim();
  if (!PUBLIC_KEY_RE.test(key)) {
    return { status: 200, body: { ok: false, code: 'FAILED', message: t('srv.githubSshKeyInvalid') } };
  }
  const token = loadConfig().git?.password ?? '';
  if (!token) {
    return { status: 200, body: { ok: false, code: 'NO_AUTH', message: t('srv.githubSshKeyNoAuth') } };
  }
  // 标题默认带主机名：GitHub 设置里能认出是哪台机器上的工具添加的
  const title = ctx.title?.trim() || `svngit (${os.hostname()})`;
  const res = await githubFetchRaw('/user/keys', {
    signal: ctx.signal,
    token,
    method: 'POST',
    body: JSON.stringify({ title, key }),
    contentType: 'application/json',
  });
  if (res.ok) {
    return { status: 200, body: { ok: true, title } };
  }
  let detail = '';
  try {
    const j = (await res.json()) as Record<string, unknown>;
    detail = String(j.message ?? '');
    const errors = Array.isArray(j.errors) ? (j.errors as Record<string, unknown>[]) : [];
    const errMsg = errors.map((e) => String(e.message ?? '')).join(' ');
    if (res.status === 422 && /already in use|already exists/i.test(`${detail} ${errMsg}`)) {
      return { status: 200, body: { ok: true, alreadyExists: true, title } };
    }
    if (!detail && errMsg) detail = errMsg;
  } catch {
    /* 非 JSON 响应体：走兜底文案 */
  }
  if (res.status === 401) {
    return { status: 200, body: { ok: false, code: 'BAD_TOKEN', message: t('srv.githubSshKeyBadToken') } };
  }
  if (res.status === 403 || res.status === 404) {
    return { status: 200, body: { ok: false, code: 'PERMISSION', message: t('srv.githubSshKeyNoPerm') } };
  }
  return {
    status: 200,
    body: {
      ok: false,
      code: 'FAILED',
      message: t('srv.githubSshKeyFailed', { msg: detail || `HTTP ${res.status}` }),
    },
  };
}
