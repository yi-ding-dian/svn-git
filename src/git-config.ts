/** 全局 git 配置：让所有 GitHub 的 https 地址自动走 SSH。
 *
 *  写入：url.git@github.com:.insteadOf = https://github.com/
 *  效果：remote 里写 https://github.com/... 也会被 git 替换成 git@github.com:...，
 *  新克隆/新添加的 GitHub 项目不用逐个改 remote 就走 SSH。
 *
 *  只增删这一条规则，用户自己的其他 url.*.insteadOf 原样保留；
 *  开关状态直接读 git 配置（不另存到 config.json，避免两处不一致）。 */
import { execFileSync } from 'node:child_process';

const KEY = 'url.git@github.com:.insteadOf';
const VALUE = 'https://github.com/';

/** 执行 git config --global，捕获退出码与输出（失败不抛） */
function gitGlobal(args: string[]): { code: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('git', ['config', '--global', ...args], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    });
    return { code: 0, stdout, stderr: '' };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { code: e.status ?? 1, stdout: String(e.stdout ?? ''), stderr: String(e.stderr ?? '') };
  }
}

/** 当前是否已启用（git 全局配置里是否有这条规则） */
export function getGithubInsteadOf(): boolean {
  const r = gitGlobal(['--get-all', KEY]);
  if (r.code !== 0) return false;
  return r.stdout
    .split('\n')
    .map((s) => s.trim())
    .includes(VALUE);
}

/** 开启/关闭：只增删 `https://github.com/` 这一条，保留用户同名的其他值 */
export function setGithubInsteadOf(enabled: boolean): { ok: boolean; error?: string } {
  const current = getGithubInsteadOf();
  if (enabled === current) return { ok: true };
  if (enabled) {
    const r = gitGlobal(['--add', KEY, VALUE]);
    return r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() };
  }
  // --unset 带 value-regex：只删我们这一条；没有匹配时退出码非 0，也视为已关闭。
  // 值里的 `.` 按字面量转义，避免误删形似的其他规则。
  const r = gitGlobal(['--unset', KEY, VALUE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')]);
  if (r.code === 0) return { ok: true };
  return getGithubInsteadOf() ? { ok: false, error: r.stderr.trim() } : { ok: true };
}

/** 被 insteadOf 改写到的 SSH 目标（见 sshRewriteOf） */
export interface SshRewrite {
  /** git 的 insteadOf 前缀值（如 https://github.com/） */
  insteadOf: string;
  /** 被替换成的 SSH 基址（如 git@github.com:） */
  base: string;
}

/** 判断某个远程地址是否会被全局 insteadOf 改写成 SSH。
 *  用于「配置了 HTTPS 令牌但全局开了自动走 SSH」这种冲突的提示：
 *  此时 git 实际走 SSH，令牌根本用不上，报错却是 Repository not found，很难排查。
 *  规则与 git 一致：前缀匹配，多个命中取最长；只认「https/http → ssh」方向的改写。 */
export function sshRewriteOf(url: string): SshRewrite | null {
  const u = url.trim();
  if (!/^https?:\/\//i.test(u)) return null;
  const r = gitGlobal(['--get-regexp', '^url\\..*\\.insteadof$']);
  if (r.code !== 0) return null;
  let best: { value: string; base: string } | null = null;
  for (const line of r.stdout.split('\n')) {
    const m = /^url\.(.+)\.insteadof\s+(.+)$/i.exec(line.trim());
    if (!m) continue;
    const base = m[1]!.trim();
    const value = m[2]!.trim();
    if (!/^https?:\/\//i.test(value)) continue; // 只关心把 https 改走的规则
    if (!/^(git@|ssh:\/\/)/i.test(base)) continue; // 目标必须是 SSH
    if (u.startsWith(value) && (!best || value.length > best.value.length)) {
      best = { value, base };
    }
  }
  return best ? { insteadOf: best.value, base: best.base } : null;
}
