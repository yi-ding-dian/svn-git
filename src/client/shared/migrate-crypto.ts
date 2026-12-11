/** 迁移文件的口令加密/解密（Web Crypto）。
 *
 *  PBKDF2-SHA256（210k 次）派生 AES-256-GCM 密钥；文件里存 salt + iv + 密文（base64）。
 *  全部在前端完成：口令不出浏览器、服务端只见明文 payload（同机内存），文件可安全传网盘/U 盘。
 */
import {
  MIGRATE_FORMAT,
  MIGRATE_VERSION,
  type MigrateFile,
  type MigratePayload,
} from '../../shared/migrate.js';

const ITERATIONS = 210_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;

function toBase64(bytes: Uint8Array | ArrayBuffer): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const b of arr) s += String.fromCharCode(b);
  return btoa(s);
}

function fromBase64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(
  password: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** 把迁移数据用口令加密成可下载的文件对象 */
export async function encryptMigratePayload(
  payload: MigratePayload,
  password: string,
  appVersion?: string,
): Promise<MigrateFile> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const key = await deriveKey(password, salt, ITERATIONS);
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(payload)),
  );
  return {
    format: MIGRATE_FORMAT,
    version: MIGRATE_VERSION,
    createdAt: new Date().toISOString(),
    appVersion,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: ITERATIONS, salt: toBase64(salt) },
    cipher: { name: 'AES-GCM', iv: toBase64(iv) },
    data: toBase64(data),
  };
}

/** 解析并解密迁移文件。文件格式不对 / 口令错误 / 数据损坏都抛 Error（提示文案由调用方给）。 */
export async function decryptMigrateFile(fileText: string, password: string): Promise<MigratePayload> {
  let file: MigrateFile;
  try {
    file = JSON.parse(fileText) as MigrateFile;
  } catch {
    throw new Error('invalid-file');
  }
  if (!file || file.format !== MIGRATE_FORMAT || typeof file.version !== 'number') throw new Error('invalid-file');
  if (file.version > MIGRATE_VERSION) throw new Error('newer-version');
  if (!file.kdf?.salt || !file.cipher?.iv || !file.data) throw new Error('invalid-file');
  try {
    const salt = fromBase64(file.kdf.salt);
    const iv = fromBase64(file.cipher.iv);
    const key = await deriveKey(password, salt, file.kdf.iterations || ITERATIONS);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv },
      key,
      fromBase64(file.data),
    );
    return JSON.parse(new TextDecoder().decode(plain)) as MigratePayload;
  } catch {
    // GCM 认证失败 = 口令错误或文件被改过
    throw new Error('bad-password');
  }
}
