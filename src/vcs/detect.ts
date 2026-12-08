/** 仓库类型识别：从目标路径向上查找 .svn / .git */
import fs from 'node:fs';
import path from 'node:path';
import type { RepoInfo } from './types.js';

/** 识别路径所在仓库；非仓库返回 null */
export function detectRepo(dir: string): RepoInfo | null {
  const abs = path.resolve(dir);
  let cur = abs;
  while (true) {
    if (fs.existsSync(path.join(cur, '.git'))) {
      return { type: 'git', root: cur, cwd: abs };
    }
    if (fs.existsSync(path.join(cur, '.svn'))) {
      return { type: 'svn', root: cur, cwd: abs };
    }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}

/** 识别当前目录仓库；支持环境变量 SVNGIT_DIR 覆盖启动路径 */
export function detectCwd(override?: string): RepoInfo | null {
  const start = override ?? process.env.SVNGIT_DIR ?? process.cwd();
  return detectRepo(start);
}

/** 识别路径；不是版本库但目录存在时返回"文件夹项目"（type='dir'）。
 *  只给"打开项目"与启动目录用——探测/远程检查等仍走 detectRepo（普通目录对它们没有意义）。 */
export function detectRepoOrDir(dir: string): RepoInfo | null {
  const repo = detectRepo(dir);
  if (repo) return repo;
  try {
    const abs = path.resolve(dir);
    return fs.statSync(abs).isDirectory() ? { type: 'dir', root: abs, cwd: abs } : null;
  } catch {
    return null;
  }
}

/** 打开路径上方同时存在 .git 与 .svn 时返回两者的位置（供打开项目时弹窗让用户核实）。
 *  两种形态：
 *   - 同一目录：sameDir 有值（该目录两个标记都有，detectRepo 同层 .git 优先）
 *   - 嵌套：gitRoot / svnRoot 不同（例如 Git 仓库放在 SVN 工作副本里，或反过来）
 *  只向上查、不向下扫：工作副本里某个子目录自带 .git（第三方代码）不算——
 *  只有真的打开到那个子目录时才提示，避免打开工作副本根就误报。 */
export interface VcsOverlap {
  /** 同时含 .git 与 .svn 的目录绝对路径 */
  sameDir?: string;
  /** 向上找到的最近 Git 仓库根（.git 所在目录） */
  gitRoot?: string;
  /** 向上找到的最近 SVN 工作副本根（.svn 所在目录） */
  svnRoot?: string;
}

export function detectVcsOverlap(dir: string): VcsOverlap | null {
  const abs = path.resolve(dir);
  let cur = abs;
  let gitRoot: string | undefined;
  let svnRoot: string | undefined;
  while (true) {
    const hasGit = fs.existsSync(path.join(cur, '.git'));
    const hasSvn = fs.existsSync(path.join(cur, '.svn'));
    // 同层两者都有：不管谁在下层先被找到，这个目录就是"同一目录并存"的事实
    if (hasGit && hasSvn) return { sameDir: cur, gitRoot: cur, svnRoot: cur };
    if (hasGit && !gitRoot) gitRoot = cur;
    if (hasSvn && !svnRoot) svnRoot = cur;
    // 两个最近的根都找到了：再往上不会改变结果
    if (gitRoot && svnRoot) return { gitRoot, svnRoot };
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    cur = parent;
  }
}
