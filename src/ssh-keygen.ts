/** 生成 GitHub 用 SSH 密钥（ed25519）：保存到 ~/.config/svngit/ssh/id_ed25519。
 *
 *  调用系统 ssh-keygen（Windows 上 Git for Windows 自带 ssh-keygen.exe，可能在 usr\bin 不在 PATH）。
 *  不覆盖已有密钥；私钥内容不返回给前端（只返回公钥文本供复制）。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function sshKeyDir(): string {
  return path.join(os.homedir(), '.config', 'svngit', 'ssh');
}

export function defaultSshKeyPath(): string {
  return path.join(sshKeyDir(), 'id_ed25519');
}

/** 在 PATH 里找可执行文件（Windows 用 where） */
function whichInPath(name: string): string | null {
  try {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5_000,
    });
    const first = (r.stdout ?? '')
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean);
    if (r.status === 0 && first && fs.existsSync(first)) return first;
  } catch {
    /* 忽略 */
  }
  return null;
}

/** 找 ssh-keygen：PATH 优先；Windows 再找 Git for Windows 安装目录 */
export function findSshKeygen(): string | null {
  const inPath = whichInPath('ssh-keygen');
  if (inPath) return inPath;
  if (process.platform === 'win32') {
    for (const p of [
      'C:\\Program Files\\Git\\usr\\bin\\ssh-keygen.exe',
      'C:\\Program Files (x86)\\Git\\usr\\bin\\ssh-keygen.exe',
    ]) {
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

/** 找 ssh（测试连接用）：与 ssh-keygen 同目录优先，其次 PATH */
export function findSsh(): string | null {
  const keygen = findSshKeygen();
  if (keygen) {
    const sibling = path.join(path.dirname(keygen), process.platform === 'win32' ? 'ssh.exe' : 'ssh');
    if (fs.existsSync(sibling)) return sibling;
  }
  const inPath = whichInPath('ssh');
  if (inPath) return inPath;
  if (process.platform === 'win32') {
    for (const p of ['C:\\Windows\\System32\\OpenSSH\\ssh.exe']) {
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

export interface SshKeyGenResult {
  ok: boolean;
  keyPath?: string;
  /** 公钥文本（ssh-ed25519 AAAA... comment），供用户复制到 GitHub */
  publicKey?: string;
  /** regenerate 时旧密钥的备份路径（私钥；公钥为同名的 .pub），供界面提示/手动恢复 */
  backedUp?: string;
  code?: 'EXISTS' | 'NO_KEYGEN' | 'FAILED';
  error?: string;
}

/** 把已有密钥挪到带时间戳的备份名（私钥 + .pub）。用 rename：原子且保留权限。
 *  返回备份路径；挪不动返回 null——调用方据此**放弃覆盖**，绝不能出现
 *  「旧的挪走了、新的没生成」的状态。 */
function backupExistingKey(keyPath: string): string | null {
  // 本地时间（备份路径会显示在界面上，用 UTC 会和用户当前时间对不上）
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  let backup = `${keyPath}.bak-${stamp}`;
  // 同一秒内重复点「重新生成」：追加序号，不覆盖上一次备份
  for (let n = 2; fs.existsSync(backup) || fs.existsSync(`${backup}.pub`); n += 1) {
    backup = `${keyPath}.bak-${stamp}-${n}`;
  }
  try {
    fs.renameSync(keyPath, backup);
  } catch {
    return null;
  }
  try {
    if (fs.existsSync(`${keyPath}.pub`)) fs.renameSync(`${keyPath}.pub`, `${backup}.pub`);
  } catch {
    /* 公钥没备份成功不影响私钥：重新生成会写入新的 .pub */
  }
  return backup;
}

/** 生成失败时把备份挪回原位（先清掉可能残留的半成品） */
function restoreBackup(keyPath: string, backup: string): void {
  for (const ext of ['', '.pub']) {
    try {
      fs.rmSync(`${keyPath}${ext}`, { force: true });
    } catch {
      /* 忽略 */
    }
    try {
      if (fs.existsSync(`${backup}${ext}`)) fs.renameSync(`${backup}${ext}`, `${keyPath}${ext}`);
    } catch {
      /* 还原失败：备份仍在磁盘上，用户可手动恢复 */
    }
  }
}

/** 生成密钥。已存在时默认拒绝（EXISTS，保护正在使用的旧 key）；
 *  regenerate=true 才备份并替换——旧公钥在 GitHub 上会立即失效。 */
export function generateSshKey(opts: { path?: string; comment?: string; regenerate?: boolean } = {}): SshKeyGenResult {
  const keyPath = opts.path || defaultSshKeyPath();
  const exists = fs.existsSync(keyPath);
  if (exists && !opts.regenerate) return { ok: false, code: 'EXISTS', error: keyPath };
  const keygen = findSshKeygen();
  if (!keygen) return { ok: false, code: 'NO_KEYGEN' };
  try {
    fs.mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(path.dirname(keyPath), 0o700);
    } catch {
      /* Windows 无 POSIX 权限：忽略 */
    }
  } catch (e) {
    return { ok: false, code: 'FAILED', error: (e as Error).message };
  }
  // regenerate：先备份旧密钥；备份失败就放弃，不动旧 key
  const backedUp = exists ? (backupExistingKey(keyPath) ?? undefined) : undefined;
  if (exists && !backedUp) {
    return { ok: false, code: 'FAILED', error: `backup failed: ${keyPath}` };
  }
  const r = spawnSync(keygen, ['-t', 'ed25519', '-f', keyPath, '-N', '', '-C', opts.comment || 'svngit'], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  });
  if (r.status !== 0) {
    if (backedUp) restoreBackup(keyPath, backedUp);
    if (r.error) return { ok: false, code: 'FAILED', error: r.error.message };
    return { ok: false, code: 'FAILED', error: (r.stderr || r.stdout || `exit ${r.status}`).trim() };
  }
  try {
    fs.chmodSync(keyPath, 0o600);
  } catch {
    /* 同目录权限说明 */
  }
  let publicKey = '';
  try {
    publicKey = fs.readFileSync(`${keyPath}.pub`, 'utf8').trim();
  } catch {
    if (backedUp) restoreBackup(keyPath, backedUp);
    return { ok: false, code: 'FAILED', error: 'public key not found' };
  }
  return { ok: true, keyPath, publicKey, backedUp };
}

/** 测试 GitHub SSH 认证：ssh -T git@github.com（成功时 GitHub 返回退出码 1 + "Hi xxx!"） */
export function testGithubSsh(keyPath: string): { ok: boolean; message: string } {
  const ssh = findSsh();
  if (!ssh) return { ok: false, message: 'ssh not found' };
  const args = [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ConnectTimeout=10',
    // 只验证 -i 指定的这把 key：否则 ssh-agent 里的其他 key 会让「新 key 还没加到 GitHub」也显示成功
    '-o',
    'IdentitiesOnly=yes',
  ];
  if (keyPath) args.push('-i', keyPath.replace(/\\/g, '/'));
  args.push('git@github.com');
  const r = spawnSync(ssh, args, { encoding: 'utf8', windowsHide: true, timeout: 20_000 });
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`.trim();
  // GitHub 认证成功会返回退出码 1（不提供 shell），但要认输出里的 Hi <user>
  if (/Hi .+! You've successfully authenticated/i.test(out)) {
    return { ok: true, message: out.split(/\r?\n/).find((l) => /Hi /i.test(l))?.trim() ?? 'ok' };
  }
  return { ok: false, message: out.split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? `exit ${r.status}` };
}

/** 本机是否有可用的 SSH 密钥：应用配置了私钥路径之外，系统默认 ~/.ssh 下的 id_* 或 ssh-agent 里的 key 也算。
 *  用于迁移导入页「SSH 地址但没配私钥」的提示——只查应用配置会误报（系统默认 key 本来就能用）。 */
export function hasSystemSshKey(): boolean {
  try {
    const dir = path.join(os.homedir(), '.ssh');
    const names = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    if (names.some((n) => /^id_(ed25519|rsa|ecdsa|dsa)$/.test(n))) return true;
  } catch {
    /* 读不到目录：继续看 agent */
  }
  try {
    const ssh = findSsh();
    const add = ssh
      ? path.join(path.dirname(ssh), process.platform === 'win32' ? 'ssh-add.exe' : 'ssh-add')
      : 'ssh-add';
    const r = spawnSync(add, ['-l'], { encoding: 'utf8', windowsHide: true, timeout: 5_000 });
    if (r.status === 0 && (r.stdout ?? '').trim()) return true;
  } catch {
    /* 无 agent：视为没有 */
  }
  return false;
}

/** 当前配置私钥（或缺省时系统默认）在 GitHub 上对应的账号：ssh -T 输出 Hi <user>! */
export function githubSshIdentity(keyPath?: string): { ok: boolean; user: string; message: string } {
  const r = testGithubSsh(keyPath ?? '');
  const m = /Hi ([\w-]+)!/i.exec(r.message);
  return { ok: r.ok && Boolean(m), user: m ? m[1]! : '', message: r.message };
}
