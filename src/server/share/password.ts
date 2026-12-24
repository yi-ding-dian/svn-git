/** 共享访问密码：scrypt 加盐哈希 + 按 IP 失败限速。
 *
 *  - 密码只在服务端配置里存 `scrypt$<salt hex>$<hash hex>`，不存明文、不下发前端；
 *  - 同 IP 连续失败 3 次锁 1 分钟，解锁后再失败 3 次锁定时长翻倍（2/4/8…分钟，上限 30 分钟）；
 *    成功验证后清空该 IP 的失败记录；
 *  - 纯内存状态（服务重启即清空）；只用于远程加入时的密码校验，本机访问永远免密。
 */
import crypto from 'node:crypto';

const SCRYPT_KEYLEN = 32;
const SCRYPT_OPTS: crypto.ScryptOptions = { N: 16384, r: 8, p: 1 };

/** 生成密码哈希（存 config.share.passwordHash） */
export function hashSharePassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTS);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/** 常量时间校验密码与已存哈希 */
export function verifySharePassword(password: string, stored: string | undefined): boolean {
  if (!stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  try {
    const salt = Buffer.from(parts[1]!, 'hex');
    const expected = Buffer.from(parts[2]!, 'hex');
    if (!salt.length || !expected.length) return false;
    const got = crypto.scryptSync(password, salt, expected.length, SCRYPT_OPTS);
    return got.length === expected.length && crypto.timingSafeEqual(got, expected);
  } catch {
    return false;
  }
}

/** 每个 IP 的连续失败记录 */
interface PwdFailRecord {
  /** 当前这一轮已连续失败次数（到阈值触发锁定后归零重新计数） */
  fails: number;
  /** 锁定的截止时间（毫秒时间戳；0 = 未锁） */
  lockUntil: number;
  /** 已触发锁定的次数（决定下一次锁定时长：1min * 2^level，上限 30min） */
  level: number;
}

const FAIL_THRESHOLD = 3;
const BASE_LOCK_MS = 60_000;
const MAX_LOCK_MS = 30 * 60_000;
const FAIL_RECORD_TTL_MS = 24 * 60 * 60_000;
const pwdFails = new Map<string, PwdFailRecord & { at: number }>();

/** 清理长时间无活动的失败记录（防 Map 无限增长） */
function pruneFailRecords(now: number): void {
  for (const [ip, rec] of pwdFails) {
    if (now - rec.at > FAIL_RECORD_TTL_MS && now >= rec.lockUntil) pwdFails.delete(ip);
  }
}

/** 当前 IP 是否处于锁定状态；锁定中返回剩余秒数 */
export function checkPasswordLock(ip: string): { locked: boolean; seconds: number } {
  const now = Date.now();
  pruneFailRecords(now);
  const rec = pwdFails.get(ip);
  if (rec && rec.lockUntil > now) {
    return { locked: true, seconds: Math.ceil((rec.lockUntil - now) / 1000) };
  }
  // 锁定时间已过：记录保留（level 用于下次递增），但当前已解锁
  if (rec && rec.lockUntil !== 0 && rec.lockUntil <= now) rec.lockUntil = 0;
  return { locked: false, seconds: 0 };
}

/** 记录一次密码错误：返回是否因此触发锁定、剩余秒数或剩余尝试次数 */
export function recordPasswordFail(ip: string): { locked: boolean; seconds: number; attemptsLeft: number } {
  const now = Date.now();
  const rec = pwdFails.get(ip) ?? { fails: 0, lockUntil: 0, level: 0, at: now };
  rec.at = now;
  rec.fails += 1;
  if (rec.fails >= FAIL_THRESHOLD) {
    const dur = Math.min(MAX_LOCK_MS, BASE_LOCK_MS * 2 ** rec.level);
    rec.lockUntil = now + dur;
    rec.level += 1;
    rec.fails = 0;
    pwdFails.set(ip, rec);
    return { locked: true, seconds: Math.ceil(dur / 1000), attemptsLeft: 0 };
  }
  pwdFails.set(ip, rec);
  return { locked: false, seconds: 0, attemptsLeft: FAIL_THRESHOLD - rec.fails };
}

/** 密码验证成功：清空该 IP 的失败记录（解除锁定/计时） */
export function clearPasswordFails(ip: string): void {
  pwdFails.delete(ip);
}

/** 「记住当前浏览器」凭据：HMAC(密码哈希, viewerId)。
 *  用于刷新页面/关闭后重开免重复输密码；密码修改/清除后哈希变化，旧凭据自动失效 */
export function makePasswordCookie(passwordHash: string, viewerId: string): string {
  const mac = crypto.createHmac('sha256', passwordHash).update(`share-pwd:${viewerId}`).digest('hex');
  return `${viewerId}:${mac}`;
}

export function verifyPasswordCookie(
  raw: string | undefined,
  passwordHash: string | undefined,
  viewerId: string | undefined,
): boolean {
  if (!raw || !passwordHash || !viewerId) return false;
  const idx = raw.indexOf(':');
  if (idx < 0) return false;
  if (raw.slice(0, idx) !== viewerId) return false;
  const expected = crypto.createHmac('sha256', passwordHash).update(`share-pwd:${viewerId}`).digest('hex');
  try {
    const got = Buffer.from(raw.slice(idx + 1), 'hex');
    const want = Buffer.from(expected, 'hex');
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  } catch {
    return false;
  }
}
