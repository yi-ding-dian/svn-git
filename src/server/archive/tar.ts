/** TAR / TAR.GZ 读写（无第三方依赖，gzip 用 node:zlib）。
 *
 *  写：POSIX ustar 头；路径超过 255 时用 pax 扩展头（typeflag 'x'）带完整路径。
 *  读：流式解析 512 字节头（不是先解压到内存）；支持 ustar prefix 与 pax path、
 *  GNU longname('L')；跳过符号链接/设备文件。
 *  安全：路径统一过 safeArcName，解压目标必须在 dest 根内。
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  aborted,
  insideRoot,
  safeArcName,
  writeChunk,
  type ArcEntry,
} from './common.js';

const BLOCK = 512;

function octal(value: number, len: number): Buffer {
  return Buffer.from(`${value.toString(8).padStart(len - 1, '0')}\0`, 'ascii');
}

function writeString(buf: Buffer, str: string, offset: number, len: number): void {
  const b = Buffer.from(str, 'utf8');
  b.copy(buf, offset, 0, Math.min(b.length, len));
}

/** 构造一个 ustar 头；name 必须 ≤100（长路径由调用方用 pax 处理） */
function tarHeader(name: string, size: number, mtime: number, typeflag: string): Buffer {
  const b = Buffer.alloc(BLOCK);
  writeString(b, name, 0, 100);
  b.write('0000644\0', 100, 'ascii');
  b.write('0000000\0', 108, 'ascii');
  b.write('0000000\0', 116, 'ascii');
  b.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  b.write(`${Math.floor(mtime).toString(8).padStart(11, '0')}\0`, 136, 'ascii');
  b.write('        ', 148, 'ascii'); // checksum 先填空格
  b.write(typeflag, 156, 'ascii');
  writeString(b, 'ustar\0', 257, 6);
  writeString(b, '00', 263, 2);
  writeString(b, 'root', 265, 32);
  writeString(b, 'root', 297, 32);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += b[i]!;
  b.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return b;
}

/** pax 扩展头的一条记录（长度前缀是"整行的字节数"） */
function paxRecord(key: string, value: string): string {
  let body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) {
    len = String(len).length + Buffer.byteLength(body);
  }
  return `${len}${body}`;
}

function pad512(n: number): number {
  const r = n % BLOCK;
  return r === 0 ? 0 : BLOCK - r;
}

/** 创建 tar.gz。entries 的 name 是包内路径（'/' 分隔）。 */
export async function createTarGz(
  entries: ArcEntry[],
  outAbs: string,
  opts: { total: number; signal?: AbortSignal; onProgress?: (files: number, bytes: number) => void },
): Promise<void> {
  const out = fs.createWriteStream(outAbs);
  const gz = zlib.createGzip({ level: 6 });
  gz.pipe(out);
  const finished = new Promise<void>((resolve, reject) => {
    out.once('finish', () => resolve());
    out.once('error', reject);
    gz.once('error', reject);
  });
  const write = (buf: Buffer) =>
    new Promise<void>((resolve, reject) => {
      try {
        gz.write(buf, (err) => (err ? reject(err) : resolve()));
      } catch (e) {
        reject(e as Error);
      }
    });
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
      const name = e.name.split(path.sep).join('/');
      const mtime = Math.floor(st.mtimeMs / 1000);
      if (Buffer.byteLength(name) > 100) {
        // 长路径：pax 扩展头（下一段的普通头 name 用截断值占位）
        const pax = Buffer.from(paxRecord('path', name), 'utf8');
        await write(tarHeader('././@PaxHeader', pax.length, mtime, 'x'));
        await write(pax);
        await write(Buffer.alloc(pad512(pax.length)));
      }
      const short = Buffer.byteLength(name) > 100 ? name.slice(-99) : name;
      await write(tarHeader(short, st.size, mtime, '0'));
      let written = 0;
      for await (const chunk of fs.createReadStream(e.abs)) {
        aborted(opts.signal);
        await write(chunk as Buffer);
        written += (chunk as Buffer).length;
      }
      if (written !== st.size) throw new Error('file changed while archiving');
      const pad = pad512(st.size);
      if (pad > 0) await write(Buffer.alloc(pad));
      files += 1;
      doneBytes += st.size;
      report();
    }
    await write(Buffer.alloc(BLOCK * 2)); // 结束标记
    gz.end();
    await finished;
    report(true);
  } catch (err) {
    gz.destroy();
    out.destroy();
    throw err;
  }
}

// ---------------- 读取 ----------------

export interface TarEntry {
  name: string;
  size: number;
  isDir: boolean;
}

/** 流式块读取器：按需从 gzip 解压流里拿指定字节数 */
class StreamReader {
  private buf: Buffer = Buffer.alloc(0);
  private iter: AsyncIterator<Buffer>;
  private ended = false;
  constructor(stream: AsyncIterable<Buffer>) {
    this.iter = stream[Symbol.asyncIterator]();
  }
  private async fill(n: number): Promise<boolean> {
    while (this.buf.length < n) {
      if (this.ended) return false;
      const r = await this.iter.next();
      if (r.done) {
        this.ended = true;
        return this.buf.length >= n;
      }
      this.buf = this.buf.length ? Buffer.concat([this.buf, r.value]) : r.value;
    }
    return true;
  }
  async read(n: number): Promise<Buffer> {
    if (!(await this.fill(n))) throw new Error('truncated archive');
    const b = this.buf.subarray(0, n);
    this.buf = this.buf.subarray(n);
    return b;
  }
  async skip(n: number): Promise<void> {
    let left = n;
    while (left > 0) {
      const take = Math.min(left, 1024 * 1024);
      await this.read(take);
      left -= take;
    }
  }
}

function parseOctal(buf: Buffer): number {
  const s = buf.toString('ascii').replace(/\0.*$/, '').trim();
  if (!s) return 0;
  return parseInt(s, 8) || 0;
}

interface Header {
  name: string;
  size: number;
  type: string;
}

function parseHeader(block: Buffer): Header | null {
  if (block.every((b) => b === 0)) return null;
  const rawName = block.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
  const prefix = block.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
  const name = prefix ? `${prefix}/${rawName}` : rawName;
  const size = parseOctal(block.subarray(124, 136));
  const type = String.fromCharCode(block[156] ?? 0);
  return { name, size, type };
}

/** pax 数据里取 path（记录格式：长度 + ' path=...\n'） */
function paxPath(data: Buffer): string | null {
  const text = data.toString('utf8');
  const m = /(?:^|\n)\d+ path=([^\n]*)/.exec(text);
  return m?.[1] ?? null;
}

/** 解析 tar/tar.gz 条目表（只读头、跳过数据；供冲突预检） */
export async function readTarEntries(abs: string, kind: 'tar' | 'tar.gz'): Promise<TarEntry[]> {
  const raw = fs.createReadStream(abs);
  const src = kind === 'tar.gz' ? raw.pipe(zlib.createGunzip()) : raw;
  const reader = new StreamReader(src as AsyncIterable<Buffer>);
  const out: TarEntry[] = [];
  let pendingPath: string | null = null;
  try {
    for (;;) {
      const block = await reader.read(BLOCK);
      const h = parseHeader(block);
      if (!h) break;
      if (h.type === 'x' || h.type === 'L') {
        const data = await reader.read(h.size);
        await reader.skip(pad512(h.size));
        if (h.type === 'x') pendingPath = paxPath(data);
        else pendingPath = data.toString('utf8').replace(/\0.*$/, '');
        continue;
      }
      const name = pendingPath ?? h.name;
      pendingPath = null;
      if (h.type === '0' || h.type === '\0') {
        out.push({ name, size: h.size, isDir: false });
        await reader.skip(h.size);
      } else if (h.type === '5') {
        out.push({ name, size: 0, isDir: true });
        await reader.skip(h.size);
      } else {
        await reader.skip(h.size); // 链接/设备等：跳过数据（预检只需要普通文件/目录）
      }
      await reader.skip(pad512(h.size));
    }
    return out;
  } finally {
    raw.destroy();
  }
}

/** 读取单个普通文件条目内容到内存（只读预览用；限制 maxBytes）。找不到返回 null */
export async function readTarEntry(
  abs: string,
  kind: 'tar' | 'tar.gz',
  name: string,
  maxBytes: number,
): Promise<Buffer | null> {
  const raw = fs.createReadStream(abs);
  const src = kind === 'tar.gz' ? raw.pipe(zlib.createGunzip()) : raw;
  const reader = new StreamReader(src as AsyncIterable<Buffer>);
  let pendingPath: string | null = null;
  try {
    for (;;) {
      const block = await reader.read(BLOCK);
      const h = parseHeader(block);
      if (!h) break;
      if (h.type === 'x' || h.type === 'L') {
        const data = await reader.read(h.size);
        await reader.skip(pad512(h.size));
        pendingPath = h.type === 'x' ? paxPath(data) : data.toString('utf8').replace(/\0.*$/, '');
        continue;
      }
      const entryName = pendingPath ?? h.name;
      pendingPath = null;
      if ((h.type === '0' || h.type === '\0') && entryName === name) {
        if (h.size > maxBytes) throw Object.assign(new Error('entry too large'), { code: 'ELIMIT' });
        return await reader.read(h.size);
      }
      await reader.skip(h.size + pad512(h.size));
    }
    return null;
  } finally {
    raw.destroy();
  }
}

/** 解压 tar/tar.gz 到 destAbs。`created` 由调用方持有并传入：中途失败/取消时仍能看到已写入的路径。 */
export async function extractTar(
  abs: string,
  destAbs: string,
  kind: 'tar' | 'tar.gz',
  opts: { signal?: AbortSignal; onProgress?: (files: number, bytes: number) => void; created: string[] },
): Promise<void> {
  const raw = fs.createReadStream(abs);
  const src = kind === 'tar.gz' ? raw.pipe(zlib.createGunzip()) : raw;
  const reader = new StreamReader(src as AsyncIterable<Buffer>);
  const created = opts.created;
  let files = 0;
  let done = 0;
  let lastReport = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < 200) return;
    lastReport = now;
    opts.onProgress?.(files, done);
  };
  let pendingPath: string | null = null;
  try {
    for (;;) {
      aborted(opts.signal);
      const block = await reader.read(BLOCK);
      const h = parseHeader(block);
      if (!h) break;
      if (h.type === 'x' || h.type === 'L') {
        const data = await reader.read(h.size);
        await reader.skip(pad512(h.size));
        pendingPath = h.type === 'x' ? paxPath(data) : data.toString('utf8').replace(/\0.*$/, '');
        continue;
      }
      const name = pendingPath ?? h.name;
      pendingPath = null;
      if (h.type === '2' || h.type === '1') {
        // 符号链接/硬链接：跳过（防越界/意外覆盖）
        await reader.skip(h.size);
        await reader.skip(pad512(h.size));
        continue;
      }
      const safe = safeArcName(name);
      if (!safe) throw new Error('unsafe path');
      const target = path.resolve(destAbs, safe);
      if (!insideRoot(destAbs, target)) throw new Error('unsafe path');
      if (h.type === '5') {
        if (!fs.existsSync(target)) {
          created.push(target);
          fs.mkdirSync(target, { recursive: true });
        }
        await reader.skip(h.size);
      } else if (h.type === '0' || h.type === '\0') {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // 写之前就记录（中断时正在写的文件也要进清理清单）
        created.push(target);
        const ws = fs.createWriteStream(target);
        const finished = new Promise<void>((resolve, reject) => {
          ws.once('finish', () => resolve());
          ws.once('error', reject);
        });
        try {
          let remaining = h.size;
          while (remaining > 0) {
            aborted(opts.signal);
            const take = Math.min(remaining, 1024 * 1024);
            const b = await reader.read(take);
            await writeChunk(ws, b, opts.signal);
            remaining -= b.length;
            done += b.length;
            report();
          }
          ws.end();
          await finished;
        } catch (e) {
          ws.destroy();
          throw e;
        }
      } else {
        await reader.skip(h.size); // 设备/其他类型：跳过
      }
      await reader.skip(pad512(h.size));
      files += 1;
      report(true);
    }
    return;
  } finally {
    raw.destroy();
  }
}
