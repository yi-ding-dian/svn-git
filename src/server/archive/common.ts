/** 压缩/解压的公共工具：路径安全、条目收集、大小格式化。
 *
 *  **安全是这里的第一职责**：压缩包里的路径来自外部文件，绝不能让 `../`、绝对路径、
 *  符号链接把文件写到工作副本之外（zip slip / tar slip）。所有解压入口都必须先过
 *  `safeArcName`，且在目标根内拼路径。 */
import fs from 'node:fs';
import path from 'node:path';

/** 单次压缩/解压的上限（防 zip 炸弹与误操作；超出直接拒绝，提示用系统工具） */
export const ARCHIVE_MAX_TOTAL_BYTES = 8 * 1024 ** 3; // 8 GB
export const ARCHIVE_MAX_ENTRIES = 100_000;

/** 压缩包内路径 → 安全相对路径（统一 '/'，禁止绝对路径与 .. 段）；不安全返回 null */
export function safeArcName(name: string): string | null {
  const norm = name.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) return null;
  const segs = norm.split('/').filter((s) => s && s !== '.');
  if (segs.length === 0) return null;
  if (segs.some((s) => s === '..') || segs.some((s) => s.includes('\0'))) return null;
  return segs.join('/');
}

/** 目标条目是否在工作副本根内（拼完再校验，防残留的 ../） */
export function insideRoot(rootAbs: string, abs: string): boolean {
  const rel = path.relative(rootAbs, abs);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 压缩文件类型（按扩展名） */
export type ArchiveKind = 'zip' | 'tar' | 'tar.gz';

export function archiveKindOf(name: string): ArchiveKind | null {
  const n = name.toLowerCase();
  if (n.endsWith('.zip')) return 'zip';
  if (n.endsWith('.tar.gz') || n.endsWith('.tgz')) return 'tar.gz';
  if (n.endsWith('.tar')) return 'tar';
  return null;
}

/** 待压缩条目：磁盘绝对路径 + 压缩包内路径（'/' 分隔） */
export interface ArcEntry {
  abs: string;
  name: string;
  size: number;
}

/** 递归收集待压缩文件（跳过 .svn / .git / 符号链接；目录只作为路径前缀，不单独产生条目）。
 *  paths 是相对 baseAbs 的路径；每个选中项以它的 basename 作为压缩包内根。 */
export async function collectEntries(
  baseAbs: string,
  paths: string[],
  signal?: AbortSignal,
): Promise<ArcEntry[]> {
  const out: ArcEntry[] = [];
  const seen = new Set<string>();
  const walk = (abs: string, name: string) => {
    if (signal?.aborted) throw new Error('aborted');
    let st: fs.Stats;
    try {
      st = fs.lstatSync(abs);
    } catch {
      return; // 收集期间被删：跳过（不阻断整批）
    }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      const base = path.basename(abs);
      if (base === '.svn' || base === '.git') return;
      let names: string[];
      try {
        names = fs.readdirSync(abs);
      } catch {
        return;
      }
      for (const n of names) walk(path.join(abs, n), `${name}/${n}`);
      return;
    }
    if (!st.isFile()) return;
    if (seen.has(abs)) return;
    seen.add(abs);
    out.push({ abs, name: name.split(path.sep).join('/'), size: st.size });
  };
  for (const rel of paths) {
    const abs = path.resolve(baseAbs, rel);
    const root = path.basename(abs);
    walk(abs, root);
  }
  return out;
}

/** 写块并处理背压（客户端/磁盘慢时不把内存堆满） */
export function writeChunk(
  stream: fs.WriteStream,
  buf: Buffer,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('aborted'));
      return;
    }
    if (stream.destroyed || stream.writableEnded) {
      reject(new Error('stream closed'));
      return;
    }
    try {
      if (stream.write(buf)) {
        resolve();
        return;
      }
    } catch (e) {
      reject(e as Error);
      return;
    }
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onErr = (e: Error) => {
      cleanup();
      reject(e);
    };
    const cleanup = () => {
      stream.off('drain', onDrain);
      stream.off('error', onErr);
    };
    stream.once('drain', onDrain);
    stream.once('error', onErr);
  });
}

/** 取消/中断统一错误（路由层据此清理半成品并返回可读提示） */
export class ArchiveAbortError extends Error {
  constructor() {
    super('aborted');
    this.name = 'AbortError';
  }
}

export function aborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ArchiveAbortError();
}
