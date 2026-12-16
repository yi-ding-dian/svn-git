/** ZIP 读写（无第三方依赖）。
 *
 *  写：deflate 压缩 + data descriptor（边读边写、不算两遍）；目录不写空条目，解压端按路径建目录。
 *  读：解析中央目录拿条目表，再按 local header 定位数据；支持 STORE(0)/DEFLATE(8)，
 *  拒绝加密与 Zip64（提示用系统工具）。
 *  文件名编码：UTF-8 标志位优先；旧包的 GBK 名字用 TextDecoder('gbk') 兜底。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  aborted,
  insideRoot,
  safeArcName,
  writeChunk,
  type ArcEntry,
} from './common.js';

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;
const SIG_DESC = 0x08074b50;
/** bit3 = data descriptor；bit11 = 文件名 UTF-8 */
const FLAGS = 0x0808;

// ---------------- CRC32 ----------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer, prev = 0): number {
  let c = ~prev >>> 0;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ (buf[i] ?? 0)) & 0xff]! ^ (c >>> 8);
  }
  return ~c >>> 0;
}

function dosDateTime(d: Date): { time: number; date: number } {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function localHeader(name: Buffer, time: number, date: number): Buffer {
  const b = Buffer.alloc(30);
  b.writeUInt32LE(SIG_LOCAL, 0);
  b.writeUInt16LE(20, 4); // version needed
  b.writeUInt16LE(FLAGS, 6);
  b.writeUInt16LE(8, 8); // deflate
  b.writeUInt16LE(time, 10);
  b.writeUInt16LE(date, 12);
  b.writeUInt32LE(0, 14); // crc（data descriptor 里写真实值）
  b.writeUInt32LE(0, 18);
  b.writeUInt32LE(0, 22);
  b.writeUInt16LE(name.length, 26);
  b.writeUInt16LE(0, 28);
  return Buffer.concat([b, name]);
}

function dataDescriptor(crc: number, csize: number, usize: number): Buffer {
  const b = Buffer.alloc(16);
  b.writeUInt32LE(SIG_DESC, 0);
  b.writeUInt32LE(crc >>> 0, 4);
  b.writeUInt32LE(csize >>> 0, 8);
  b.writeUInt32LE(usize >>> 0, 12);
  return b;
}

function centralHeader(
  name: Buffer,
  crc: number,
  csize: number,
  usize: number,
  localOffset: number,
  time: number,
  date: number,
): Buffer {
  const b = Buffer.alloc(46);
  b.writeUInt32LE(SIG_CENTRAL, 0);
  b.writeUInt16LE(0x0314, 4); // made by: unix, 2.0
  b.writeUInt16LE(20, 6);
  b.writeUInt16LE(FLAGS, 8);
  b.writeUInt16LE(8, 10);
  b.writeUInt16LE(time, 12);
  b.writeUInt16LE(date, 14);
  b.writeUInt32LE(crc >>> 0, 16);
  b.writeUInt32LE(csize >>> 0, 20);
  b.writeUInt32LE(usize >>> 0, 24);
  b.writeUInt16LE(name.length, 28);
  b.writeUInt16LE(0, 30); // extra
  b.writeUInt16LE(0, 32); // comment
  b.writeUInt16LE(0, 34); // disk
  b.writeUInt16LE(0, 36); // internal
  b.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attrs: 普通文件 0644（>>> 0 防负数）
  b.writeUInt32LE(localOffset, 42);
  return Buffer.concat([b, name]);
}

function eocd(count: number, cdSize: number, cdOffset: number): Buffer {
  const b = Buffer.alloc(22);
  b.writeUInt32LE(SIG_EOCD, 0);
  b.writeUInt16LE(0, 4);
  b.writeUInt16LE(0, 6);
  b.writeUInt16LE(count, 8);
  b.writeUInt16LE(count, 10);
  b.writeUInt32LE(cdSize, 12);
  b.writeUInt32LE(cdOffset, 16);
  b.writeUInt16LE(0, 20);
  return b;
}

/** 创建 ZIP。entries 的 name 是压缩包内路径（'/' 分隔）。 */
export async function createZip(
  entries: ArcEntry[],
  outAbs: string,
  opts: { total: number; signal?: AbortSignal; onProgress?: (files: number, bytes: number) => void },
): Promise<void> {
  const out = fs.createWriteStream(outAbs);
  const finished = new Promise<void>((resolve, reject) => {
    out.once('finish', () => resolve());
    out.once('error', reject);
  });
  let offset = 0;
  const central: Buffer[] = [];
  let files = 0;
  let doneBytes = 0;
  let lastReport = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < 200) return;
    lastReport = now;
    opts.onProgress?.(files, doneBytes);
  };
  try {
    for (const e of entries) {
      aborted(opts.signal);
      const st = fs.statSync(e.abs);
      const { time, date } = dosDateTime(st.mtime);
      const nameBuf = Buffer.from(e.name, 'utf8');
      const localOffset = offset;
      const lh = localHeader(nameBuf, time, date);
      await writeChunk(out, lh, opts.signal);
      offset += lh.length;

      let crc = 0;
      let csize = 0;
      let usize = 0;
      const crcTap = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          crc = crc32(chunk, crc);
          usize += chunk.length;
          doneBytes += chunk.length;
          report();
          cb(null, chunk);
        },
      });
      const writeTap = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          csize += chunk.length;
          offset += chunk.length;
          try {
            // 用 write 回调处理错误与背压：输出流销毁后不会留下未捕获异常
            out.write(chunk, (err) => cb(err ?? null));
          } catch (e) {
            cb(e as Error);
          }
        },
      });
      await pipeline(fs.createReadStream(e.abs), crcTap, zlib.createDeflateRaw(), writeTap, {
        signal: opts.signal,
      });
      const desc = dataDescriptor(crc, csize, usize);
      await writeChunk(out, desc, opts.signal);
      offset += desc.length;
      central.push(centralHeader(nameBuf, crc, csize, usize, localOffset, time, date));
      files += 1;
      report();
    }
    const cdOffset = offset;
    for (const b of central) {
      await writeChunk(out, b, opts.signal);
      offset += b.length;
    }
    const end = eocd(central.length, offset - cdOffset, cdOffset);
    await writeChunk(out, end, opts.signal);
    out.end();
    await finished;
    report(true);
  } catch (err) {
    out.destroy();
    throw err;
  }
}

// ---------------- 读取 ----------------

export interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  csize: number;
  usize: number;
  localOffset: number;
  externalAttrs: number;
  isDir: boolean;
}

function decodeName(buf: Buffer, flags: number): string {
  if (flags & 0x800) return buf.toString('utf8');
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('�')) return utf8;
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return utf8;
  }
}

/** 解析 ZIP 中央目录（供预检冲突/大小上限；不读文件内容） */
export function readZipEntries(abs: string): ZipEntry[] {
  const fd = fs.openSync(abs, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    if (tailLen < 22) throw new Error('not a zip');
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, size - tailLen);
    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === SIG_EOCD) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) throw new Error('not a zip');
    const count = tail.readUInt16LE(eocdPos + 10);
    const cdSize = tail.readUInt32LE(eocdPos + 12);
    const cdOffset = tail.readUInt32LE(eocdPos + 16);
    if (cdOffset === 0xffffffff || count === 0xffff) throw new Error('zip64');
    const cd = Buffer.alloc(cdSize);
    fs.readSync(fd, cd, 0, cdSize, cdOffset);
    const out: ZipEntry[] = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CENTRAL) throw new Error('bad zip');
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      const crc = cd.readUInt32LE(p + 16);
      const csize = cd.readUInt32LE(p + 20);
      const usize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      const externalAttrs = cd.readUInt32LE(p + 38);
      const localOffset = cd.readUInt32LE(p + 42);
      const name = decodeName(cd.subarray(p + 46, p + 46 + nameLen), flags);
      p += 46 + nameLen + extraLen + commentLen;
      out.push({
        name,
        method,
        flags,
        crc,
        csize,
        usize,
        localOffset,
        externalAttrs,
        isDir: name.endsWith('/') || ((externalAttrs >>> 16) & 0xf000) === 0x4000,
      });
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

/** 解压 ZIP 到 destAbs（调用方已做冲突预检）。
 *  `created` 由调用方持有并传入：解压中途失败/取消时它仍能看到已写入的路径（用于清理），
 *  所以不靠返回值收集。 */
/** 读取单个条目内容到内存（只读预览用；仅普通文件，限制 maxBytes 防 zip 炸弹）。找不到返回 null */
export function readZipEntry(abs: string, name: string, maxBytes: number): Buffer | null {
  const e = readZipEntries(abs).find((x) => x.name === name && !x.isDir);
  if (!e) return null;
  if (e.flags & 1) throw new Error('encrypted');
  if (e.method !== 0 && e.method !== 8) throw new Error('unsupported method');
  if (e.usize > maxBytes) throw Object.assign(new Error('entry too large'), { code: 'ELIMIT' });
  const fd = fs.openSync(abs, 'r');
  try {
    const lh = Buffer.alloc(30);
    fs.readSync(fd, lh, 0, 30, e.localOffset);
    if (lh.readUInt32LE(0) !== SIG_LOCAL) throw new Error('bad zip');
    const nameLen = lh.readUInt16LE(26);
    const extraLen = lh.readUInt16LE(28);
    const dataStart = e.localOffset + 30 + nameLen + extraLen;
    const comp = Buffer.alloc(e.csize);
    if (e.csize > 0) fs.readSync(fd, comp, 0, e.csize, dataStart);
    if (e.method === 0) return comp;
    return zlib.inflateRawSync(comp);
  } finally {
    fs.closeSync(fd);
  }
}

export async function extractZip(
  abs: string,
  destAbs: string,
  entries: ZipEntry[],
  opts: { signal?: AbortSignal; onProgress?: (files: number, bytes: number) => void; created: string[] },
): Promise<void> {
  const created = opts.created;
  const fd = fs.openSync(abs, 'r');
  let files = 0;
  let done = 0;
  try {
    for (const e of entries) {
      aborted(opts.signal);
      if (e.flags & 1) throw new Error('encrypted');
      if (e.method !== 0 && e.method !== 8) throw new Error('unsupported method');
      if (((e.externalAttrs >>> 16) & 0xf000) === 0xa000) continue; // 符号链接：跳过
      const safe = safeArcName(e.name);
      if (!safe) throw new Error('unsafe path');
      const target = path.resolve(destAbs, safe);
      if (!insideRoot(destAbs, target)) throw new Error('unsafe path');
      if (e.isDir) {
        if (!fs.existsSync(target)) {
          created.push(target);
          fs.mkdirSync(target, { recursive: true });
        }
        continue;
      }
      const lh = Buffer.alloc(30);
      fs.readSync(fd, lh, 0, 30, e.localOffset);
      if (lh.readUInt32LE(0) !== SIG_LOCAL) throw new Error('bad zip');
      const nameLen = lh.readUInt16LE(26);
      const extraLen = lh.readUInt16LE(28);
      const dataStart = e.localOffset + 30 + nameLen + extraLen;
      if (e.csize === 0) {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        created.push(target);
        fs.writeFileSync(target, '');
      } else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // **写之前就记录**：中断时正在写的文件也要进清理清单（否则留下半截文件）
        created.push(target);
        const rs = fs.createReadStream(abs, { start: dataStart, end: dataStart + e.csize - 1 });
        const ws = fs.createWriteStream(target);
        if (e.method === 0) await pipeline(rs, ws, { signal: opts.signal });
        else await pipeline(rs, zlib.createInflateRaw(), ws, { signal: opts.signal });
      }
      files += 1;
      done += e.usize;
      opts.onProgress?.(files, done);
    }
    return;
  } finally {
    fs.closeSync(fd);
  }
}
