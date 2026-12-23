/** 文件权限 / 所有者（目录列表、文件详情、文件悬浮提示共用）。
 *
 *  Linux / WSL：从 stat 取权限位与 uid/gid，映射成 `-rw-r--r--` 和 `user:group`。
 *  Windows：uid/gid 无意义、mode 只有只读位 → 不提供文本（前端隐藏这两项），
 *  可读/可写仍由 fs.access 判断（/api/file-stat 返回）。
 */
import fs from 'node:fs';

let names: { users: Record<string, string>; groups: Record<string, string> } | null = null;

/** uid/gid → 名称映射：/etc/passwd、/etc/group 只读一次，进程内缓存 */
function ownerNames(): { users: Record<string, string>; groups: Record<string, string> } {
  if (names) return names;
  const users: Record<string, string> = {};
  const groups: Record<string, string> = {};
  try {
    for (const line of fs.readFileSync('/etc/passwd', 'utf8').split('\n')) {
      const p = line.split(':');
      if (p.length >= 3 && p[0] && p[2]) users[p[2]] = p[0];
    }
  } catch {
    /* 没有 passwd：退回数字 uid */
  }
  try {
    for (const line of fs.readFileSync('/etc/group', 'utf8').split('\n')) {
      const p = line.split(':');
      if (p.length >= 3 && p[0] && p[2]) groups[p[2]] = p[0];
    }
  } catch {
    /* 没有 group：退回数字 gid */
  }
  names = { users, groups };
  return names;
}

/** `-rw-r--r--` / `drwxr-xr-x`；Windows 返回空串 */
export function permText(st: fs.Stats): string {
  if (process.platform === 'win32') return '';
  const rwx = (bits: number) => `${bits & 4 ? 'r' : '-'}${bits & 2 ? 'w' : '-'}${bits & 1 ? 'x' : '-'}`;
  const m = st.mode;
  return `${st.isDirectory() ? 'd' : '-'}${rwx((m >> 6) & 7)}${rwx((m >> 3) & 7)}${rwx(m & 7)}`;
}

/** `user:group`；Windows 返回空串 */
export function ownerText(st: fs.Stats): string {
  if (process.platform === 'win32') return '';
  const n = ownerNames();
  return `${n.users[String(st.uid)] ?? st.uid}:${n.groups[String(st.gid)] ?? st.gid}`;
}

/** 0o644 这样的权限数字；Windows 返回 0 */
export function modeOctal(st: fs.Stats): number {
  return process.platform === 'win32' ? 0 : st.mode & 0o777;
}

/** 列表条目用的三个可选字段（Windows 上全为空） */
export function fileMeta(st: fs.Stats): { perm?: string; owner?: string; mode?: number } {
  const perm = permText(st) || undefined;
  const owner = ownerText(st) || undefined;
  const mode = modeOctal(st) || undefined;
  return { perm, owner, mode };
}

export type PermClass = 'owner' | 'group' | 'other';

/** 当前运行用户在该文件上命中的权限类别（所有者/同组/其他）；Windows 或无法判断返回 undefined。
 *  与 fs.access 对应的基本归属规则：uid 相同=所有者；主组或附加组包含文件 gid=同组；否则=其他。
 *  root（euid 0）可读写任意文件，按所有者处理避免误报不可写。 */
export function permClassOf(st: fs.Stats): PermClass | undefined {
  if (process.platform === 'win32' || typeof process.geteuid !== 'function') return undefined;
  const euid = process.geteuid();
  if (euid === 0 || euid === st.uid) return 'owner';
  const egid = typeof process.getegid === 'function' ? process.getegid() : -1;
  const groups = typeof process.getgroups === 'function' ? process.getgroups() : [];
  if (egid === st.gid || groups.includes(st.gid)) return 'group';
  return 'other';
}

/** 按服务进程用户实际权限判定可读/可写（fs.access：Linux ACL / Windows 只读属性都覆盖，比只看 mode 位准）。
 *  用于列表/树/网格条目的「只读/不可读」标记；精确权限详情仍由 /api/file-stat 提供。 */
export function accessFlags(abs: string): { readable: boolean; writable: boolean } {
  const can = (mode: number): boolean => {
    try {
      fs.accessSync(abs, mode);
      return true;
    } catch {
      return false;
    }
  };
  return { readable: can(fs.constants.R_OK), writable: can(fs.constants.W_OK) };
}
