/** Git 实现：包装 git 命令行，--porcelain 机器输出解析 */
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { statSync } from 'node:fs';
import { run, type RunResult } from './exec.js';
import { decodeText, detectTextEncoding } from '../shared/text.js';
import { parseDiff, buildPatch, blobOf, type ParsedDiff } from './hunks.js';
import { markHunkStaged, hunkStagedOf, clearHunkStaged } from './stage-registry.js';
import { buildGitSshEnvironment, githubSshKeyArgument } from './git-ssh.js';
import { GIT_UNMERGED, mapGitCode } from './status-codes.js';
import { isGitAuthError, parseSshPermissionDenied, sshPermissionLine } from './auth-errors.js';
import { gitAuthFor, loadConfig } from '../config.js';
import { sshRewriteOf } from '../git-config.js';
import { progressStart, progressDone, progressFromStderr, progressAttachManifest, progressClearManifest } from '../transfer-progress.js';
import type { UpdateManifest } from '../transfer-progress.js';
import { parseGithub } from '../shared/github.js';
import { fetchGithubTree, parseLsTreeOutput, buildUpdateManifest } from './update-manifest.js';
import { t } from '../shared/i18n/index.js';
import type { CommitSummary, FileStatus, LogEntry, RepoInfo, RestorePreview, TagDetail, VcsResult, WorktreeInfo } from './types.js';

/** 正在拉取的仓库根（跨 GitVcs 实例共享）。
 *  为什么不用实例字段：侧栏 ⬇ 的 pullAny 每次 new 一个临时实例，和顶栏共存的 vcsOf 实例
 *  不是同一个——只看自己实例的标志，后台远程检查照样会去和拉取抢同一条慢网络。
 *  键用 path.resolve 归一化（两个实例的 root 来源不同，但指向同一目录）。 */
const pullingRepos = new Set<string>();
const pullKeyOf = (root: string) => path.resolve(root);

/** 限并发遍历（分支多时避免一次性 spawn 几十个 git 进程） */
async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/** 生成 GIT_ASKPASS 脚本（凭据经 base64 传递，避免特殊字符破坏 shell；脚本 600 权限）
 *  export 给 server.ts 的「获取仓库」用：clone 走的是那边（GitVcs.clone 目前无人调用） */
export function createAskPass(cred: { username: string; password: string }): { path: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svngit-askpass-'));
  const file = path.join(dir, 'askpass.sh');
  const u = Buffer.from(cred.username, 'utf8').toString('base64');
  const p = Buffer.from(cred.password, 'utf8').toString('base64');
  fs.writeFileSync(
    file,
    `#!/bin/sh\ncase "$1" in\n  *Username*) printf '%s' '${u}' | base64 -d ;;\n  *Password*) printf '%s' '${p}' | base64 -d ;;\nesac\n`,
    // 0o700：owner 读写执行（git 需要执行脚本），其他用户无权限（凭据安全）
    { mode: 0o700 },
  );
  return {
    path: file,
    cleanup: () => {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* 忽略清理失败 */
      }
    },
  };
}

/** 认证失败类型：基于 remote URL 判断（github / 其他 https 服务器 / ssh） */
export function authTypeOf(remoteUrl: string): 'github' | 'server' | 'ssh' | undefined {
  if (!remoteUrl) return undefined;
  if (/github\.com/i.test(remoteUrl)) return 'github';
  if (/^(git@|ssh:\/\/)/.test(remoteUrl)) return 'ssh';
  return 'server';
}

/** stat 检测目录 */
function isDir(abs: string): boolean {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 解析 git log 机器输出（--format 含 \x1e 分隔 + --name-status）。
 * 输出结构：<format 行(含 \x1e)>\n\n<name-status 行…>。name-status 属于其上方那条记录，
 * 与下一条 format 之间无分隔，因此按行扫描：含 \x1e 的行是新记录头。
 */
function parseGitLog(stdout: string): LogEntry[] {
  const out: LogEntry[] = [];
  let cur: LogEntry | null = null;
  for (const line of stdout.split('\n')) {
    const sep = line.indexOf('\x1e');
    if (sep >= 0) {
      const head = line.slice(0, sep);
      const [hash, author, date, msg, parents] = head.split('\x1f');
      if (hash) {
        const parentList = String(parents ?? '').trim().split(/\s+/).filter(Boolean);
        cur = {
          rev: hash.slice(0, 7),
          author: author ?? '',
          date: (date ?? '').replace('T', ' ').replace(/[+-]\d{2}:\d{2}$/, ''),
          msg: msg ?? '',
          changed: [],
          // 多父 = 合并提交（%P 空格分隔；根提交/单父都不算）。文件变更是否带出来取决于调用方：
          // log() 在支持的 git 上用 --diff-merges=first-parent 直接带出合并提交的文件；旧 git
          // 则在解析后由 fillMergeChanges 补齐；unpushedLog / remoteCheck 没带，changed 为空，
          // 界面据此显示「合并」而非「0 文件」
          isMerge: parentList.length > 1,
          // 无父 = 根提交：历史详情弹窗要拿"空树"当左版本
          isRoot: parentList.length === 0,
        };
        out.push(cur);
      }
    } else if (cur && line) {
      // R100 / C75：重命名/复制状态码带相似度分数，不能只匹配单个字母
      // （否则整行被丢弃，历史里重命名的新文件凭空消失——用户实报「根目录历史比目录历史少一个文件」）
      const m = line.match(/^([MADRCU])\d*\t(.+)$/);
      if (m && m[1] && m[2]) {
        const p = m[2].includes('\t') ? m[2].split('\t').pop()! : m[2];
        cur.changed.push({ action: m[1], path: p });
      }
    }
  }
  return out;
}

/** 解析 porcelain 路径（可能被 C 风格引号包裹） */
function unquote(s: string): string {
  if (s.startsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s;
    }
  }
  return s;
}

/** 解析 git 2.20 merge-tree 输出中的冲突文件。
 *  注意：'changed in both' 是"两侧都改过"的段头（不同区域可自动合并也会出现），真冲突以段内 +<<<<<<< .our 标记为准 */
function parseMergeTreeConflicts(out: string): string[] {
  const files: string[] = [];
  for (const seg of out.split('changed in both')) {
    if (!/^\+<<<<<<< \.our/m.test(seg)) continue; // 无冲突标记 = 该文件可自动合并
    const m = seg.match(/^ {2}our\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
    if (m) files.push(unquote(m[1]!.trim()));
  }
  return [...new Set(files)];
}

/** git 子命令在参数串里的下标（跳过 `-c k=v` / `-C <dir>` 这类**全局选项**）。
 *  **不能在整串里 findIndex 找 'push'**：`git stash push` 的第二个词也叫 push，会被误当成传输命令——
 *  于是给它插上 `--progress`（stash 不认这个选项，整条命令直接 unknown option 失败）并把顶栏
 *  进度通道也抢走。只看"子命令位"这一个词，别的位置出现同名词都不算。 */
function gitSubcommandIndex(args: string[]): number {
  let i = 0;
  while (i < args.length) {
    const a = args[i]!;
    // 带值的全局选项：连同它的值一起跳过
    if (a === '-c' || a === '-C' || a === '--git-dir' || a === '--work-tree' || a === '--namespace' || a === '--exec-path' || a === '--config-env') i += 2;
    else if (a.startsWith('-')) i += 1; // 无值全局开关（--no-pager 等）
    else break;
  }
  return i;
}

/** 从 git 的 stderr 中提取真正的错误行。
 *  `git push` 的进度（Enumerating/Counting/Writing…）也写在 stderr 且排在最前面，
 *  直接展示整段 stderr 时用户只看到进度、看不到真正原因（实报：推送失败只显示 Counting objects）。
 *  过滤进度行后优先取最后一条 fatal/error/remote/!, 没有就取最后一条非进度行。 */
function cleanGitError(text: string): string {
  // SSH 身份不匹配时，真正原因是 `ERROR: Permission to X denied to Y`，
  // 而最后的 fatal 行只是「无法读取远程仓库」——优先显示前者。
  const perm = sshPermissionLine(text);
  if (perm) return perm;
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const noise =
    /^(Enumerating|Counting|Compressing|Writing|Total |remote: (Counting|Compressing|Resolving)|Receiving objects|Resolving deltas|Unpacking objects|Delta compression|Checking connectivity|Finding sources|Updating files)/i;
  const rest = lines.filter((l) => !noise.test(l));
  // 「error: failed to push some refs to …」是通用总结，会盖住真正原因（如 ! [remote rejected] …）。
  // 先剔除通用行，再优先取最后一条 fatal/error/remote/!；全都剔没了才回退到通用行。
  const generic = /^(error: failed to push some refs|To \S+|Everything up-to-date|hint:)/i;
  const candidates = rest.filter((l) => !generic.test(l));
  const important = candidates.filter((l) => /^(fatal|error|remote:|!|Username for|Password for)/i.test(l));
  return (important[important.length - 1] ?? candidates[candidates.length - 1] ?? rest[rest.length - 1] ?? '').trim();
}

export class GitVcs {
  /** origin 地址缓存：判断是否 GitHub（只有 GitHub 才注入项目私钥）。
   *  用单独的 run 读取而不是 this.exec——exec 本身要用它判断，会递归。
   *  null = 还没读过；'' = 没有 origin / 读取失败 */
  private originCache: string | null = null;
  /** 本次 pull 的进度通道（`pull:<仓库根/目录>`）：侧栏可能同时拉多个项目，
   *  通道按仓库区分，否则两个 pull 的进度与更新清单会互相覆盖 */
  private pullChannel = '';

  constructor(private repo: RepoInfo) {}

  /** 读 origin 地址（缓存）。失败返回空串，不影响命令本身 */
  private async originUrl(): Promise<string> {
    if (this.originCache !== null) return this.originCache;
    const res = await run('git', ['remote', 'get-url', 'origin'], { cwd: this.repo.root, timeoutMs: 15_000 });
    this.originCache = res.code === 0 ? res.stdout.trim() : '';
    return this.originCache;
  }

  private async exec(
    args: string[],
    extra: {
      stdinData?: string;
      timeoutMs?: number;
      signal?: AbortSignal;
      env?: Record<string, string>;
      decode?: 'utf8' | 'auto';
      /** 原样保留 stdout 字节（文件按版本下载/二进制搬运用） */
      raw?: boolean;
      maxBuffer?: number;
    } = {},
  ) {
    // 传输类子命令（push / pull / fetch）自动上报进度，供顶栏任务面板显示"已传多少、多快"：
    //  - `--progress` 必须显式加（stderr 不是终端时 git 默认不吐）；
    //  - 通道名：push / fetch 直接用子命令名（同一时刻只对一个仓库做，另有防重入）；
    //    pull 用 `pull:<仓库根/目录>`（侧栏可同时对多个项目点 ⬇，共用名字会串进度与清单，
    //    见 GitVcs.pull 传入的 chan）；
    //  - **不逐处穿回调**：一次推送要跑 2~3 个 exec（无上游重试、认证重试），拉取同理，
    //    挂在这里一处到位，也免得将来新加的 push 变体漏掉。
    const i = gitSubcommandIndex(args);
    const sub = args[i] ?? '';
    const chan = sub === 'pull' ? this.pullChannel || 'pull' : sub === 'push' || sub === 'fetch' ? sub : '';
    if (chan) progressStart(chan);
    // 私钥解析统一走 git-ssh.ts（绝对路径 + 文件存在性检查），与网络灯 /api/net-check 同源：
    //  配置写相对路径时只按当前仓库根解析，别的仓库没有这个文件就不加 -i，
    //  而不是把不存在的路径丢给 ssh 换回一句难懂的 "Identity file ... not accessible"
    const sshKey = githubSshKeyArgument(this.repo.root, await this.originUrl());
    return run('git', chan ? [...args.slice(0, i + 1), '--progress', ...args.slice(i + 1)] : args, {
      cwd: this.repo.root,
      timeoutMs: extra.timeoutMs ?? 120_000,
      decode: extra.decode,
      raw: extra.raw,
      maxBuffer: extra.maxBuffer,
      signal: extra.signal,
      stdinData: extra.stdinData, // 透传：此前声明了但漏传，导致 -F - 读到空说明
      // GIT_TERMINAL_PROMPT=0：禁用终端交互提示（否则 git 检测到启动终端会卡在 "Username for..." 等输入，
      //  不走工具的认证弹窗）；GIT_SSH_COMMAND BatchMode：SSH 不交互（不卡主机指纹/密码输入），失败快速返回
      env: { ...buildGitSshEnvironment(sshKey), ...extra.env },
      // 进度表的生命周期跟着这次 git 命令走：命令一结束就撤。推送可能连跑几条（无上游重试、
      // 认证重试），每条各自 Start/Done——中间的空档正好就是"两次传输之间"
      ...(chan ? { onStderrLine: (line: string) => progressFromStderr(chan, line) } : {}),
    }).finally(() => {
      if (chan) progressDone(chan);
    });
  }

  /** 当前分支 */
  async branch(): Promise<string> {
    const res = await this.exec(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (res.code === 0 && res.stdout.trim() && res.stdout.trim() !== 'HEAD') return res.stdout.trim();
    // 空仓库（尚无提交，HEAD 未出生）：rev-parse 在老 git（实测 2.20）会直接失败，读不出分支名；
    // symbolic-ref 新旧 git 都能读出未出生分支（新建仓库顶栏据此显示 [main]）。游离 HEAD 时它会失败，走下面的兜底
    const sym = await this.exec(['symbolic-ref', '--short', 'HEAD']);
    if (sym.code === 0 && sym.stdout.trim()) return sym.stdout.trim();
    const res2 = await this.exec(['rev-parse', '--short', 'HEAD']);
    return res2.code === 0 ? res2.stdout.trim() : '';
  }

  /** remote origin URL */
  async remote(): Promise<string> {
    const res = await this.exec(['remote', 'get-url', 'origin']);
    if (res.code === 0) return res.stdout.trim();
    const res2 = await this.exec(['config', 'remote.origin.url']);
    return res2.code === 0 ? res2.stdout.trim() : '';
  }

  /** Git 信息汇总：分支 / 远程 / 上游 / 最近提交（git 信息弹窗用） */
  async gitInfo(): Promise<{
    branch: string;
    remote: string;
    upstream: string;
    lastCommit: { hash: string; author: string; date: string; msg: string } | null;
  }> {
    const branch = await this.branch();
    const remote = await this.remote();
    const up = await this.exec(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
    const upstream = up.code === 0 ? up.stdout.trim() : '';
    const lg = await this.exec(['log', '-1', '--format=%h%x1f%an%x1f%aI%x1f%s']);
    let lastCommit: { hash: string; author: string; date: string; msg: string } | null = null;
    if (lg.code === 0 && lg.stdout.trim()) {
      const [hash, author, date, msg] = lg.stdout.trim().split('\x1f');
      if (hash) lastCommit = { hash, author: author ?? '', date: (date ?? '').replace('T', ' ').slice(0, 16), msg: msg ?? '' };
    }
    return { branch, remote, upstream, lastCommit };
  }

  /** 设置/修改 origin 远程地址 */
  async setRemote(url: string): Promise<VcsResult> {
    const hasOrigin = (await this.exec(['remote'])).stdout.split('\n').map((s) => s.trim()).includes('origin');
    const r = hasOrigin
      ? await this.exec(['remote', 'set-url', 'origin', url])
      : await this.exec(['remote', 'add', 'origin', url]);
    // 设置远程地址失败
    if (r.code !== 0) return { ok: false, message: r.stderr.trim() || t('vcs.setRemoteFailed') };
    this.originCache = null; // origin 变了：下次按新地址判断是否 GitHub（决定要不要注入私钥）
    // 远程地址已更新 / 远程地址已添加
    return { ok: true, message: hasOrigin ? t('vcs.remoteUpdated') : t('vcs.remoteAdded') };
  }

  /** 当前 git 身份（user.name / user.email 的有效值，git config 链上取到的那份）+ 设在哪一级。
   *  提交被 git 以「Author identity unknown」拒绝时，前端弹「设置身份」窗并用它回显/预填。 */
  async identity(): Promise<{ name: string; email: string; scope: 'repo' | 'global' | '' }> {
    const [name, email, local, global] = await Promise.all([
      // 不带 --local/--global：返回 local→global→system 链上的有效值
      this.exec(['config', 'user.name']),
      this.exec(['config', 'user.email']),
      this.exec(['config', '--local', 'user.email']),
      this.exec(['config', '--global', 'user.email']),
    ]);
    // 作用域按邮箱判定（name/email 通常一起设）：local 有值=仅本仓库；否则 global 有值=全局；否则未配置
    const scope = local.stdout.trim() ? 'repo' : global.stdout.trim() ? 'global' : '';
    return { name: name.stdout.trim(), email: email.stdout.trim(), scope };
  }

  /** 写 git 身份（姓名 + 邮箱）：scope='global' 写用户级配置（所有仓库生效），'repo' 只写本仓库 .git/config */
  async setIdentity(name: string, email: string, scope: 'repo' | 'global'): Promise<VcsResult> {
    const scopeFlag = scope === 'global' ? ['--global'] : [];
    for (const [key, value] of [['user.name', name], ['user.email', email]] as const) {
      const r = await this.exec(['config', ...scopeFlag, key, value]);
      // 设置 Git 身份失败
      if (r.code !== 0) return { ok: false, message: r.stderr.trim() || t('vcs.identitySaveFailed') };
    }
    // Git 身份已保存：{name} <{email}>
    return { ok: true, message: t('vcs.identitySaved', { name, email }) };
  }

  /** git status --porcelain=v1 */
  async status(pathRel?: string): Promise<FileStatus[]> {
    // 注意：git 2.20 的 -u 不接受分离参数（-u normal 会把 normal 当路径），必须 -unormal
    // -c core.quotepath=false：中文文件名不做八进制转义（否则 unquote 解析失败，未跟踪中文文件显示为干净）
    // pathRel:限定扫描范围(大仓库中的子项目),只返回该路径内状态,避免全仓库扫描卡顿
    const args = ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-unormal'];
    if (pathRel) args.push('--', pathRel);
    const res = await this.exec(args);
    // git status 失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.gitStatusFailed', { err: res.stderr.trim() }));
    const list: FileStatus[] = [];
    for (const line of res.stdout.split('\n')) {
      if (!line || line.length < 4) continue;
      const xy = line.slice(0, 2);
      const p = line.slice(3);
      // 重命名/复制: "R  old -> new"
      // **原路径必须留着**：提交时要带上它的删除记录，否则一次提交只提交得了新增那半
      // （用户实报：移动三个文件后提交，旧路径又冒出来显示 D、得再提交一次）
      let pname = p;
      let origPath: string | undefined;
      const arrow = p.indexOf(' -> ');
      if (arrow > 0) {
        origPath = unquote(p.slice(0, arrow).trim());
        pname = p.slice(arrow + 4);
      }
      let relPath = unquote(pname.trim());
      // 未跟踪目录输出 "?? dir/" 带尾部斜杠：去掉，统一为无斜杠路径（否则状态匹配/拼接会双斜杠）
      if (relPath.endsWith('/')) relPath = relPath.slice(0, -1);
      const main = mapGitCode(xy[0] ?? ' ');
      const wc = mapGitCode(xy[1] ?? ' ');
      // 未合并状态整对判断：AA/DD/AU/UA/UD/DU 拆成单列会丢掉"冲突"语义
      let code = GIT_UNMERGED.has(xy) ? 'C' : main === ' ' ? wc : main;
      // worktree 列删除(" D"=磁盘删除,index/版本库还在)是「缺失」而非版本控制删除：
      // 更新(git pull/checkout)即可恢复，与 svn 的 '!' 语义一致；只有 index 列 D(git rm)才是真删除
      if (code === 'D' && xy[0] !== 'D') code = '!';
      list.push({
        path: relPath,
        origPath, // 仅重命名/复制有值：从哪个路径移过来的（提交时要一起处理）
        code,
        porcelain: xy,
        wcCode: wc,
        isDir: isDir(path.join(this.repo.root, relPath)),
        absPath: path.join(this.repo.root, relPath),
      });
    }
    return list;
  }

  /** git 是否支持 --diff-merges=first-parent（2.30+）。旧版（本机实测 2.20）没有这个参数，
   *  直接传给 git log 会以"未能识别的参数"失败——历史视图整个打不开。
   *  结果按实例缓存（同一次运行里 git 可执行文件不会换版本）。 */
  private diffMergesSupported: boolean | null = null;
  private async supportsDiffMerges(): Promise<boolean> {
    if (this.diffMergesSupported != null) return this.diffMergesSupported;
    // 空仓库（尚无提交）git log 退出码仍是 0；只有参数不被识别才会非 0
    const r = await this.exec(['log', '-1', '--diff-merges=first-parent', '--format=%H']);
    this.diffMergesSupported = r.code === 0;
    return this.diffMergesSupported;
  }

  /** git log --name-status（可限定路径） */
  async log(limit = 200, pathRel?: string, offset = 0): Promise<LogEntry[]> {
    // -c core.quotepath=false：中文路径不做八进制转义（否则 changed 路径乱码）
    // limit<=0 = 全量（不带 -n）；offset>0 = 追加续拉（--skip 已加载数）
    const args = ['-c', 'core.quotepath=false', 'log'];
    if (limit > 0) args.push('-n', String(limit));
    if (offset > 0) args.push('--skip', String(offset));
    // --diff-merges=first-parent：合并提交默认不输出 diff（changed 为空），历史里只能看到 ⇄；
    // 指定后按"相对第一父"列出本次合并实际带进来的文件，点开也能看差异。
    // 旧 git 不支持该参数：主 log 不带它，解析后由 fillMergeChanges 单独补齐（见下）
    const supportsDiffMerges = await this.supportsDiffMerges();
    args.push('--format=%H%x1f%an%x1f%aI%x1f%s%x1f%P%x1e');
    if (supportsDiffMerges) args.push('--diff-merges=first-parent');
    args.push('--name-status');
    if (pathRel) args.push('--', pathRel);
    const res = await this.exec(args);
    // 刚 git init 的空仓库（尚无任何提交）：git log 直接失败，返回空列表即可，不该让上游 500
    if (res.code !== 0) {
      if (/尚无任何提交|does not have any commits|unknown revision|bad default revision/i.test(res.stderr)) return []; // i18n-ignore: 解析 git log 的中英文报错（判断空仓库）
      // git log 失败: {err}
      throw new Error(t('vcs.gitLogFailed', { err: res.stderr.trim() }));
    }
    const entries = parseGitLog(res.stdout);
    // 旧 git（<2.30）：合并提交的 changed 是空的。逐条用 diff 第一父..该提交 补齐，
    // 保持"合并提交也能看到合入文件"的行为（合并提交一般不多，200 条里通常个位数）
    if (!supportsDiffMerges) await this.fillMergeChanges(entries, pathRel);
    return entries;
  }

  /** 旧 git 兼容：给合并提交补上"相对第一父"的文件变更 */
  private async fillMergeChanges(entries: LogEntry[], pathRel?: string): Promise<void> {
    for (const e of entries) {
      if (!e.isMerge) continue;
      const args = ['-c', 'core.quotepath=false', 'diff', '--name-status', `${e.rev}^1`, e.rev];
      if (pathRel) args.push('--', pathRel);
      const r = await this.exec(args);
      if (r.code !== 0) continue;
      for (const line of r.stdout.split('\n')) {
        const m = line.match(/^([MADRCU])\d*\t(.+)$/); // R100/C75 带相似度分数，见 parseGitLog
        if (!m || !m[1] || !m[2]) continue;
        const p = m[2].includes('\t') ? m[2].split('\t').pop()! : m[2];
        e.changed.push({ action: m[1], path: p });
      }
    }
  }

  /** 提交总数（rev-list --count 秒级精确） */
  async logTotal(pathRel?: string): Promise<{ count: number; exact: boolean }> {
    // 尚无提交（unborn HEAD）：总数就是 0。此时 `rev-list HEAD` 会报 'unknown revision'，
    // 原来直接把异常抛给调用方（历史视图开在新建的空仓库上就报错，实测）
    if (!(await this.hasHead())) return { count: 0, exact: true };
    const args = ['rev-list', '--count', 'HEAD'];
    if (pathRel) args.push('--', pathRel);
    const res = await this.exec(args);
    // git log 失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.gitLogFailed', { err: res.stderr.trim() }));
    return { count: Number(res.stdout.trim()) || 0, exact: true };
  }

  /**
   * 未推送范围解析（含缓存远程引用）：
   * - 有上游（@{u}）：返回 '@{u}'
   * - 无上游但存在远引用 origin/<当前分支> 缓存：返回它（只算真未推送）
   * - 都没有：返回 null——"没有可对标的远程引用"。此时再看有没有配置 origin 远程（hasOrigin）：
   *   有（新仓库首推前：origin 配好了但还没 push/fetch 出任何远程引用）→ 全部提交都是待推送；
   *   没有（纯本地仓库）→ 没有"已推送"的概念。两种由调用方区分
   */
  /** 当前分支在远端是否存在（"新分支，推送会创建它"的提示用） */
  private async hasRemoteBranch(): Promise<boolean> {
    const br = (await this.exec(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
    if (!br || br === 'HEAD') return false;
    const r = await this.exec(['rev-parse', '--verify', `refs/remotes/origin/${br}`]);
    return r.code === 0;
  }

  private async unpushedRange(): Promise<string | null> {
    const up = await this.exec(['rev-parse', '--symbolic-full-name', '@{upstream}']);
    if (up.code === 0) return '@{u}';
    const br = (await this.exec(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
    if (br && br !== 'HEAD') {
      const ref = `refs/remotes/origin/${br}`;
      const check = await this.exec(['rev-parse', '--verify', ref]);
      if (check.code === 0) return `origin/${br}`;
    }
    // 新分支首次推送前：没有同名远端分支，用远端默认分支作基线。
    // 否则会把整条历史都算成"未推送"（实报：新建分支后角标显示 477，实际只新增 13 条）。
    // 真正的新仓库（远端还是空的）没有 origin/HEAD，仍返回 null，由调用方按"全部待推送"处理。
    for (const base of ['origin/HEAD', 'origin/main', 'origin/master']) {
      const check = await this.exec(['rev-parse', '--verify', base]);
      if (check.code === 0) return base;
    }
    return null;
  }

  /** 是否配置了 origin 远程：区分"纯本地仓库"与"配了远程但还没有引用缓存"（后者提交后推按钮要亮，
   *  否则「新建 GitHub 仓库 → 提交 → 推送」链路上按钮永远置灰，用户卡死——实测） */
  private async hasOrigin(): Promise<boolean> {
    return (await this.exec(['remote', 'get-url', 'origin'])).code === 0;
  }

  /**
   * 未推送提交（本地领先远程）的 hash 列表。
   * 有上游：@{u}..HEAD；无上游但有 origin/<分支> 缓存：用其计算；
   * 均无（纯本地无远程概念，或配了 origin 但还没有任何远程引用缓存）：全部提交
   * ——两种情况都允许在历史视图里右键改注释/撤销（纯本地不给右键会让人困惑），
   * 有 origin 时这些提交本来也都是待推送。
   */
  async unpushed(): Promise<string[]> {
    const range = await this.unpushedRange();
    if (!range) {
      const res = await this.exec(['log', '--format=%H']);
      if (res.code !== 0) return [];
      return res.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
    }
    const up = await this.exec(['rev-list', `${range}..HEAD`]);
    if (up.code === 0) {
      return up.stdout.split('\n').map((l) => l.trim()).filter(Boolean);
    }
    return [];
  }

  /** 未推送提交数量（轻量，推送按钮角标用；逻辑与 unpushed 一致。
   *  纯本地仓库（无远程概念）返回 0；配了 origin 但还没有远程引用缓存（新仓库首推前）→ 全部提交都待推送 */
  async unpushedCount(): Promise<number> {
    const range = await this.unpushedRange();
    if (!range) {
      if (!(await this.hasOrigin())) return 0;
      const all = await this.exec(['rev-list', '--count', 'HEAD']);
      return all.code === 0 ? Number(all.stdout.trim()) || 0 : 0;
    }
    const up = await this.exec(['rev-list', '--count', `${range}..HEAD`]);
    return up.code === 0 ? Number(up.stdout.trim()) || 0 : 0;
  }

  /** 未推送提交完整列表（含变更文件，推送确认弹窗用；无未推送时返回空数组） */
  async unpushedLog(): Promise<LogEntry[]> {
    // 有上游：@{u}..HEAD（只显示未推送，避免 log 多 hash 时展开已推送的祖先）；
    // 无上游但有 origin/<分支> 缓存：用其计算；
    // 都没有：有 origin（新仓库首推前）→ 全部提交都待推送（log 不加范围）；纯本地仓库 → 空
    const range = await this.unpushedRange();
    if (!range && !(await this.hasOrigin())) return [];
    const res = await this.exec([
      '-c', 'core.quotepath=false',
      'log', '-n', '200',
      '--format=%H%x1f%an%x1f%aI%x1f%s%x1f%P%x1e',
      '--name-status',
      ...(range ? [`${range}..HEAD`] : []),
    ]);
    // git log 失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.gitLogFailed', { err: res.stderr.trim() }));
    return parseGitLog(res.stdout);
  }

  /** 读取指定提交的完整说明（标题 + 正文，%B）：「修改注释」弹窗回显用。
   *  列表接口的 format 只有 %s（parseGitLog 按行扫描，含换行的 %B 会破坏解析），故完整说明按需单独拉取。 */
  async commitMessage(rev: string): Promise<string> {
    const res = await this.exec(['-c', 'core.quotepath=false', 'log', '-1', '--format=%B', rev], { decode: 'auto' });
    // 读取提交说明失败: {err} / 提交不存在
    if (res.code !== 0) throw new Error(t('vcs.readCommitMsgFailed', { err: res.stderr.trim() || t('vcs.commitNotFound') }));
    return res.stdout.replace(/\n+$/, '');
  }

  /** 批量读取提交完整说明（rev 前 7 位 → 标题+正文）：提交列表悬浮提示用。
   *  --no-walk 只取指定提交、不遍历祖先；结果按 %x1e 切分而非按行（%B 含换行，按行扫描会串行）。 */
  async commitMessages(revs: string[]): Promise<Record<string, string>> {
    if (revs.length === 0) return {};
    const res = await this.exec(['-c', 'core.quotepath=false', 'log', '--no-walk', '--format=%H%x1f%B%x1e', ...revs], { decode: 'auto' });
    // 读取提交说明失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.readCommitMsgFailed', { err: res.stderr.trim() }));
    const out: Record<string, string> = {};
    for (const chunk of res.stdout.split('\x1e')) {
      const sep = chunk.indexOf('\x1f');
      if (sep < 0) continue;
      const hash = chunk.slice(0, sep).trim();
      if (hash) out[hash.slice(0, 7)] = chunk.slice(sep + 1).replace(/^\n+/, '').replace(/\n+$/, '');
    }
    return out;
  }

  /** 修改最近一次提交注释（--amend；完整说明经 stdin 传入，避免命令行转义与长度限制）。
   *  不能用 -m 单参数：-m 会整体替换提交信息，只传标题会把正文（含 Co-Authored-By）丢掉。
   *  --cleanup=whitespace：默认 strip 会删掉以 # 开头的行（Markdown 标题会被静默吃掉）。 */
  async amend(message: string): Promise<VcsResult> {
    const res = await this.exec(['commit', '--amend', '--cleanup=whitespace', '-F', '-'], { stdinData: message });
    // 修改注释失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.amendFailed') };
    const m = res.stdout.match(/\[(\S+)\s+([0-9a-f]+)\]/);
    // 已修改注释 {hash} / 已修改注释
    return { ok: true, message: m ? t('vcs.amendedHash', { hash: m[2]?.slice(0, 7) ?? '' }) : t('vcs.amended') };
  }

  /**
   * 修改任意未推送提交的注释（git rebase -i reword 自动化，不改代码内容）。
   * 安全约束：仅允许未推送提交（已推送的修改会重写远程历史需 force push，禁止）。
   * 实现：GIT_SEQUENCE_EDITOR 脚本把 todo 里目标行 pick 改 reword，GIT_EDITOR 脚本写入新注释，全程非交互。
   */
  async reword(hash: string, message: string): Promise<VcsResult> {
    // 1. 目标提交必须存在（转完整 hash）
    const full = await this.exec(['rev-parse', '--verify', `${hash}^{commit}`]);
    // 提交不存在
    if (full.code !== 0 || !full.stdout.trim()) return { ok: false, message: t('vcs.commitNotFound') };
    const h = full.stdout.trim();
    // 2. 必须未推送（防重写远程历史）。
    //    双重检查：a) 不在未推送集合（有上游时精确）；b) 任何远程分支不包含它
    //    （无上游时 unpushed() 会把全部提交视为未推送，此时靠 b 兜底）
    const up = await this.unpushed();
    // 该提交已推送，修改注释需重写远程历史（force push），已禁止
    if (!up.includes(h)) return { ok: false, message: t('vcs.commitAlreadyPushed') };
    const remoteContains = await this.exec(['branch', '-r', '--contains', h]);
    if (remoteContains.code === 0 && remoteContains.stdout.trim()) {
      // 该提交已推送，修改注释需重写远程历史（force push），已禁止
      return { ok: false, message: t('vcs.commitAlreadyPushed') };
    }
    // 3. 工作区必须干净：rebase 的硬性要求（否则 git 直接拒绝，返回的是 "不能 rebase: 您有未暂存的变更"
    //    这种原文，界面上看起来像"点了没反应"）。未跟踪文件不影响 rebase，只看已跟踪文件的改动。
    const dirty = await this.exec(['status', '--porcelain']);
    if (dirty.code === 0) {
      const trackedDirty = dirty.stdout.split('\n').filter((l) => l.trim() && !l.startsWith('??'));
      if (trackedDirty.length > 0) {
        // 修改较早提交的注释需要工作区干净：请先提交或贮藏当前改动（新增的未跟踪文件不影响）
        return { ok: false, message: t('vcs.rewordNeedsCleanWc') };
      }
    }
    // 4. 确定 rebase 基点与目标在 todo 中的行号（todo 里 hash 是短 hash，须按行号定位）：
    //    普通提交 → 基点为父提交，行号 = base..h 深度；根提交（无父）→ 基点 --root，行号 = rev-list --count h
    const parents = await this.exec(['rev-list', '--parents', '-n', '1', h]);
    const isRoot = parents.code !== 0 || parents.stdout.trim().split(/\s+/).filter(Boolean).length <= 1;
    let base: string;
    let lineNo: number;
    if (isRoot) {
      base = '--root';
      const cnt = await this.exec(['rev-list', '--count', h]);
      lineNo = Number(cnt.stdout.trim()) || 1;
    } else {
      const parent = await this.exec(['rev-parse', `${h}^`]);
      // 无法确定该提交的父提交
      if (parent.code !== 0 || !parent.stdout.trim()) return { ok: false, message: t('vcs.noParentCommit') };
      base = parent.stdout.trim();
      const depth = await this.exec(['rev-list', '--count', `${base}..${h}`]);
      lineNo = Number(depth.stdout.trim()) || 1;
    }
    // 5. 生成临时脚本：序列编辑器（第 lineNo 行 pick→reword）+ 消息编辑器（写新注释）
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svngit-reword-'));
    const seq = path.join(dir, 'seq.sh');
    fs.writeFileSync(seq, `#!/bin/sh\nsed -i "${lineNo}s/^pick /reword /" "$1"\n`, { mode: 0o700 });
    const msgScript = path.join(dir, 'msg.sh');
    const b64 = Buffer.from(message, 'utf8').toString('base64');
    fs.writeFileSync(msgScript, `#!/bin/sh\nprintf '%s' '${b64}' | base64 -d > "$1"\n`, { mode: 0o700 });
    // 传给 git 的编辑器路径必须换成**正斜杠**：git 是把 GIT_SEQUENCE_EDITOR / GIT_EDITOR
    // 交给 POSIX shell 执行的，而 Windows 路径里的反斜杠在 shell 里是转义符 ——
    // `C:\Users\...\seq.sh` 会被解析成 `C:Users...seq.sh`（\U \A \1 全被吃掉）→
    // `command not found`，reword 直接失败（实报：修改提交注释报编辑器找不到）。
    // 换成 `C:/Users/.../seq.sh` 后 MSYS bash 能正常执行；POSIX 上本就是正斜杠，无副作用。
    const shellPath = (p: string) => p.split(path.sep).join('/');
    try {
      // commit.cleanup=whitespace：reword 写回时 git 默认 strip 会删掉以 # 开头的行
      const res = await this.exec(['-c', 'core.quotepath=false', '-c', 'commit.cleanup=whitespace', 'rebase', '-i', base], {
        timeoutMs: 120_000,
        env: { GIT_SEQUENCE_EDITOR: shellPath(seq), GIT_EDITOR: shellPath(msgScript) },
      });
      // 修改注释失败（工作区有未提交修改时需先提交或还原）
      if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.rewordFailedDirty') };
      // 已修改注释 {hash}
      return { ok: true, message: t('vcs.amendedHash', { hash: h.slice(0, 7) }) };
    } finally {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* 忽略清理失败 */
      }
    }
  }

  /** 已 hunk 级部分暂存的文件：提交弹窗据此显示「✂ 部分」，提交时跳过整文件 add（重开弹窗也不丢）。
   *  只认登记（见 stage-registry.ts）——从 index/工作区状态反推会误伤：
   *  「普通暂存 + 工作区后续修改」与「hunk 部分暂存」的 diff 状态完全同构。
   *  这里做一次自愈：登记的文件若在 index 里已无暂存（被 reset/drop 清掉了），就地移除，
   *  否则会跳过 add 导致 git 拒绝空提交、该文件从此无法提交。 */
  async stagedFiles(): Promise<string[]> {
    const tracked = hunkStagedOf(this.repo.root);
    if (tracked.length === 0) return [];
    const res = await this.exec(['-c', 'core.quotepath=false', 'diff', '--cached', '--name-only']);
    if (res.code !== 0) return tracked;
    const inIndex = new Set(res.stdout.split('\n').map((s) => s.trim()).filter(Boolean));
    const stale = tracked.filter((p) => !inIndex.has(p));
    if (stale.length) clearHunkStaged(this.repo.root, stale);
    return tracked.filter((p) => inIndex.has(p));
  }

  /** 读取文件的逐块差异（-U1：默认 -U3 会把相距较近的改动并成一块，-U1 分得更细且仍有 1 行上下文够 apply 用）。
   *  解析逻辑在 hunks.ts 的纯函数里，这里只负责取 diff 文本。 */
  async diffHunks(pathRel: string): Promise<ParsedDiff> {
    const res = await this.exec(['-c', 'core.quotepath=false', 'diff', '-U1', '--no-color', '--', pathRel], { decode: 'auto' });
    // 读取差异失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.readDiffFailed', { err: res.stderr.trim() }));
    return parseDiff(res.stdout);
  }

  /** 把选中的块应用到暂存区（hunk 级部分提交的基础）。
   *  patch 经 stdin 传入，避免长 diff 触发命令行长度限制；--whitespace=nowarn 避免空白警告刷屏。 */
  async stageHunks(pathRel: string, hunkIndices: number[], expectBlob?: string): Promise<VcsResult> {
    // 非 UTF-8 文本（GBK 等）暂不支持行级暂存：patch 要经"字符串拼接 → stdin 写回"往返，
    // 而 git apply 是拿 patch 里的字节与 index 里的原始字节比对——编码一旦对不上，
    // 轻则上下文对不上报错，重则（上下文恰好是纯 ASCII 的块）**静默把 UTF-8 内容写进 index**，
    // 提交后仓库里就是坏的，工作区还显示"已修改"。宁可明确拒绝，也不能写坏。
    try {
      if (detectTextEncoding(fs.readFileSync(path.resolve(this.repo.root, pathRel))) !== 'utf-8') {
        // 该文件不是 UTF-8 编码（如 GBK），行级暂存暂不支持——请整文件暂存，或用其它工具处理
        return { ok: false, message: t('vcs.stageNotUtf8') };
      }
    } catch {
      /* 读不到（已删除等）交给下面的 diff 逻辑去报错 */
    }
    const parsed = await this.diffHunks(pathRel);
    // 该文件没有可暂存的改动
    if (parsed.hunks.length === 0) return { ok: false, message: t('vcs.noStagedChanges') };
    // 弹窗打开后文件被外部改过：块的位置会错位，按旧索引暂存会暂存到界面上没显示过的块——直接拒绝
    if (expectBlob && blobOf(parsed.fileHeader) !== expectBlob) {
      // 文件在弹窗打开后已被改动，请关闭后重新打开再选
      return { ok: false, message: t('vcs.fileChangedAfterOpen') };
    }
    const picked = hunkIndices.filter((i) => i >= 0 && i < parsed.hunks.length);
    // 未选择任何改动
    if (picked.length === 0) return { ok: false, message: t('vcs.noHunksSelected') };
    const patch = buildPatch(parsed, picked);
    const res = await this.exec(['apply', '--cached', '--whitespace=nowarn', '-'], { stdinData: patch });
    // 暂存失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.stageFailed') };
    markHunkStaged(this.repo.root, pathRel); // 登记：提交时该文件要跳过整文件 add
    // 已暂存 {n} 处改动
    return { ok: true, message: t('vcs.stagedHunks', { n: picked.length }) };
  }

  /** 撤销最近一次提交（--soft 保留工作区修改，可重新勾选提交） */
  async resetSoft(): Promise<VcsResult> {
    const res = await this.exec(['reset', '--soft', 'HEAD~']);
    // 撤销提交失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.resetSoftFailed') };
    // 撤销后 index 里是那次提交的完整内容，不再代表「hunk 级部分暂存」——
    // 不清登记的话，「撤销 → 继续改 → 提交」会被误判成部分暂存而跳过 add，提交出旧内容（实测过）
    clearHunkStaged(this.repo.root);
    // 已撤销最近一次提交（改动回到暂存区，可重新提交）
    return { ok: true, message: t('vcs.resetSoftDone') };
  }

  /** git diff：工作区/暂存区，或版本间；可限定路径 */
  async diff(a?: string, b?: string, pathRel?: string): Promise<{ ok: boolean; output: string; error?: string }> {
    // -c core.quotepath=false：diff 头部路径行中文不做八进制转义
    const args = ['-c', 'core.quotepath=false', 'diff'];
    if (a && b) args.push(a, b);
    else if (a) args.push(a);
    if (pathRel) args.push('--', pathRel);
    const res = await this.exec(args, { timeoutMs: 120_000, decode: 'auto' });
    return {
      ok: res.code === 0,
      output: res.stdout,
      error: res.code !== 0 ? res.stderr.trim() : undefined,
    };
  }

  /** git show：单次提交完整内容（含 message + diff） */
  async show(rev: string, pathRel?: string): Promise<{ ok: boolean; output: string; error?: string }> {
    // -c core.quotepath=false：diff 头部路径行中文不做八进制转义
    // --first-parent -m：合并提交默认只输出 message、不带 diff（点文件会显示"无差异"）。
    // 这两个参数让它按"相对第一父"列出改动，与历史列表 changed 的口径一致；
    // 普通提交加与不加输出完全相同（实测 md5 一致）。
    const args = ['-c', 'core.quotepath=false', 'show', '--first-parent', '-m', rev];
    if (pathRel) args.push('--', pathRel);
    const res = await this.exec(args, { timeoutMs: 120_000, decode: 'auto' });
    return {
      ok: res.code === 0,
      output: res.stdout,
      error: res.code !== 0 ? res.stderr.trim() : undefined,
    };
  }

  /** git show HEAD:path：查看版本库内文件内容；未跟踪文件（不在 HEAD）回退直接读磁盘 */
  async cat(pathRel: string): Promise<{ ok: boolean; output: string; error?: string }> {
    const res = await this.exec(['show', `HEAD:${pathRel}`], { timeoutMs: 120_000, decode: 'auto' });
    if (res.code === 0) return { ok: true, output: res.stdout };
    // 未跟踪/新增文件不在 HEAD：直接读磁盘（存在才读）。
    // 双保险：readpath 解析后必须仍在仓库根内（path.join 会归一化 ..，../ 可出界读取任意文件）
    const abs = path.resolve(this.repo.root, pathRel);
    if (fs.existsSync(abs)) {
      let ok = false;
      try {
        const real = fs.realpathSync(abs);
        const r = path.relative(fs.realpathSync(this.repo.root), real);
        ok = r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
      } catch {
        ok = false;
      }
      if (ok) return { ok: true, output: decodeText(fs.readFileSync(abs)) };
    }
    return { ok: false, output: '', error: res.stderr.trim() };
  }

  /** 指定版本里改动过的文件（pathRel 限定路径）：下载「此版本的改动文件」用。
   *  参数口径与 log() 一致（--diff-merges=first-parent + --name-status），合并提交按第一父比较；
   *  name-status 的 R/C 行带相似度分数和两个路径，取最后一个（新路径）。 */
  async changedAtRevision(rev: string, pathRel?: string): Promise<{ action: string; path: string }[]> {
    const supports = await this.supportsDiffMerges();
    const buildArgs = (): string[] => {
      const args = ['-c', 'core.quotepath=false', 'log', '-1', '--name-status', '--format='];
      if (supports) args.push('--diff-merges=first-parent');
      args.push(rev);
      if (pathRel) args.push('--', pathRel);
      return args;
    };
    const parse = (stdout: string): { action: string; path: string }[] => {
      const out: { action: string; path: string }[] = [];
      for (const line of stdout.split(/\r?\n/)) {
        const m = line.match(/^([MADRCU])\d*\t(.+)$/);
        if (!m?.[1] || !m[2]) continue;
        const p = m[2].includes('\t') ? m[2].split('\t').pop()! : m[2];
        out.push({ action: m[1], path: p });
      }
      return out;
    };
    const res = await this.exec(buildArgs(), { timeoutMs: 120_000 });
    if (res.code !== 0) return [];
    const out = parse(res.stdout);
    if (out.length > 0 || supports) return out;
    // 旧 git（<2.30）：合并提交 log 不带文件，退回「第一父..该提交」再看一次
    const diffArgs = ['-c', 'core.quotepath=false', 'diff', '--name-status', `${rev}^1`, rev];
    if (pathRel) diffArgs.push('--', pathRel);
    const d = await this.exec(diffArgs, { timeoutMs: 120_000 });
    return d.code === 0 ? parse(d.stdout) : out;
  }

  /** 指定版本的文件原始字节（二进制安全）；该版本里不存在时 ok=false */
  async fileAtRevision(rev: string, pathRel: string): Promise<{ ok: boolean; buf?: Buffer; message?: string }> {
    const res = await this.exec(['show', `${rev}:${pathRel}`], { timeoutMs: 120_000, raw: true });
    return { ok: res.code === 0, buf: res.stdoutBuf, message: res.code !== 0 ? res.stderr.trim() : undefined };
  }

  /** git diff --cached：暂存区（可限定路径） */
  async diffStaged(pathRel?: string): Promise<{ ok: boolean; output: string; error?: string }> {
    const args = ['diff', '--cached'];
    if (pathRel) args.push('--', pathRel);
    const res = await this.exec(args, { timeoutMs: 120_000, decode: 'auto' });
    return {
      ok: res.code === 0,
      output: res.stdout,
      error: res.code !== 0 ? res.stderr.trim() : undefined,
    };
  }

  /** git add */
  async add(relPaths: string[]): Promise<VcsResult> {
    const res = await this.exec(['add', ...relPaths]);
    // git add 失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.gitAddFailed') };
    // 已暂存 {n} 项
    return { ok: true, message: t('vcs.stagedCount', { n: relPaths.length }) };
  }

  /** git add -A + commit */
  /** 提交失败的统一出口：**不解析报错文案**（git 报错随系统语言本地化，文案不可靠），
   *  改用 `git var GIT_AUTHOR_IDENT` 判定身份是否可用——它失败说明 author 身份取不到
   *  （user.name/email 各级配置与环境变量都没有），这正是 git 拒绝提交的原因；
   *  命中时带 code:NO_IDENTITY，前端据此弹「设置身份」窗而不是糊原始报错。 */
  private async commitFailed(stderr: string): Promise<VcsResult> {
    const ident = await this.exec(['var', 'GIT_AUTHOR_IDENT']);
    return {
      ok: false,
      message: stderr.trim() || t('vcs.gitCommitFailed'),
      code: ident.code === 0 ? undefined : 'NO_IDENTITY',
    };
  }

  async commit(relPaths: string[], msg: string, stagedOnly: string[] = []): Promise<VcsResult> {
    // 合并进行中（MERGE_HEAD 存在）：git 禁止部分提交（cannot do a partial commit during a merge）。
    // 冲突解决器 resolve 时已 add 好文件，这里忽略勾选、提交整个合并即可（部分提交在合并态无意义）
    const merging = await this.exec(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
    if (merging.code === 0) {
      const addAll = await this.exec(['add', '-A']);
      // 暂存失败: {err}
      if (addAll.code !== 0) return { ok: false, message: t('vcs.stageFailedErr', { err: addAll.stderr.trim() }) };
      const res = await this.exec(['commit', '-m', msg], { timeoutMs: 120_000 });
      // git commit 失败（身份未配置时带 code:NO_IDENTITY）
      if (res.code !== 0) return this.commitFailed(res.stderr);
      const m = res.stdout.match(/\[(\S+)\s+([0-9a-f]+)\]/);
      // 提交成功 {ref} {hash} / 提交成功
      return { ok: true, message: m ? t('vcs.commitOkRef', { ref: m[1] ?? '', hash: m[2]?.slice(0, 7) ?? '' }) : t('vcs.commitOk') };
    }
    if (relPaths.length) {
      // stagedOnly：已在 hunk 弹窗里部分暂存过的文件——跳过 add，否则会把未选中的块一并暂存，覆盖用户的选择
      const stagedSet = new Set(stagedOnly);
      // 一次拿状态，同时办两件事（省一次 git status）：
      //  ① 重命名：勾选里的新路径 → 把**原路径**也补进来（否则 `commit -- new` 只提交新增那半）
      //  ② 删除态：认出哪些路径在 index 里是 D
      let items: FileStatus[] = [];
      try {
        items = (await this.status()) as FileStatus[];
      } catch {
        /* 拿不到状态就按最小逻辑走（不补原路径、也不额外跳过）—— 宁可少补，别阻断提交 */
      }
      const withOrigins = new Set(relPaths);
      for (const it of items) {
        if (it.origPath && relPaths.includes(it.path)) withOrigins.add(it.origPath);
      }
      relPaths = [...withOrigins];
      // **删除态(D)的路径不能 add**：老代码假设"D 的文件磁盘一定不存在"（普通 rm 确实如此），
      // 但 `git rm --cached` 之后**文件仍在磁盘上** —— 那句 `add -A -- <它>` 会把删除**撤销**掉，
      // 随后 commit 无变更可提、git 报错：用户看到"git commit 失败"，而且"从版本库移除"被**静默撤销**
      // （用户实报，已实测复现）。删除态交给下面的 `commit -- <paths>` 直接提交其 index 记录。
      const deletedSet = new Set(items.filter((i) => i.code === 'D').map((i) => i.path));
      // 磁盘存在 + 非 hunk 暂存 + 非删除态 → add 暂存
      const exist = relPaths.filter((p) => !stagedSet.has(p) && !deletedSet.has(p) && fs.existsSync(path.join(this.repo.root, p)));
      if (exist.length) {
        const addRes = await this.exec(['add', '-A', '--', ...exist]);
        // 暂存失败: {err}
        if (addRes.code !== 0) return { ok: false, message: t('vcs.stageFailedErr', { err: addRes.stderr.trim() }) };
      }
      // 有 hunk 级部分暂存、**或有删除态(D)** 时，都必须走"不带 pathspec 的 commit"：
      // 见下面 647 行附近的说明 —— 带 pathspec 的 commit 不看 index、只看工作区，
      // 而 `rm --cached` 的文件工作区还在（内容和 HEAD 一样）→ 它会报"无文件要提交"（实测）。
      if (stagedSet.size > 0 || deletedSet.size > 0) {
        // 有 hunk 级部分暂存的文件时，**不能用 pathspec 形式的 commit**：
        // `git commit -- <paths>` 的语义是「忽略 index，直接记录这些路径工作区的内容」，
        // 会把用户在 hunk 弹窗里没勾选的块一并提交，index 里构造好的部分暂存形同虚设（已实测）。
        // 改为：把其余要提交的文件也 add 进 index（部分暂存的文件已就位），再不带路径提交。
        // **排除删除态**：对它们 add 会把"从版本库移除"撤销掉（它们要的是提交 index 里的删除记录）
        const toAdd = relPaths.filter((p) => !stagedSet.has(p) && !deletedSet.has(p));
        if (toAdd.length) {
          const addRes = await this.exec(['add', '-A', '--', ...toAdd]);
          // 暂存失败: {err}
          if (addRes.code !== 0) return { ok: false, message: t('vcs.stageFailedErr', { err: addRes.stderr.trim() }) };
        }
        // 不带路径的 commit 会提交 index 里的全部内容——把"不在本次勾选范围"的文件从 index 剔除
        // （用户在弹窗里取消了勾选、或之前手工暂存过的），否则会把它们一并提交。reset 只动 index，不碰工作区。
        const stagedNow = await this.stagedFiles();
        const drop = stagedNow.filter((p) => !relPaths.includes(p));
        if (drop.length) {
          // 尚无提交（unborn HEAD）时 reset HEAD 会报 "Not a valid object name HEAD"：
          // 此时"从 index 撤下"等价于 rm --cached（两者都只动 index，不碰工作区）
          const resetRes = (await this.hasHead())
            ? await this.exec(['reset', '-q', 'HEAD', '--', ...drop])
            : await this.exec(['rm', '--cached', '-r', '--quiet', ...drop]);
          // 暂存区清理失败: {err}
          if (resetRes.code !== 0) return { ok: false, message: t('vcs.stagedCleanupFailed', { err: resetRes.stderr.trim() }) };
          // 同步清登记：index 已被清空，登记若留着，该文件下次提交会跳过 add → git 拒绝空提交（死锁）
          clearHunkStaged(this.repo.root, drop);
        }
        const res = await this.exec(['commit', '-m', msg], { timeoutMs: 120_000 });
        // git commit 失败（身份未配置时带 code:NO_IDENTITY）
        if (res.code !== 0) return this.commitFailed(res.stderr);
        clearHunkStaged(this.repo.root, relPaths); // 已提交，登记失效
        const m = res.stdout.match(/\[(\S+)\s+([0-9a-f]+)\]/);
        // 提交成功 {ref} {hash} / 提交成功
        return { ok: true, message: m ? t('vcs.commitOkRef', { ref: m[1] ?? '', hash: m[2]?.slice(0, 7) ?? '' }) : t('vcs.commitOk') };
      }
      // 指定路径提交（注意：**这里没有删除态**的路径，有删除态的在上面那个分支就返回了）。
      // ⚠ 带 pathspec 的 commit **不看 index，而是"按工作区内容记录这些路径"** ——
      // 所以只有工作区真的和 HEAD 不同才提交得动。已删除(D)且文件仍在磁盘上的（`git rm --cached`），
      // 走这条路会误判成"无文件要提交、干净的工作区"（实测），必须用不带 pathspec 的 commit。
      const res = await this.exec(['commit', '-m', msg, '--', ...relPaths], { timeoutMs: 120_000 });
      // git commit 失败（身份未配置时带 code:NO_IDENTITY）
      if (res.code !== 0) return this.commitFailed(res.stderr);
      const m = res.stdout.match(/\[(\S+)\s+([0-9a-f]+)\]/);
      // 提交成功 {ref} {hash} / 提交成功
      return { ok: true, message: m ? t('vcs.commitOkRef', { ref: m[1] ?? '', hash: m[2]?.slice(0, 7) ?? '' }) : t('vcs.commitOk') };
    }
    // 未指定路径：全部暂存并提交
    const addRes = await this.exec(['add', '-A']);
    // 暂存失败: {err}
    if (addRes.code !== 0) return { ok: false, message: t('vcs.stageFailedErr', { err: addRes.stderr.trim() }) };
    const res = await this.exec(['commit', '-m', msg], { timeoutMs: 120_000 });
    // git commit 失败（身份未配置时带 code:NO_IDENTITY）
    if (res.code !== 0) return this.commitFailed(res.stderr);
    const m = res.stdout.match(/\[(\S+)\s+([0-9a-f]+)\]/);
    // 提交成功 {ref} {hash} / 提交成功
    return { ok: true, message: m ? t('vcs.commitOkRef', { ref: m[1] ?? '', hash: m[2]?.slice(0, 7) ?? '' }) : t('vcs.commitOk') };
  }

  /** 解析“本地未提交修改会被覆盖”类 git 报错（拉取 / 合并共用）：
   *  命中返回被挡下的文件列表（可能为空，解析不到时给无清单文案），不是这类错误返回 null。
   *  原始报错是 `error: Your local changes to the following files would be overwritten by merge:`
   *  （中文 locale：`错误：...本地修改将被合并操作覆盖`），后面缩进列出文件。 */
  private parseLocalChangesBlocked(err: string): string[] | null {
    // i18n-ignore: 解析 git merge/pull 的中英文报错（本地改动会被覆盖）
    if (!/本地修改将被合并操作覆盖|local changes to the following files would be overwritten/i.test(err)) return null;
    return [...err.matchAll(/^\s+(\S.*)$/gm)]
      .map((m) => m[1]!.trim())
      .filter((s) => !/^(请|Please)/.test(s)); // i18n-ignore: 滤掉 git 的中文提示行
  }

  /** 拉取：git pull + 进度通道（chan = `pull:<仓库根/目录>`）。
   *  开工前异步预扫描「这次会下哪些文件」（仅 GitHub 远端，见 scanUpdateManifest），
   *  清单到了就挂到进度通道——扫描与 pull 并行，不挡下载。
   *
   *  外层还负责"远程缓存失效"：结束（成功/失败/取消都一样）必须再失效一次。
   *  pull 内含 fetch，origin/* 可能在 pull 执行期间前移；只在开始时失效的话，**pull 进行中**
   *  发起的那次 preflight 会用前移前的 refs 算出旧 behind，并在 pull 结束后写回缓存，
   *  把刚失效的缓存又撑起来 60s（用户实报"拉取完成、横条和 ⬇55 还不消失"）。 */
  async pull(signal?: AbortSignal, chan = 'pull'): ReturnType<GitVcs['runPull']> {
    this.pullChannel = chan;
    // 从这一刻起，本仓库的后台远程检查不再发起 fetch（见 remoteCheckCompute）：
    // 它下的正是 pull 还没写完的那批对象，会和 pull 抢带宽、超时被杀还留 tmp_pack
    const pullKey = pullKeyOf(this.repo.root);
    pullingRepos.add(pullKey);
    // 预扫描有自己的中止：拉取结束/取消后不再挂清单（避免晚到的清单安到下一次同名拉取上）
    const scanCtl = new AbortController();
    const onAbort = () => scanCtl.abort();
    if (signal?.aborted) scanCtl.abort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    void this.scanUpdateManifest(scanCtl.signal)
      .then((m) => {
        if (m) progressAttachManifest(chan, m);
      })
      .catch(() => {
        /* 预扫描失败只影响清单，不影响拉取本身 */
      });
    try {
      return await this.runPull(signal);
    } finally {
      scanCtl.abort();
      signal?.removeEventListener('abort', onAbort);
      progressClearManifest(chan);
      this.pullChannel = '';
      pullingRepos.delete(pullKey);
      this.invalidatePreflight();
    }
  }

  /** 预扫描「这次更新会下载哪些文件」：只有 GitHub 远端能做（tree API 一次拿全树的 path/sha/size）。
   *  远端提交已在本地（例如刚“获取远程”过）时直接跳过——这次拉取只剩合并，没有下载内容，
   *  不值得再花约 141 KB 去查树。任何一步失败都返回 null：预扫描不能让拉取变慢或变失败。 */
  private async scanUpdateManifest(signal: AbortSignal): Promise<UpdateManifest | null> {
    try {
      const gh = parseGithub(await this.originUrl());
      if (!gh) return null;
      // 上游分支（origin/main）。没有上游时 pull 会走 “pull origin <当前分支>” 兜底，
      // 这里不猜分支——猜错会把别的分支的清单安到这次更新上。
      const up = await this.exec(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], { timeoutMs: 5_000, signal });
      const upstream = up.stdout.trim(); // 形如 origin/main
      const slash = upstream.indexOf('/');
      if (up.code !== 0 || slash <= 0) return null;
      const remoteName = upstream.slice(0, slash);
      const branch = upstream.slice(slash + 1);
      // originUrl() 只读 origin：上游是别的 remote 时，不能拿 origin 的 owner/repo 去查树
      if (remoteName !== 'origin') return null;
      // 远端当前提交
      const ls = await this.exec(['ls-remote', 'origin', `refs/heads/${branch}`], { timeoutMs: 15_000, signal });
      const sha = ls.stdout.trim().split(/\s+/)[0] ?? '';
      if (ls.code !== 0 || !/^[0-9a-f]{40}$/i.test(sha)) return null;
      // 远端提交已在本地：这次拉取只剩合并，没有要下载的对象
      if ((await this.exec(['cat-file', '-e', `${sha}^{commit}`], { timeoutMs: 5_000, signal })).code === 0) return null;
      // 本地树（-z：路径原样输出，中文/空格不受转义影响）与远端树比对
      const local = await this.exec(['-c', 'core.quotepath=false', 'ls-tree', '-r', '-l', '-z', 'HEAD'], { timeoutMs: 30_000, signal });
      if (local.code !== 0) return null;
      const remote = await fetchGithubTree(gh.owner, gh.repo, sha, loadConfig().git?.password ?? '', signal);
      if (!remote) return null;
      return buildUpdateManifest(parseLsTreeOutput(local.stdout), remote);
    } catch {
      return null;
    }
  }

  /** git pull 的实现体（缓存失效由 pull 包裹，见上） */
  private async runPull(
    signal?: AbortSignal
  ): Promise<VcsResult & { files?: { path: string; status: string; code: string }[]; authType?: 'github' | 'server' | 'ssh' }> {
    // 无远程（孤仓库）：git pull 只会报原始 fatal，换成友好提示（不执行命令）
    const remotes = await this.remoteList();
    // 此仓库未配置远程（origin），无法拉取更新。
    if (remotes.length === 0) return { ok: false, message: t('vcs.noRemotePull') };
    // pull 内含 fetch：即便合并失败/取消，origin/* 引用也可能已前移——先作废旧缓存，
    // 保证"拉取成功后立即重查"一定拿到新值（顶栏横条 / 侧栏 ⬇ 角标才能立刻消失）
    this.invalidatePreflight();
    // -c core.quotepath=false：更新输出的中文文件名不做八进制转义
    const pullOnce = (env?: Record<string, string>) =>
      this.exec(['-c', 'core.quotepath=false', 'pull'], { timeoutMs: 600_000, signal, env }).then(async (r) => {
        // 当前分支无上游跟踪信息（git pull 不知道拉哪个远程分支）：
        // 自动用 git pull origin <当前分支> 重试，无需用户手动设置 upstream
        if (r.code !== 0 && !r.aborted && /没有跟踪信息|no tracking information/i.test(r.stderr)) { // i18n-ignore: 解析 git pull 的中英文报错
          const branch = (await this.exec(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
          if (branch && branch !== 'HEAD') {
            return this.exec(['-c', 'core.quotepath=false', 'pull', 'origin', branch], { timeoutMs: 600_000, signal, env });
          }
        }
        return r;
      });
    let res = await pullOnce();
    // 更新已取消
    if (res.aborted) return { ok: false, message: t('vcs.updateCancelled') };
    // 认证失败：用已保存的凭据（GIT_ASKPASS）自动重试一次——与 push / fetchRemote 同一套机制。
    // 没有这段时 pull 永远带不上设置里存的 Token：https 远程只会报
    // "could not read Username ... terminal prompts disabled"（用户实报：推送正常、更新必失败）
    let authFailed = res.code !== 0 && isGitAuthError(res.stderr + res.stdout);
    const cred = gitAuthFor(this.repo.root);
    if (authFailed && cred?.username && cred?.password) {
      const ask = createAskPass(cred);
      try {
        res = await pullOnce({ GIT_ASKPASS: ask.path });
      } finally {
        ask.cleanup();
      }
      // 更新已取消
      if (res.aborted) return { ok: false, message: t('vcs.updateCancelled') };
      // 按**重试这次**的结果重新判定：凭据过期/无权访问时仍算认证失败，要引导用户去改
      authFailed = res.code !== 0 && isGitAuthError(res.stderr + res.stdout);
    }
    if (res.code !== 0) {
      if (!authFailed) {
        // 本地未提交修改会被远程更新覆盖：git 拒绝合并。别把原始英文报错直接抛给用户，
        // 指明是哪几个文件、并给出“提交或 Stash”的出路（否则用户常以为只能先提交）
        const blockedFiles = this.parseLocalChangesBlocked(res.stderr);
        if (blockedFiles) {
          const list = blockedFiles.slice(0, 5).join(t('vcs.pathListSep'));
          // 这些文件你有未提交的改动，更新会覆盖它们，请先提交或用顶栏 Stash 贮藏后再更新：{list}
          return {
            ok: false,
            message: list ? t('vcs.pullLocalChangesBlocked', { list }) : t('vcs.pullLocalChangesBlockedNoList'),
          };
        }
        // git pull 失败
        return { ok: false, message: res.stderr.trim() || t('vcs.gitPullFailed') };
      }
      // 认证失败不再把英文 fatal 直接糊给用户：给出去哪儿改的提示，原始报错附在括号里便于分辨
      // （Token 过期 / 无该仓库权限 / 私有仓库未配凭据）
      const raw =
        sshPermissionLine(res.stderr + res.stdout) ||
        res.stderr.trim().split('\n')[0]?.trim() ||
        '';
      return {
        ok: false,
        message: raw ? t('vcs.gitAuthNeedCred', { err: raw }) : t('vcs.gitAuthNeedCredNoDetail'),
        code: 'AUTH',
        authType: authTypeOf(await this.remote()),
        sshRewrite: sshRewriteOf((await this.remote()) ?? '') ?? undefined,
        sshIdentityMismatch: parseSshPermissionDenied(res.stderr + res.stdout) ?? undefined,
      };
    }
    const out = res.stdout.trim();
    // 无更新：git 输出 "Already up to date." 等（中英文），提示当前分支 + 短 hash
    if (/up to date|up-to-date|已经是最新|已是最新/i.test(out)) { // i18n-ignore: 解析 git pull 的中英文输出
      const branch = (await this.exec(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
      const short = (await this.exec(['rev-parse', '--short', 'HEAD'])).stdout.trim();
      // 已是最新（分支 {branch} @ {hash}）
      return { ok: true, message: t('vcs.pullLatestBranch', { branch, hash: short }) };
    }
    // 有更新：解析 diffstat 文件列表（" file.txt | 2 +-"；重命名 " a => b | n ++--" 取目标路径）
    const files: { path: string; status: string; code: string }[] = [];
    for (const line of out.split('\n')) {
      const m = line.match(/^\s+(\S.*?)\s*\|/);
      if (!m || !m[1]) continue;
      const raw = m[1].trim();
      if (raw.startsWith('mode change')) continue;
      files.push({ path: raw.includes('=>') ? raw.split('=>').pop()!.trim() : raw, status: 'updated', code: 'U' });
    }
    // 更新了 {n} 个文件 / 更新完成
    const msg = files.length > 0 ? t('vcs.updatedFiles', { n: files.length }) : out.split('\n').slice(0, 2).join('; ') || t('vcs.updateDone');
    return { ok: true, message: msg, files: files.length ? files : undefined };
  }

  /** 恢复缺失文件（磁盘删除但版本库还在的 " D" 工作区删除 → checkout 拉回），返回恢复的文件列表 */
  async restoreMissing(): Promise<string[]> {
    const st = await this.status();
    const missing = st
      .filter((f) => f.porcelain && f.porcelain[0] === ' ' && f.porcelain[1] === 'D')
      .map((f) => f.path);
    if (missing.length) {
      await this.exec(['checkout', '--', ...missing]);
    }
    return missing;
  }

  /** git checkout HEAD -- path（暂存区+工作区一起还原到本地提交版本；git 2.20 无 restore）
   *  注意与 restoreMissing 的 checkout -- 区分：那是恢复缺失文件，不能动 */
  /** 还原：staged/工作区统一覆盖。A（未提交新增，HEAD 无此路径）→ git rm --cached 撤销暂存（磁盘保留变 ?）；
   *  其余 → checkout HEAD -- 覆盖工作区+暂存区（staged 修改也一并还原） */
  /** HEAD 是否已指向某个提交（**仓库尚无任何提交时为 false**）。unborn HEAD 下 `ls-tree HEAD`
   *  等命令会直接报 "Not a valid object name HEAD"，调用方据此绕开（用户实报：新仓库里右键
   *  「取消添加」弹出这句原始报错）。 */
  private async hasHead(): Promise<boolean> {
    return (await this.exec(['rev-parse', '--verify', '--quiet', 'HEAD'])).code === 0;
  }

  async revert(relPaths: string[]): Promise<VcsResult> {
    // 尚无提交时各路径必然不在 HEAD 里，跳过 ls-tree HEAD（它会直接报 "Not a valid object name HEAD"，
    // 原来把这个原始报错当失败抛给了用户）——一律按"新添加的文件"走取消添加
    const head = await this.hasHead();
    for (const p of relPaths) {
      let inHead = '';
      if (head) {
        const lt = await this.exec(['ls-tree', 'HEAD', '--', p]);
        // git 还原失败
        if (lt.code !== 0) return { ok: false, message: lt.stderr.trim() || t('vcs.gitRevertFailed') };
        inHead = lt.stdout.trim();
      }
      const r = inHead
        ? await this.exec(['checkout', 'HEAD', '--', p])
        : await this.exec(['rm', '--cached', '-r', '--quiet', p]);
      // git 还原失败
      if (r.code !== 0) return { ok: false, message: r.stderr.trim() || t('vcs.gitRevertFailed') };
    }
    // 已还原 {n} 项
    return { ok: true, message: t('vcs.revertedCount', { n: relPaths.length }) };
  }

  /** git rm；未跟踪文件（git rm 不支持）直接删除磁盘 */
  async remove(relPaths: string[]): Promise<VcsResult> {
    const res = await this.exec(['rm', '-r', '--quiet', ...relPaths]);
    if (res.code !== 0) {
      // git rm 失败：未跟踪文件改为磁盘删除
      const failed: string[] = [];
      for (const p of relPaths) {
        const abs = path.join(this.repo.root, p);
        try {
          if (fs.existsSync(abs)) fs.rmSync(abs, { recursive: true, force: true });
        } catch {
          failed.push(p);
        }
      }
      if (failed.length === 0 && fs.existsSync(path.join(this.repo.root, relPaths[0] ?? '')) === false) {
        // 已删除 {n} 项
        return { ok: true, message: t('vcs.deletedCount', { n: relPaths.length }) };
      }
      // git rm 失败
      return { ok: false, message: res.stderr.trim() || t('vcs.gitRmFailed') };
    }
    // 已删除 {n} 项
    return { ok: true, message: t('vcs.deletedCount', { n: relPaths.length }) };
  }

  /** 仅从版本库移除（git rm --cached）：磁盘文件保留,变为未版本化 ?（与"删除"硬删磁盘不同） */
  async removeKeep(relPaths: string[]): Promise<VcsResult> {
    const res = await this.exec(['rm', '--cached', '-r', '--quiet', ...relPaths]);
    // 从版本库移除失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.removeKeepFailed') };
    // 已从版本库移除 {n} 项（本地文件保留，状态变为 ? 未版本化）
    return { ok: true, message: t('vcs.removeKeepRemoved', { n: relPaths.length }) };
  }

  /** 还原前预检：目标版本 vs 当前工作区（只读，不改文件）。
   *  文件给行数，目录给文件数；same=true 时界面直接拦下无意义的还原。 */
  async restorePreview(relPath: string, rev: string): Promise<VcsResult & { preview?: RestorePreview }> {
    // 路径类型：工作区存在就看磁盘；工作区缺失（如文件被删）看目标版本里的对象类型
    let kind: 'file' | 'dir' = 'file';
    try {
      kind = fs.statSync(path.join(this.repo.root, relPath)).isDirectory() ? 'dir' : 'file';
    } catch {
      const probe = await this.exec(['cat-file', '-t', `${rev}:${relPath}`]);
      if (probe.code === 0) kind = probe.stdout.trim() === 'tree' ? 'dir' : 'file';
    }
    if (kind === 'dir') {
      const r = await this.exec([
        '-c', 'core.quotepath=false', 'diff', '--name-status', '--no-renames', rev, '--', relPath,
      ]);
      if (r.code !== 0) return { ok: false, message: r.stderr.trim() || t('vcs.restoreRevFailed') };
      const files = { modify: 0, restore: 0, remove: 0 };
      for (const line of r.stdout.split('\n')) {
        const status = line.split('\t')[0]?.trim()[0];
        if (!status) continue;
        // diff REV → 工作区：A=工作区多出来的（还原要删）、D=工作区缺的（还原要找回）
        if (status === 'M' || status === 'T') files.modify++;
        else if (status === 'A') files.remove++;
        else if (status === 'D') files.restore++;
      }
      const same = files.modify + files.restore + files.remove === 0;
      return { ok: true, message: '', preview: { kind, same, files } };
    }
    const missing = !fs.existsSync(path.join(this.repo.root, relPath));
    const r = await this.exec(['-c', 'core.quotepath=false', 'diff', '--numstat', '--no-renames', rev, '--', relPath]);
    if (r.code !== 0) return { ok: false, message: r.stderr.trim() || t('vcs.restoreRevFailed') };
    const rows = r.stdout.split('\n').filter(Boolean);
    if (rows.length === 0) return { ok: true, message: '', preview: { kind, same: true, missing, added: 0, removed: 0 } };
    let binary = false;
    let addedInWorktree = 0; // numstat 第 1 列：工作区有、REV 没有
    let removedInWorktree = 0; // 第 2 列：REV 有、工作区没有
    for (const row of rows) {
      const [a, d] = row.split('\t');
      if (a === '-' || d === '-') {
        binary = true; // 二进制：numstat 输出 - -
        continue;
      }
      addedInWorktree += Number(a) || 0;
      removedInWorktree += Number(d) || 0;
    }
    // 方向翻过来：还原会新增的行 = REV 有而工作区没有的行（diff 的删除行）
    return {
      ok: true,
      message: '',
      preview: { kind, same: false, missing, binary, added: removedInWorktree, removed: addedInWorktree },
    };
  }

  /** 还原到指定历史版本（任意提交；结果=工作区修改，可提交）：
   *  - 文件：git checkout REV -- path
   *  - 目录：checkout 之后还要删掉「REV 之后新增的文件」——checkout 只恢复 REV 里存在的路径，
   *    不删多出来的，漏了这一步目录就不是那个版本的样子了 */
  async restoreToRev(relPath: string, rev: string): Promise<VcsResult> {
    const r = await this.exec(['checkout', rev, '--', relPath]);
    // 还原到指定版本失败
    if (r.code !== 0) return { ok: false, message: r.stderr.trim() || t('vcs.restoreRevFailed') };
    let isDir = false;
    try {
      isDir = fs.statSync(path.join(this.repo.root, relPath)).isDirectory();
    } catch {
      isDir = false; // 文件被还原成缺失状态（REV 里没有它）→ 没有目录要清理
    }
    if (isDir) {
      // REV..HEAD 之间新增（A）的路径 = 当前目录里多出来、那个版本没有的东西。
      // --no-renames：重命名拆成 D 旧名 + A 新名，新名会被删、旧名由 checkout 恢复，回滚才完整。
      const df = await this.exec([
        '-c', 'core.quotepath=false', 'diff', '--name-only', '--no-renames', '--diff-filter=A', rev, 'HEAD', '--', relPath,
      ]);
      if (df.code === 0) {
        for (const p of df.stdout.split('\n').map((l) => l.trim()).filter(Boolean)) {
          try {
            fs.rmSync(path.join(this.repo.root, p), { force: true });
          } catch {
            /* 单个文件删不掉不阻断其余还原：状态里仍会显示 D，交用户处理 */
          }
        }
      }
      // 已将 {path} 整个目录还原到 {rev} 版本（工作区修改，可提交）
      return { ok: true, message: t('vcs.restoredDirToRev', { path: relPath, rev: rev.slice(0, 7) }) };
    }
    // 已将 {path} 还原到 {rev} 版本（工作区修改，可提交）
    return { ok: true, message: t('vcs.restoredToRev', { path: relPath, rev: rev.slice(0, 7) }) };
  }

  /** git mv：本地重命名/移动（文件即改磁盘+暂存，提交后生效）；未跟踪文件 git 不支持返回失败 */
  async move(from: string, to: string): Promise<VcsResult> {
    const res = await this.exec(['mv', from, to]);
    // git mv 失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.gitMvFailed') };
    // 已重命名 {from} → {to}（提交后生效）
    return { ok: true, message: t('vcs.moved', { from, to }) };
  }

  /** git push：认证失败时用保存的凭据(GIT_ASKPASS)自动重试；仍失败返回 authType 供前端引导认证 */
  async push(signal?: AbortSignal): Promise<VcsResult & { authType?: 'github' | 'server' | 'ssh' }> {
    // 无远程（孤仓库）：git push 只会报原始 fatal，换成友好提示（不执行命令）
    const remotes = await this.remoteList();
    // 此仓库未配置远程（origin），无法推送。
    if (remotes.length === 0) return { ok: false, message: t('vcs.noRemotePush') };
    const cred = gitAuthFor(this.repo.root);
    let res = await this.exec(['push'], { timeoutMs: 600_000, signal });
    // 推送已取消（code=ABORTED：前端据此区分"用户主动取消"与"失败"，取消不走 Fork 引导等后续判断）
    if (res.aborted) return { ok: false, message: t('vcs.pushCancelled'), code: 'ABORTED' };
    // 超时被杀：stderr 里只有进度行，不单独提示的话用户只会看到一串 Counting objects
    if (res.timedOut) return { ok: false, message: t('vcs.pushTimeout'), code: 'TIMEOUT' };
    // 推送成功
    if (res.code === 0) return { ok: true, message: t('vcs.pushOk') };
    // 无上游分支：自动 git push -u origin <当前分支>（-u 建立上游跟踪，角标才能正确归零；与 pull 的无上游自动重试一致）
    if (/没有对应的上游分支|no upstream branch|no tracking information/i.test(res.stderr)) { // i18n-ignore: 解析 git push 的中英文报错
      const branch = await this.branch();
      if (branch && branch !== 'HEAD') {
        const r2 = await this.exec(['push', '-u', 'origin', branch], { timeoutMs: 600_000, signal });
        // 推送已取消（同上：ABORTED 标识）
        if (r2.aborted) return { ok: false, message: t('vcs.pushCancelled'), code: 'ABORTED' };
        if (r2.timedOut) return { ok: false, message: t('vcs.pushTimeout'), code: 'TIMEOUT' };
        // 推送成功
        if (r2.code === 0) return { ok: true, message: t('vcs.pushOk') };
        res = r2;
      }
    }
    const errText = res.stderr + res.stdout;
    const isAuthError = isGitAuthError(errText);
    if (isAuthError && cred?.username && cred?.password) {
      // 已有保存的凭据 → 用 GIT_ASKPASS 重试一次。
      // 注意重试必须同样带 -u origin <分支>：无上游分支时无 -u 的 push 会再次报"没有上游分支",
      // 其文案被误当认证错误弹给用户（修复:重试与 -u 自动重试同构）
      const ask = createAskPass(cred);
      const branch2 = await this.branch();
      const retry = await this.exec(
        branch2 && branch2 !== 'HEAD' ? ['push', '-u', 'origin', branch2] : ['push'],
        { timeoutMs: 600_000, signal, env: { GIT_ASKPASS: ask.path } }
      );
      ask.cleanup();
      // 推送已取消（同上：ABORTED 标识）
      if (retry.aborted) return { ok: false, message: t('vcs.pushCancelled'), code: 'ABORTED' };
      if (retry.timedOut) return { ok: false, message: t('vcs.pushTimeout'), code: 'TIMEOUT' };
      // 推送成功
      if (retry.code === 0) return { ok: true, message: t('vcs.pushOk') };
      // 重试仍失败：按**重试这次**的错误重新分类——不加这一步的话，网络故障（连接超时/失败）与
      // 403 无写权限都会被无条件当成"认证失败"弹认证窗误导用户（实测：推他人仓库/断网都弹了认证窗）。
      // 非认证类失败（网络/403）不带 authType，交给上层显示原报错或走 Fork 引导
      const retryErr = retry.stderr + retry.stdout;
      const retryAuth = isGitAuthError(retryErr);
      // git push 失败
      return {
        ok: false,
        message: cleanGitError(retryErr) || t('vcs.gitPushFailed'),
        authType: retryAuth ? authTypeOf(await this.remote()) : undefined,
        code: retryAuth ? 'AUTH' : undefined,
        sshRewrite: retryAuth ? (sshRewriteOf((await this.remote()) ?? '') ?? undefined) : undefined,
        sshIdentityMismatch: retryAuth ? (parseSshPermissionDenied(retryErr) ?? undefined) : undefined,
      };
    }
    return {
      ok: false,
      // git push 失败
      message: cleanGitError(res.stderr + res.stdout) || t('vcs.gitPushFailed'),
      authType: isAuthError ? authTypeOf(await this.remote()) : undefined,
      code: isAuthError ? 'AUTH' : undefined,
      sshRewrite: isAuthError ? (sshRewriteOf((await this.remote()) ?? '') ?? undefined) : undefined,
      sshIdentityMismatch: isAuthError ? (parseSshPermissionDenied(res.stderr + res.stdout) ?? undefined) : undefined,
    };
  }

  /** git ls-tree：版本库内容浏览（HEAD） */
  async ls(dir: string): Promise<{ name: string; isDir: boolean }[]> {
    // 目录参数需带尾部 /（ls-tree HEAD -- src 输出的是 src 自身，src/ 才是其内容）
    const target = dir ? `${dir.replace(/\/$/, '')}/` : '.';
    // -c core.quotepath=false：中文文件名不做八进制转义
    const res = await this.exec(['-c', 'core.quotepath=false', 'ls-tree', 'HEAD', '--', target]);
    // git ls-tree 失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.gitLsTreeFailed', { err: res.stderr.trim() }));
    const out: { name: string; isDir: boolean }[] = [];
    const prefix = dir ? `${dir.replace(/\/$/, '')}/` : '';
    for (const line of res.stdout.split('\n')) {
      const m = line.match(/^\d+\s+(\w+)\s+[0-9a-f]+\t(.+)$/);
      if (!m) continue;
      let name = m[2]!;
      if (name === '.') continue;
      // ls-tree 输出带目录前缀，剥离后才是显示名
      if (prefix && name.startsWith(prefix)) name = name.slice(prefix.length);
      out.push({ name, isDir: m[1] === 'tree' });
    }
    return out;
  }

  // ============ 分支管理 ============

  /** 分支列表（本地+远程），current 为当前分支名。
   *  本地分支附带上游跟踪信息（ahead/behind/upstream）——分支管理的 ↑N/↓N 徽标与快进更新用。 */
  async branchList(): Promise<{
    current: string;
    branches: {
      name: string;
      remote: boolean;
      ahead?: number;
      behind?: number;
      upstream?: string;
      createdAt?: string;
      lastCommitAt?: string;
      lastCommitBy?: string;
      lastCommitRef?: string;
    }[];
  }> {
    const cur = await this.branch();
    const res = await this.exec(['branch', '-a']);
    // git branch 失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.gitBranchFailed', { err: res.stderr.trim() }));
    // 上游跟踪：%(upstream:track) 形如 [ahead 1, behind 3] / [ahead 1] / [behind 3] / [gone]
    // （gone = 上游分支已被删除，此时领先/落后没有意义，按"无上游"处理、不显示徽标）
    // 单独用 for-each-ref 而不是解析 branch -vv：后者列宽/中英文对齐不稳定，机器解析容易错位
    // 同一次请求顺带取最近提交时间/作者/短 sha（悬浮提示用），避免每个分支再跑一条 log
    const trackRes = await this.exec([
      '-c', 'core.quotepath=false', 'for-each-ref',
      '--format=%(refname:short)%00%(upstream:short)%00%(upstream:track)%00%(objectname:short)%00%(committerdate:iso-strict)%00%(committername)',
      'refs/heads', 'refs/remotes',
    ]);
    const tracks = new Map<string, { ahead: number; behind: number; upstream: string }>();
    const commitInfo = new Map<string, { ref: string; at: string; by: string }>();
    if (trackRes.code === 0) {
      for (const line of trackRes.stdout.split('\n')) {
        if (!line) continue;
        const [name, upstream, state = '', sha = '', date = '', author = ''] = line.split('\0');
        if (!name) continue;
        if (date) commitInfo.set(name, { ref: sha, at: date, by: author });
        // 无上游 / 上游已删除：不提供领先落后信息
        if (!upstream || state.includes('gone')) continue;
        const a = /ahead (\d+)/.exec(state);
        const b = /behind (\d+)/.exec(state);
        tracks.set(name, { ahead: a ? Number(a[1]) : 0, behind: b ? Number(b[1]) : 0, upstream });
      }
    }
    const branches: {
      name: string;
      remote: boolean;
      ahead?: number;
      behind?: number;
      upstream?: string;
      createdAt?: string;
      lastCommitAt?: string;
      lastCommitBy?: string;
      lastCommitRef?: string;
    }[] = [];
    for (const line of res.stdout.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      // "* master" 当前分支（去星号）；"remotes/origin/xxx" 远程
      if (trimmed.startsWith('remotes/')) {
        // 过滤符号引用（remotes/origin/HEAD -> origin/main）：非真实分支，checkout 会失败
        if (trimmed.includes(' -> ')) continue;
        const name = trimmed.replace(/^remotes\//, '');
        const info = commitInfo.get(name);
        branches.push({
          name,
          remote: true,
          lastCommitAt: info?.at,
          lastCommitBy: info?.by || undefined,
          lastCommitRef: info?.ref || undefined,
        });
      } else if (trimmed !== 'HEAD') {
        const name = trimmed.replace(/^\*\s*/, '');
        if (!name) continue;
        const tr = tracks.get(name);
        const info = commitInfo.get(name);
        branches.push({
          name,
          remote: false,
          ...(tr ?? {}),
          lastCommitAt: info?.at,
          lastCommitBy: info?.by || undefined,
          lastCommitRef: info?.ref || undefined,
        });
      }
    }
    // 分支创建时间：git 不记录创建事件，取该分支 reflog 的最早一条（clone 来的分支只能追溯
    // 到 clone 时刻）。只查本地分支；远程分支没有有意义的创建时间。
    await mapLimit(
      branches.filter((b) => !b.remote),
      8,
      async (b) => {
        const r = await this.exec(['reflog', 'show', '--date=iso-strict', '--format=%cd', `refs/heads/${b.name}`]);
        if (r.code !== 0) return;
        const lines = r.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
        const oldest = lines[lines.length - 1]; // reflog 最新在前
        if (oldest) b.createdAt = oldest;
      },
    );
    return { current: cur, branches };
  }

  /** 创建分支：git branch <名> [基点]。基点缺省=当前 HEAD（现状行为）；传主干名则从主干创建——
   * 从非主干分支开新分支会包含该分支已提交的改动，基于主干可避开（前端确认弹窗引导） */
  // message 仅 svn 使用（复制/删除会立即提交到服务器，需要 log message）；git 建分支不产生提交
  async branchCreate(name: string, base?: string, signal?: AbortSignal, _message?: string): Promise<VcsResult> {
    const res = await this.exec(['branch', name, ...(base ? [base] : [])], { signal });
    // 创建分支失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.createBranchFailed') };
    // 已创建分支 {name}（基于 {base}） / 已创建分支 {name}
    return { ok: true, message: base ? t('vcs.createBranchWithBase', { name, base }) : t('vcs.branchCreated', { name }) };
  }

  /** 推送指定分支到远程（分支管理"推送到远程"）：无上游自动 git push -u origin <名字>；认证失败按保存凭据(GIT_ASKPASS)重试 */
  /** push 类操作通用：认证失败时用保存的凭据(GIT_ASKPASS)自动重试；仍失败返回 authType 供前端引导认证 */
  private async pushWithAuth(args: string[], okMsg: string, signal?: AbortSignal): Promise<VcsResult & { authType?: 'github' | 'server' | 'ssh' }> {
    const cred = gitAuthFor(this.repo.root);
    const res = await this.exec(args, { timeoutMs: 600_000, signal });
    // 推送已取消
    if (res.aborted) return { ok: false, message: t('vcs.pushCancelled') };
    if (res.code === 0) return { ok: true, message: okMsg };
    const errText = res.stderr + res.stdout;
    const isAuthError = isGitAuthError(errText);
    if (isAuthError && cred?.username && cred?.password) {
      const ask = createAskPass(cred);
      const retry = await this.exec(args, { timeoutMs: 600_000, signal, env: { GIT_ASKPASS: ask.path } });
      ask.cleanup();
      // 推送已取消
      if (retry.aborted) return { ok: false, message: t('vcs.pushCancelled') };
      if (retry.code === 0) return { ok: true, message: okMsg };
      // git push 失败
      return {
        ok: false,
        message: cleanGitError(retry.stderr + retry.stdout) || t('vcs.gitPushFailed'),
        authType: authTypeOf(await this.remote()),
        code: 'AUTH',
        sshRewrite: sshRewriteOf((await this.remote()) ?? '') ?? undefined,
        sshIdentityMismatch: parseSshPermissionDenied(retry.stderr + retry.stdout) ?? undefined,
      };
    }
    return {
      ok: false,
      // git push 失败
      message: cleanGitError(res.stderr + res.stdout) || t('vcs.gitPushFailed'),
      authType: isAuthError ? authTypeOf(await this.remote()) : undefined,
      code: isAuthError ? 'AUTH' : undefined,
      sshRewrite: isAuthError ? (sshRewriteOf((await this.remote()) ?? '') ?? undefined) : undefined,
      sshIdentityMismatch: isAuthError ? (parseSshPermissionDenied(res.stderr + res.stdout) ?? undefined) : undefined,
    };
  }

  async branchPush(name: string, signal?: AbortSignal): Promise<VcsResult & { authType?: 'github' | 'server' | 'ssh' }> {
    // 已推送分支 {name} 到远程
    return this.pushWithAuth(['push', '-u', 'origin', name], t('vcs.branchPushed', { name }), signal);
  }

  /** 获取远程更新（分支管理「获取远程」）：git fetch --all --prune——只更新远程跟踪引用与分支列表，
   *  不改工作区、不改本地分支。认证失败时与推送一样用保存的凭据重试。 */
  async fetchRemote(signal?: AbortSignal): Promise<VcsResult> {
    const runFetch = (env?: Record<string, string>) =>
      this.exec(['fetch', '--all', '--prune'], { timeoutMs: 120_000, signal, env });
    let res = await runFetch();
    // 获取已取消
    if (res.aborted) return { ok: false, message: t('vcs.fetchCancelled') };
    if (res.code !== 0) {
      const cred = gitAuthFor(this.repo.root);
      const isAuthError = isGitAuthError(res.stderr + res.stdout);
      if (isAuthError && cred?.username && cred?.password) {
        const ask = createAskPass(cred);
        res = await runFetch({ GIT_ASKPASS: ask.path });
        ask.cleanup();
        // 获取已取消
        if (res.aborted) return { ok: false, message: t('vcs.fetchCancelled') };
      }
    }
    // 失败时远程跟踪引用也可能已部分更新（--all 多远程），preflight 缓存一律失效
    this.invalidatePreflight();
    if (res.code !== 0) {
      // 获取远程失败
      return { ok: false, message: res.stderr.trim() || t('vcs.fetchFailed') };
    }
    // 已获取远程更新
    return { ok: true, message: t('vcs.fetchDone') };
  }

  /** 快进更新指定本地分支到上游：
   *  当前分支 = fetch + merge --ff-only（会改工作区；有未提交冲突时 git 拒绝并保留现状）；
   *  非当前分支 = fetch origin <名>:<名>（不碰工作区；git 自己拒绝非快进）。
   *  ahead>0 表示已分叉，快进不可能——直接返回原因，不执行命令。 */
  async branchUpdate(name: string, ahead: number, behind: number, signal?: AbortSignal): Promise<VcsResult> {
    // 已是最新（按钮本不应在 behind=0 时出现，后端兜底）
    if (behind <= 0) return { ok: true, message: t('vcs.branchUpToDate', { name }) };
    // 分叉：本地有远端没有的提交，快进会丢提交——不执行，直接说清
    if (ahead > 0) return { ok: false, message: t('vcs.branchDiverged', { name, ahead, behind }) };
    const curRaw = await this.exec(['rev-parse', '--abbrev-ref', 'HEAD']);
    const cur = curRaw.stdout.trim();
    let res;
    if (cur === name) {
      const f = await this.exec(['fetch', 'origin', name], { timeoutMs: 120_000, signal });
      // 更新已取消
      if (f.aborted) return { ok: false, message: t('vcs.updateCancelled') };
      // 获取远程失败
      if (f.code !== 0) return { ok: false, message: f.stderr.trim() || t('vcs.fetchFailed') };
      // --ff-only：只允许快进，本地有独有提交时 git 拒绝，不会产生合并提交
      res = await this.exec(['merge', '--ff-only', `origin/${name}`], { timeoutMs: 120_000, signal });
    } else {
      // 非当前分支：直接快进到同名本地分支（当前检出分支 git 会拒绝写入，所以当前分支走上面的 merge）
      res = await this.exec(['fetch', 'origin', `${name}:${name}`], { timeoutMs: 120_000, signal });
    }
    this.invalidatePreflight();
    // 更新已取消
    if (res.aborted) return { ok: false, message: t('vcs.updateCancelled') };
    if (res.code !== 0) {
      const err = (res.stderr + res.stdout).trim();
      // 非快进 / 工作区会被覆盖：git 原始输出中英文不定，统一换成可读提示
      if (/not possible to fast-forward|not a fast-forward|non-fast-forward|would be overwritten/i.test(err)) {
        return { ok: false, message: t('vcs.branchUpdateBlocked', { name }) };
      }
      // 更新分支失败
      return { ok: false, message: err || t('vcs.branchUpdateFailed', { name }) };
    }
    // 已更新分支 {name}（{n} 个提交）
    return { ok: true, message: t('vcs.branchUpdated', { name, n: behind }) };
  }

  /** 删除远程分支：name 为 origin/xxx 形式（拆 remote + branch），命令 push --delete；认证重试同推送 */
  async branchRemoteDelete(name: string, signal?: AbortSignal): Promise<VcsResult & { authType?: 'github' | 'server' | 'ssh' }> {
    const slash = name.indexOf('/');
    // 需远程分支名（origin/名字）
    if (slash <= 0) return { ok: false, message: t('vcs.needRemoteBranchName') };
    return this.pushWithAuth(
      ['push', name.slice(0, slash), '--delete', name.slice(slash + 1)],
      // 已删除远程分支 {name}
      t('vcs.remoteBranchDeleted', { name }),
      signal,
    );
  }

  /** 切换分支前的改动检查：工作区改动统计 + 与目标分支冲突的文件（目标分支也改过的已跟踪文件 = 切换会被拒绝）
   *
   * 依据：checkout 时工作区已跟踪文件的修改能否带过去，取决于目标分支是否也改过该文件——
   * 目标分支没动 → 改动跟着走；目标分支也改过 → 拒绝并保护（需先提交/暂存）。未跟踪文件永远能带。
   */
  async switchCheck(branch: string): Promise<{ changed: number; tracked: number; untracked: number; conflicts: string[] }> {
    // 1. 工作区改动（porcelain，中文不转义）
    const st = await this.exec(['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-unormal']);
    const tracked: string[] = [];
    const untracked: string[] = [];
    for (const line of st.stdout.split('\n')) {
      if (!line || line.length < 4) continue;
      const xy = line.slice(0, 2);
      let pname = line.slice(3);
      const arrow = pname.indexOf(' -> ');
      if (arrow > 0) pname = pname.slice(arrow + 4);
      const rel = unquote(pname.trim()).replace(/\/$/, ''); // 未跟踪目录尾部斜杠去掉
      if (xy === '??') untracked.push(rel);
      else tracked.push(rel);
    }
    // 2. 目标分支相对当前分支改过的文件
    const df = await this.exec(['diff', '--name-only', 'HEAD', branch]);
    const targetFiles = new Set(df.code === 0 ? df.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : []);
    // 3. 交集 = 切换会被拒绝的文件
    const conflicts = tracked.filter((f) => targetFiles.has(f));
    return { changed: tracked.length + untracked.length, tracked: tracked.length, untracked: untracked.length, conflicts };
  }

  /** 切换分支（git 2.20 无 switch，用 checkout）。signal：大仓库切换慢，可取消/转后台 */
  // chan 仅 svn 使用（switch 输出行 → 已处理文件数进度）；git checkout 无文件级输出
  /** 切换前的结构差异摘要（git）：目标分支相对当前分支的新增/删除/更新数，
   *  以及会被本地未跟踪文件挡住的路径（obstructed）、目标删除目录里的未跟踪文件。
   *  失败返回全 0。 */
  async switchPlan(branch: string): Promise<{
    added: number;
    deleted: number;
    modified: number;
    obstructed: string[];
    untrackedInDeleted: string[];
  }> {
    const empty = { added: 0, deleted: 0, modified: 0, obstructed: [] as string[], untrackedInDeleted: [] as string[] };
    const cur = await this.exec(['rev-parse', '--abbrev-ref', 'HEAD']);
    if (cur.code !== 0) return empty;
    const current = cur.stdout.trim();
    // core.quotePath=false：保留非 ASCII 路径原样（否则中文路径会变成 \344\270... 转义）
    const res = await this.exec(['-c', 'core.quotePath=false', 'diff', '--name-status', '-M', `${current}..${branch}`], {
      timeoutMs: 120_000,
    });
    if (res.code !== 0) return empty;
    const added: string[] = [];
    let deleted = 0;
    let modified = 0;
    for (const line of res.stdout.split('\n')) {
      if (!line.trim()) continue;
      const [status = '', from = '', to = ''] = line.split('\t');
      if (status.startsWith('D')) {
        if (from) deleted += 1;
      } else if (status.startsWith('A')) {
        if (from) added.push(from);
      } else if (status.startsWith('R')) {
        // 重命名：旧路径算删除、新路径算新增（切换时同样会删旧建新）
        if (from) deleted += 1;
        if (to) added.push(to);
      } else {
        modified += 1;
      }
    }
    const untrackedItems = (await this.status()).filter((i) => i.code === '?').map((i) => i.path);
    const untracked = new Set(untrackedItems);
    // 目标新增、但本地已有同名未跟踪项 → git checkout 会拒绝（would be overwritten）
    const obstructed = added.filter((rel) => {
      let p = rel;
      for (;;) {
        if (untracked.has(p)) return true;
        const idx = p.lastIndexOf('/');
        if (idx < 0) return false;
        p = p.slice(0, idx);
      }
    });
    const dedup = obstructed.filter((p) => !obstructed.some((q) => q !== p && p.startsWith(q + '/')));
    // git 不跟踪目录：diff 只列文件，无法从 D 路径看出"整个目录消失"。
    // 改用两边的目录集合：未跟踪文件所在目录「当前分支有、目标分支没有」→ 切换后目录消失，
    // 文件保留为未跟踪内容（实测：test 目录仍在，git status 显示 `?? test/`）。
    const dirSet = (r: { code: number; stdout: string }) => new Set(r.code === 0 ? r.stdout.split('\n').filter(Boolean) : []);
    const [curDirsRes, targetDirsRes] = await Promise.all([
      this.exec(['-c', 'core.quotePath=false', 'ls-tree', '-r', '-d', '--name-only', 'HEAD']),
      this.exec(['-c', 'core.quotePath=false', 'ls-tree', '-r', '-d', '--name-only', branch]),
    ]);
    const curDirs = dirSet(curDirsRes);
    const targetDirs = dirSet(targetDirsRes);
    const untrackedInDeleted = untrackedItems
      .filter((u) => {
        const slash = u.lastIndexOf('/');
        if (slash < 0) return false; // 仓库根下的未跟踪文件不受目录消失影响
        const dir = u.slice(0, slash);
        return curDirs.has(dir) && !targetDirs.has(dir);
      })
      .slice(0, 20);
    return { added: added.length, deleted, modified, obstructed: dedup.slice(0, 20), untrackedInDeleted };
  }

  async branchSwitch(name: string, signal?: AbortSignal, _chan?: string): Promise<VcsResult> {
    // 远程分支（origin/xxx，refs/remotes 下存在）：
    // 直接 checkout origin/xxx 会进游离 HEAD（detached），改动不在任何分支上易丢失；
    // 本地已有同名分支则切本地（跟踪关系保留），否则自动创建本地跟踪分支。
    const remoteRef = await this.exec(['rev-parse', '--verify', '--quiet', `refs/remotes/${name}`]);
    if (remoteRef.code === 0) {
      const local = name.split('/').slice(1).join('/');
      const hasLocal = await this.exec(['rev-parse', '--verify', '--quiet', `refs/heads/${local}`]);
      if (hasLocal.code !== 0) {
        const res = await this.exec(['checkout', '-b', local, name], { timeoutMs: 60_000, signal });
        // 切换分支失败
        if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.switchBranchFailed') };
        // 当前分支变了，上游跟着变：旧的 behind/ahead 不能再用（否则横条/⬇ 角标停在旧分支的数）
        this.invalidatePreflight();
        // 已切换到 {name}（自动创建本地跟踪分支 {local}）
        return { ok: true, message: t('vcs.switchedWithTracking', { name, local }) };
      }
      name = local; // 本地已有同名分支，直接切换（保留跟踪关系）
    }
    const res = await this.exec(['checkout', name], { timeoutMs: 60_000, signal });
    // 切换分支失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.switchBranchFailed') };
    // 当前分支变了，上游跟着变（同上）
    this.invalidatePreflight();
    // 已切换到 {name}
    return { ok: true, message: t('vcs.switchedTo', { name }) };
  }

  /** 删除分支（force 为 true 时 -D） */
  // password/message/username 仅 svn 使用（删除前验证账号与写权限、删除提交的 log message）；git 本地删除无此环节
  async branchDelete(
    name: string,
    force = false,
    signal?: AbortSignal,
    _password?: string,
    _message?: string,
    _username?: string,
  ): Promise<VcsResult> {
    const res = await this.exec(['branch', force ? '-D' : '-d', name], { signal });
    // 删除分支失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.deleteBranchFailed') };
    // 已删除分支 {name}
    return { ok: true, message: t('vcs.branchDeleted', { name }) };
  }

  /** 合并分支到当前分支。
   *  提示一律"说人话"：不带分支名看不出合的是谁，不区分"已是最新"会让人以为合了（其实什么都没发生），
   *  冲突时只丢一句"可能有冲突"还得自己去翻——下面按 git 的真实输出分情况给结果。 */
  async merge(name: string, _pathRel?: string, signal?: AbortSignal): Promise<VcsResult> {
    // 当前分支名（提示里要说清"合并进哪个分支"）。用 rev-parse --abbrev-ref 而不是 branch --show-current：
    // 后者是 git 2.22+ 才有的，本机 2.20.1 会报 unknown option（实测）。分离头指针时它返回 "HEAD"
    const curRaw = await this.exec(['rev-parse', '--abbrev-ref', 'HEAD']);
    const curName = curRaw.stdout.trim();
    // 当前分支
    const cur = !curName || curName === 'HEAD' ? t('vcs.currentBranch') : curName;
    const res = await this.exec(['merge', name], { timeoutMs: 120_000, signal });
    // 合并会移动当前分支 HEAD（快进或合并提交），相对上游的 ahead/behind 随之变化；
    // 冲突时 HEAD 虽未动，清一次也无害（错误分支上的旧值同样不能再展示）
    this.invalidatePreflight();
    const out = res.stdout;
    const err = res.stderr;

    if (res.code !== 0) {
      // 冲突：git 把冲突写进 **stdout**（stderr 常为空），不读它就只剩一句"可能有冲突"
      const conflicts = [...out.matchAll(/^冲突（内容）[:：].*?于 (.+)$/gm)].map((m) => m[1]!.trim()); // i18n-ignore: 解析 git merge 中文输出（冲突文件列表）
      for (const m of out.matchAll(/^CONFLICT \([^)]*\): .*? in (.+)$/gm)) conflicts.push(m[1]!.trim());
      if (conflicts.length > 0) {
        // 、 / 等 {n} 个
        const list = conflicts.slice(0, 5).join(t('vcs.pathListSep')) + (conflicts.length > 5 ? ` ${t('vcs.moreCount', { n: conflicts.length })}` : '');
        return {
          ok: false,
          // 合并 {name} 时这些文件冲突了，需要手动解决（{n} 个）：{list}\n解决完提交，合并就完成了
          message: t('vcs.mergeConflicts', { name, n: conflicts.length, list }),
        };
      }
      // 找不到分支 {name}
      if (/不能合并|not something we can merge/i.test(err)) return { ok: false, message: t('vcs.branchNotFound', { name }) }; // i18n-ignore: 解析 git merge 中英文报错（分支不存在）
      if (/未合并的文件|you have unmerged files/i.test(err)) { // i18n-ignore: 解析 git merge 中英文报错（有未解决的冲突）
        // 上次合并的冲突还没处理完，先去「解决冲突」里解决掉
        return { ok: false, message: t('vcs.unresolvedMergeFirst') };
      }
      const blockedFiles = this.parseLocalChangesBlocked(err);
      if (blockedFiles) {
        const list = blockedFiles.slice(0, 5).join(t('vcs.pathListSep'));
        // 这些文件你有未提交的改动，合并会覆盖它们，请先提交或贮藏：{list} / 这些文件你有未提交的改动，合并会覆盖它们，请先提交或贮藏
        return { ok: false, message: list ? t('vcs.mergeLocalChangesBlocked', { list }) : t('vcs.mergeLocalChangesBlockedNoList') };
      }
      // 合并失败
      return { ok: false, message: err.trim() || t('vcs.mergeFailed') };
    }

    // 成功也分三种（原先只要没匹配到"真合并"就一律说成快进，"已经是最新的"因此看着像合过了）
    if (/已经是最新的|Already up to date/i.test(out)) { // i18n-ignore: 解析 git merge 中英文输出（已是最新）
      // 不用合并：{name} 的改动 {cur} 里已经有了
      return { ok: true, message: t('vcs.mergeUpToDate', { name, cur }) };
    }
    if (/Fast-forward|^更新 /m.test(out)) { // i18n-ignore: 解析 git merge 中英文输出（快进合并没有合并提交）
      // {name} 上的改动已经进 {cur} 了（现在两边内容一样）
      return { ok: true, message: t('vcs.mergeFastForward', { name, cur }) };
    }
    if (/Merge made by|策略合并|合并提交/i.test(out)) { // i18n-ignore: 解析 git merge 中英文输出（生成了合并提交）
      // 已把 {name} 合并进 {cur}，生成了一条合并记录
      return { ok: true, message: t('vcs.mergedWithCommit', { name, cur }) };
    }
    // 已把 {name} 合并进 {cur}
    return { ok: true, message: t('vcs.mergedInto', { name, cur }) };
  }

  /** 合并预检（git）：
   *  L1 工作区级 = switchCheck（未提交改动 ∩ 分支改动文件 = merge 必拒，git 对未提交改动按文件级拒绝）；
   *  L2 提交级 = merge-tree 三方试算（HEAD vs 分支：两边已提交的改动重叠 → 提交后再合并仍冲突，提前预告）。
   *  L2 用 git stash create 的孤儿提交（不动工作区/不占 stash）+ merge-tree（git 2.20 冲突输出 'changed in both' 标记）。 */
  async mergeCheck(name: string): Promise<{ changed: number; tracked: number; untracked: number; conflicts: string[]; lineConflicts: string[] }> {
    const wc = await this.switchCheck(name);
    const lineConflicts: string[] = [];
    try {
      const base = await this.exec(['merge-base', 'HEAD', name]);
      const b = base.stdout.trim().split('\n')[0];
      if (base.code === 0 && b) {
        const mt = await this.exec(['-c', 'core.quotepath=false', 'merge-tree', b, 'HEAD', name], { timeoutMs: 60_000 });
        lineConflicts.push(...parseMergeTreeConflicts(mt.stdout));
      }
    } catch {
      /* 试算失败（分支不存在/无公共祖先等）→ 只保留 L1 拦截，不做 L2 预告 */
    }
    return { ...wc, lineConflicts };
  }

  /** 中止进行中的合并：丢弃合并以来所有改动，工作区回到合并前状态（仅 git；svn 无对应物，用 revert 放弃单个文件） */
  async mergeAbort(): Promise<VcsResult> {
    // 前置检查 MERGE_HEAD：没有进行中的合并时 git 报 "fatal: There is no merge to abort"，换成友好提示
    const chk = await this.exec(['rev-parse', '--verify', '--quiet', 'MERGE_HEAD']);
    // 当前没有进行中的合并
    if (chk.code !== 0) return { ok: false, message: t('vcs.noMergeInProgress') };
    const res = await this.exec(['merge', '--abort']);
    // 中止合并失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.mergeAbortFailed') };
    // 已中止合并，工作区已还原到合并前状态
    return { ok: true, message: t('vcs.mergeAbortDone') };
  }

  // ============ 标签管理 ============

  /** 标签列表 */
  async tagList(): Promise<string[]> {
    const res = await this.exec(['tag', '-l']);
    // git tag 失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.gitTagFailed', { err: res.stderr.trim() }));
    return res.stdout.split('\n').filter(Boolean);
  }

  /** 工作树列表（git worktree list --porcelain） */
  async worktreeList(): Promise<WorktreeInfo[]> {
    const res = await this.exec(['worktree', 'list', '--porcelain']);
    if (res.code !== 0) return [];
    const out: WorktreeInfo[] = [];
    for (const block of res.stdout.split(/\n\s*\n/)) {
      const lines = block.split('\n').filter(Boolean);
      if (lines.length === 0) continue;
      const wt: WorktreeInfo = { path: '', head: '', detached: false, bare: false, main: false, current: false, prunable: false };
      for (const line of lines) {
        const idx = line.indexOf(' ');
        const key = idx < 0 ? line : line.slice(0, idx);
        const val = idx < 0 ? '' : line.slice(idx + 1);
        if (key === 'worktree') wt.path = val;
        else if (key === 'HEAD') wt.head = val;
        else if (key === 'branch') wt.branch = val.replace(/^refs\/heads\//, '');
        else if (key === 'detached') wt.detached = true;
        else if (key === 'bare') wt.bare = true;
        else if (key === 'prunable') wt.prunable = true;
        else if (key === 'locked') wt.locked = val || 'locked';
      }
      if (wt.path) out.push(wt);
    }
    // git worktree list 的第一项永远是主工作树（共享 .git 的原仓库），
    // 不能用「当前打开的工作副本」判断——从 worktree 打开时会把副本误当成主工作树。
    // 旧版 Git（2.20）的 porcelain 不输出 prunable：目录不存在即视为失效记录。
    for (let i = 0; i < out.length; i++) {
      out[i]!.main = i === 0;
      out[i]!.current = path.resolve(out[i]!.path) === path.resolve(this.repo.root);
      if (!out[i]!.main && !fs.existsSync(out[i]!.path)) out[i]!.prunable = true;
    }
    return out;
  }

  /** 移除工作树（目录与记录一起删） */
  async worktreeRemove(wtPath: string, force = false): Promise<VcsResult> {
    const res = await this.exec(['worktree', 'remove', ...(force ? ['--force'] : []), wtPath], { timeoutMs: 120_000 });
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.worktreeRemoveFailed') };
    return { ok: true, message: t('vcs.worktreeRemoved', { path: wtPath }) };
  }

  /** 清理已失效的工作树记录（目录被手动删除后） */
  async worktreePrune(): Promise<VcsResult> {
    const res = await this.exec(['worktree', 'prune'], { timeoutMs: 60_000 });
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.worktreePruneFailed') };
    return { ok: true, message: t('vcs.worktreePruned') };
  }

  /** 某分支的最后一次提交（分支检出详情用）；失败返回 null */
  async branchLogOne(name: string): Promise<CommitSummary | null> {
    try {
      // %x1f（US）分隔：提交信息第一行可能含竖线等字符
      const res = await this.exec(['log', '-1', '--format=%H%x1f%s%x1f%an%x1f%aI', name]);
      if (res.code !== 0) return null;
      const [hash, subject, author, date] = res.stdout.trim().split('\x1f');
      if (!hash) return null;
      return {
        rev: hash.slice(0, 7),
        subject: subject ?? '',
        author: author || undefined,
        date: date || undefined,
      };
    } catch {
      return null;
    }
  }

  /** 标签详情：for-each-ref 一次拿全。
   *  - hash/subject/author/date 取**标签指向的提交**（annotated 用 peeled 字段，轻量标签用自身字段）
   *  - tagAuthor/tagDate 取附注标签的 tagger（轻量标签为空）
   *  - source：origin 优先；没有 origin 时用本地仓库路径（同机复制）
   *  字段用 %1f（US）分隔：提交信息第一行可能含 `|`，用竖线会错位。 */
  async tagListDetailed(): Promise<TagDetail[]> {
    const fmt = [
      '%(refname:short)',
      '%(objectname:short)',
      '%(*objectname:short)',
      '%(subject)',
      '%(*subject)',
      '%(authorname)',
      '%(*authorname)',
      '%(authordate:iso-strict)',
      '%(*authordate:iso-strict)',
      '%(taggername)',
      '%(taggerdate:iso-strict)',
      // 附注说明（= 打标签时 -m 写进去的那段，发布流程就是把它当发布说明用）。
      // **放最后一个字段**：它可能多行，续行由下面的解析并回这一条
      '%(contents)',
    ].join('%1f');
    const res = await this.exec(['for-each-ref', `--format=${fmt}`, 'refs/tags']);
    if (res.code !== 0) return [];
    const remote = await this.exec(['remote', 'get-url', 'origin']);
    const origin = remote.code === 0 ? remote.stdout.trim() : '';
    const source = origin || this.repo.root;
    const records: string[][] = [];
    for (const line of res.stdout.split('\n')) {
      const parts = line.split('\x1f');
      if (parts.length >= 12) {
        records.push(parts);
      } else if (records.length > 0) {
        // 说明正文的续行（空行也在内，保留段落）：并回上一条的 message 字段
        const last = records[records.length - 1]!;
        last[11] = `${last[11] ?? ''}\n${line}`;
      }
    }
    const out: TagDetail[] = [];
    for (const [name, objHash, peeledHash, refSubject, peeledSubject, refAuthor, peeledAuthor, refDate, peeledDate, tagger, tagDate, contents] of records) {
      if (!name) continue;
      // 轻量标签的 %(contents) 是**它指向的提交**的信息，不是标签说明——只有当有 tagger
      //（= 附注标签）时才算数，否则留给调用方用 subject（提交信息第一行）
      const message = tagger ? (contents ?? '').trim() : '';
      out.push({
        name,
        hash: peeledHash || objHash || '',
        subject: peeledSubject || refSubject || undefined,
        author: peeledAuthor || refAuthor || undefined,
        date: peeledDate || refDate || undefined,
        tagAuthor: tagger || undefined,
        tagDate: tagDate || undefined,
        message: message || undefined,
        source,
        localSource: !origin,
      });
    }
    return out;
  }

  /** 创建标签（annotated，附当前/指定提交） */
  async tagCreate(name: string, message = '', rev?: string): Promise<VcsResult> {
    // 创建标签 {name}
    const args = ['tag', '-a', name, '-m', message || t('vcs.commitMsg.tagCreate', { name })];
    if (rev) args.push(rev);
    const res = await this.exec(args);
    // 创建标签失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.createTagFailed') };
    // 已创建标签 {name}
    return { ok: true, message: t('vcs.tagCreated', { name }) };
  }

  /** 删除标签 */
  async tagDelete(name: string): Promise<VcsResult> {
    const res = await this.exec(['tag', '-d', name]);
    // 删除标签失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.deleteTagFailed') };
    // 已删除标签 {name}
    return { ok: true, message: t('vcs.tagDeleted', { name }) };
  }

  // ============ Stash ============

  /** Stash 列表 */
  async stashList(): Promise<{ index: number; label: string }[]> {
    const res = await this.exec(['stash', 'list']);
    if (res.code !== 0) return [];
    return res.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const m = line.match(/^stash@\{(\d+)\}:\s*(.+)$/);
        return m ? { index: Number(m[1]), label: m[2]! } : { index: 0, label: line };
      });
  }

  /** 某条 stash 的内容文件列表（储藏弹窗点行展开查看用）：
   *  追踪文件走 `stash show --name-status`（重命名/复制的两个路径用 " → " 连接）；
   *  未跟踪部分存在第三个父提交 ^3（stashPush 带 -u 时有）——`ls-tree` 单列，无该父时命令报错、忽略 */
  async stashFiles(index: number): Promise<{ path: string; code: string }[]> {
    const ref = `stash@{${index}}`;
    const out: { path: string; code: string }[] = [];
    const tracked = await this.exec(['-c', 'core.quotepath=false', 'stash', 'show', '--name-status', ref]);
    if (tracked.code === 0) {
      for (const line of tracked.stdout.split('\n')) {
        const parts = line.trim().split('\t');
        if (parts.length >= 2 && parts[0]) out.push({ code: parts[0][0]!, path: parts.slice(1).join(' → ') });
      }
    }
    const unt = await this.exec(['-c', 'core.quotepath=false', 'ls-tree', '-r', '--name-only', `${ref}^3`]);
    if (unt.code === 0) {
      for (const p of unt.stdout.split('\n')) if (p.trim()) out.push({ code: '?', path: p.trim() });
    }
    return out;
  }

  /** 保存 stash */
  async stashPush(message = '', paths?: string[]): Promise<VcsResult> {
    const args = ['stash', 'push', '-u']; // 包含未跟踪文件（部分暂存时按 pathspec 限定只收选中路径）
    if (message) args.push('-m', message);
    if (paths && paths.length) args.push('--', ...paths); // 部分暂存：只收勾选路径，其余改动保留
    const res = await this.exec(args, { timeoutMs: 60_000 });
    // git 2.20 无改动时 exit code 为 0（仅 stderr 提示 "没有要保存的本地修改"/"No local changes to save"），
    // 因此成功分支也需检查提示，避免误报"已保存"但实际未保存
    const msg = res.stderr.trim() || res.stdout.trim();
    const noChanges = /No local changes|没有要保存的本地修改/i.test(msg); // i18n-ignore: 解析 git stash 中英文提示（无改动可保存）
    if (res.code !== 0) {
      // 没有可保存的改动 / stash 失败
      return { ok: false, message: noChanges ? t('vcs.stashNoChanges') : msg || t('vcs.stashFailed') };
    }
    if (noChanges) {
      // 没有可保存的改动
      return { ok: false, message: t('vcs.stashNoChanges') };
    }
    // 改动已保存到 Stash
    return { ok: true, message: t('vcs.stashSaved') };
  }

  /** 恢复 stash */
  async stashPop(index: number): Promise<VcsResult> {
    // -c core.quotepath=false：恢复输出的中文文件名不做八进制转义
    const res = await this.exec(['-c', 'core.quotepath=false', 'stash', 'pop', `stash@{${index}}`], { timeoutMs: 60_000 });
    // 恢复失败（可能有冲突）
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.stashPopFailed') };
    // 已恢复 stash@{index}
    return { ok: true, message: t('vcs.stashPopped', { index }) };
  }

  /** 丢弃 stash */
  async stashDrop(index: number): Promise<VcsResult> {
    const res = await this.exec(['stash', 'drop', `stash@{${index}}`]);
    // 丢弃失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.stashDropFailed') };
    // 已丢弃 stash@{index}
    return { ok: true, message: t('vcs.stashDropped', { index }) };
  }

  // ============ 仓库创建 / 克隆 / 远程 ============

  /** git init 初始化仓库（git init <dir>，路径参数，无需 cd；dir 不存在会自动创建）。
   *  全新初始化后把默认分支指到 main：init.defaultBranch 配置要 git 2.28+（用户机器实测 git 2.20，
   *  老到没有该配置，init 只会产出 master），而 GitHub 生态默认 main——symbolic-ref 改 HEAD 指向，
   *  新旧 git 都支持。只对**全新目录**做：对已有仓库 reinit 时 HEAD 指向不存在的 main 会让仓库
   *  "看起来变空"（分支悬空），绝不能碰。 */
  async init(dir: string): Promise<VcsResult> {
    const fresh = !fs.existsSync(path.join(dir, '.git')); // 全新目录才动 HEAD（.git 是文件的工作区：按"已有"保守跳过）
    const res = await this.exec(['init', dir], { timeoutMs: 30_000 });
    // git init 失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.gitInitFailed') };
    if (fresh) {
      // 失败不回滚（仓库已建好，最多退回 master 的旧行为），不值得让创建整体失败
      await this.exec(['-C', dir, 'symbolic-ref', 'HEAD', 'refs/heads/main'], { timeoutMs: 10_000 });
    }
    // 仓库已初始化: {dir}
    return { ok: true, message: t('vcs.repoInitialized', { dir }) };
  }

  /** git clone 克隆远程仓库到目标目录 */
  async clone(url: string, dir: string): Promise<VcsResult> {
    const res = await this.exec(['clone', url, dir], { timeoutMs: 600_000 });
    // 克隆失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.cloneFailed') };
    // 已克隆到 {dir}
    return { ok: true, message: t('vcs.clonedTo', { dir }) };
  }

  /** 远程列表 */
  async remoteList(): Promise<{ name: string; url: string }[]> {
    const res = await this.exec(['remote', '-v']);
    if (res.code !== 0) return [];
    const seen = new Set<string>();
    const out: { name: string; url: string }[] = [];
    for (const line of res.stdout.split('\n')) {
      const m = line.match(/^(\S+)\s+(\S+)/);
      if (m && m[1] && m[2] && !seen.has(m[1])) {
        seen.add(m[1]);
        out.push({ name: m[1], url: m[2] });
      }
    }
    return out;
  }

  /** 添加远程 */
  async remoteAdd(name: string, url: string): Promise<VcsResult> {
    const res = await this.exec(['remote', 'add', name, url]);
    // 添加远程失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.remoteAddFailed') };
    // 已添加远程 {name}
    return { ok: true, message: t('vcs.remoteAddedName', { name }) };
  }

  /** 移除远程 */
  async remoteRemove(name: string): Promise<VcsResult> {
    const res = await this.exec(['remote', 'remove', name]);
    // 移除远程失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.remoteRemoveFailed') };
    // 已移除远程 {name}
    return { ok: true, message: t('vcs.remoteRemoved', { name }) };
  }

  // ============ 提交前检查（远程对比） ============

  /**
   * 提交/推送前检查：git fetch + 比较 ahead/behind + 双方修改文件交集
   */
  /** pathRel：只统计该子项目范围内的本地改动/冲突风险（behind/ahead 仍是仓库级，git 固有语义） */
  async preflight(pathRel?: string): Promise<{
    remoteHasUpdate: boolean;
    behind: number;
    ahead: number;
    conflictRisk: string[];
    updatedFiles: string[];
    remoteLogs: LogEntry[];
    newBranch: boolean;
  }> {
    // 远程信息走缓存（fetch 是网络请求：弱网 15s 超时会堵住"提交"弹窗秒开）
    const remote = await this.remoteCheck();
    // 本地修改文件（不含未跟踪）；-c core.quotepath=false：中文路径不做八进制转义（unquote 只解引号不解转义）
    const args = ['-c', 'core.quotepath=false', 'status', '--porcelain=v1', '-unormal'];
    if (pathRel) args.push('--', pathRel);
    const st = await this.exec(args);
    const localChanged = new Set<string>();
    for (const line of st.stdout.split('\n')) {
      if (!line || line.length < 4) continue;
      const xy = line.slice(0, 2);
      const p = unquote(line.slice(3).trim());
      if (xy[0] !== '?' && xy[0] !== '!') localChanged.add(p);
    }
    const conflictRisk = [...localChanged].filter((p) => remote.updatedFiles.includes(p));
    // 新分支提示：远端没有同名分支时，推送会在远端创建它（有 origin 才判断；纯本地仓库不提示）
    const hasOrigin = (await this.exec(['remote', 'get-url', 'origin'])).code === 0;
    const newBranch = hasOrigin && !(await this.hasRemoteBranch());
    return {
      remoteHasUpdate: remote.behind > 0,
      behind: remote.behind,
      ahead: remote.ahead,
      conflictRisk,
      updatedFiles: [...remote.updatedFiles],
      remoteLogs: remote.remoteLogs,
      newBranch,
    };
  }

  /** 远程信息（fetch + ahead/behind + 远程变更文件/提交列表）：带缓存
   * 成功缓存 60s（远程提示存在即可，提交不必每次拉最新）；失败缓存 10s（弱网防连环挂起 15s） */
  private remoteCache: { time: number; ok: boolean; behind: number; ahead: number; updatedFiles: string[]; remoteLogs: LogEntry[] } | null = null;

  /** 在途的远程检查（并发去重）：顶栏状态与侧栏探测同时请求时共用一次计算 */
  private remoteCheckInflight: Promise<{
    value: { behind: number; ahead: number; updatedFiles: string[]; remoteLogs: LogEntry[] };
    stale: boolean;
  }> | null = null;

  /** 远程缓存的代次号：invalidatePreflight 每次 +1。
   *  只清单个结果挡不住**已经在跑**的探测——它算完会无条件写回缓存，把刚失效的缓存
   *  用旧 behind 重新撑满 60s（拉取期间正好有一次 preflight 在跑，界面就一直挂着 ⬇55，
   *  用户实报）。所以探测开始时记代次，算完代次变了就认定结果过期：不写缓存，重算一次。 */
  private remoteEpoch = 0;

  /** 失效远程检查缓存（pull / 切分支 / 合并后调用）：这几种操作都会移动 HEAD 或改写
   *  origin/* 引用，旧的 ahead/behind 不再对应当前分支。不清的话"操作完成立即重查"会命中
   *  60s 缓存——顶栏横条与侧栏 ⬇ 角标继续挂着旧数字（用户实报"更新完仍显示 ⬇12"）。 */
  invalidatePreflight(): void {
    this.remoteEpoch += 1;
    this.remoteCache = null;
  }

  /** 取远程信息：计算期间被失效（pull / update / 手动获取抢在前面完成）就重算一次。
   *  重算是必须的——这一次的响应就是前端"拉完立即重查"的那次，把旧 behind 交回去
   *  等于界面同步不上（横条 / ⬇ 角标停在旧数字）。最多算两次，避免持续有操作时死循环。 */
  private async remoteCheck() {
    let r = await this.remoteCheckOnce();
    if (r.stale) {
      r = await this.remoteCheckOnce();
      // 连着两次都被失效：放弃写缓存（写了也是旧值），值只能照常返回给这次调用
    }
    return r.value;
  }

  /** 同一实例同一时刻只跑一次远程检查：顶栏状态与侧栏探测可能同时请求，
   *  不合并就会并发两条 fetch（慢网下互相拖慢，还各在 .git/objects/pack 留一个 tmp_pack） */
  private async remoteCheckOnce() {
    if (!this.remoteCheckInflight) {
      this.remoteCheckInflight = this.remoteCheckCompute().finally(() => {
        this.remoteCheckInflight = null;
      });
    }
    return this.remoteCheckInflight;
  }

  /** 远程检查的实现体（可能联网 fetch，并发去重见 remoteCheckOnce） */
  private async remoteCheckCompute() {
    const epoch = this.remoteEpoch; // 本次计算的代次：算完代次变了 = 结果基于旧 refs
    const now = Date.now();
    const c = this.remoteCache;
    if (c && now - c.time < (c.ok ? 60_000 : 10_000)) {
      return { value: { behind: c.behind, ahead: c.ahead, updatedFiles: c.updatedFiles, remoteLogs: c.remoteLogs }, stale: false };
    }
    // 拉取进行中（本仓库任一实例）：后台检查**不发起 fetch**——它要下的正是 pull 还没写完的
    // 那批对象，会和 pull 抢同一条慢网络；15s 超时被杀还会留下 tmp_pack 垃圾（用户实报）。
    // 直接用现有 origin/* refs 本地算：数字最多滞后到拉取结束，而 pull 结束会失效缓存，
    // 前端"拉完立即重查"拿到的就是新值。
    const pulling = pullingRepos.has(pullKeyOf(this.repo.root));
    // 拉取远程元数据（静默，失败不阻塞）。
    // 15s 快速失败（网络不通时 60s 挂起会占住浏览器连接槽,阻塞目录加载）；
    // --no-tags：后台检查只需要 ahead/behind，不需要标签数据（慢网络下拉 tag 开销可观；
    // 正常的「拉取」照常同步标签，只有"光探测不拉取"时本地标签列表暂不刷新）
    const fetched = pulling ? { code: 0, stdout: '', stderr: '' } : await this.backgroundFetch();
    const branch = await this.branch();
    const upstream = `origin/${branch}`;
    // ahead/behind 计数：git rev-list --left-right --count HEAD...origin/xxx
    const cnt = await this.exec(['rev-list', '--left-right', '--count', `HEAD...${upstream}`], { timeoutMs: 30_000 });
    let ahead = 0;
    let behind = 0;
    if (cnt.code === 0) {
      const parts = cnt.stdout.trim().split(/\s+/);
      ahead = Number(parts[0] ?? 0) || 0;
      behind = Number(parts[1] ?? 0) || 0;
    }
    // 远程新提交修改的文件
    const remoteChanged = new Set<string>();
    // 远程新提交列表（HEAD..origin/xxx），供"去查看"按提交分组显示
    let remoteLogs: LogEntry[] = [];
    if (behind > 0) {
      const diff = await this.exec(['-c', 'core.quotepath=false', 'diff', '--name-only', `HEAD...${upstream}`], { timeoutMs: 30_000 });
      if (diff.code === 0) {
        for (const p of diff.stdout.split('\n')) {
          if (p.trim()) remoteChanged.add(p.trim());
        }
      }
      const lg = await this.exec(
        ['-c', 'core.quotepath=false', 'log', '--format=%H%x1f%an%x1f%aI%x1f%s%x1f%P%x1e', '--name-status', `HEAD..${upstream}`],
        { timeoutMs: 30_000 },
      );
      if (lg.code === 0) remoteLogs = parseGitLog(lg.stdout);
    }
    const ok = fetched.code === 0 && cnt.code === 0;
    // 计算期间缓存被失效过：这份算的是失效前的 origin/*，写回去就是旧值，跳过
    const stale = epoch !== this.remoteEpoch;
    if (!stale) this.remoteCache = { time: now, ok, behind, ahead, updatedFiles: [...remoteChanged], remoteLogs };
    return { value: { behind, ahead, updatedFiles: [...remoteChanged], remoteLogs }, stale };
  }

  /** 后台远程检查的静默 fetch（15s 超时失败）。
   *  被杀/超时后清掉本次留下的 tmp_pack：git 被强杀来不及删自己的临时包（成功时会 rename 成正式 pack）。
   *  清理只认「本次新增」且「当前没有 pull 在跑」——并发的另一条 fetch（手动"获取远程"）或
   *  刚起的 pull 正在写的文件不能碰（Linux 上 unlink 正在写的文件会直接让那条传输失败）。 */
  private async backgroundFetch(): Promise<RunResult> {
    const packDir = path.join(this.repo.root, '.git', 'objects', 'pack');
    const before = new Set<string>();
    /** 24 小时前的 tmp_pack 一定是死进程留下的（正常结束的 fetch 会把它 rename 成正式 pack，
     *  被取消/强杀的才留在这里）。慢网大仓库的拉取撑死几小时，24h 的阈值不会误删任何在跑的传输。
     *  历史残骸（用户机器上曾攒了 19 个）也靠这里慢慢收掉，不必手动清。 */
    const STALE_MS = 24 * 60 * 60_000;
    try {
      const now = Date.now();
      for (const f of fs.readdirSync(packDir)) {
        if (!f.startsWith('tmp_pack_')) continue;
        before.add(f);
        try {
          if (now - fs.statSync(path.join(packDir, f)).mtimeMs > STALE_MS) fs.rmSync(path.join(packDir, f), { force: true });
        } catch {
          /* 文件刚被别的进程删掉/占用：忽略 */
        }
      }
    } catch {
      /* 目录异常：跳过清理，不影响检查 */
    }
    let res: RunResult;
    try {
      res = await this.exec(['fetch', '--quiet', '--no-tags', 'origin'], { timeoutMs: 15_000 });
    } catch (e) {
      res = { code: -1, stdout: '', stderr: String((e as Error)?.message ?? '') };
    }
    if (res.code !== 0 && !pullingRepos.has(pullKeyOf(this.repo.root))) {
      try {
        for (const f of fs.readdirSync(packDir)) {
          if (f.startsWith('tmp_pack_') && !before.has(f)) fs.rmSync(path.join(packDir, f), { force: true });
        }
      } catch {
        /* Windows 上被杀进程的句柄可能还没释放：清不掉就算了，不影响检查结果 */
      }
    }
    return res;
  }

  // ============ Blame 追溯 ============

  /** 提交时间戳（秒）→ 本地 **YYYY-MM-DD**。
   *  追溯的日期列固定这个格式：跨界面语言显示一致，也便于"同一批只显示一次"的按日分组 /
   *  按日期上色（原先用 toLocaleDateString，中文是 2026/11/7、英文是 11/7/2026，没法对齐） */
  private static formatBlameDate(time: number): string {
    if (!time) return '';
    const d = new Date(time * 1000);
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  /** git blame --porcelain：逐行标注提交/作者 */
  async blame(pathRel: string): Promise<{ rev: string; author: string; date: string; line: number; text: string }[]> {
    const res = await this.exec(['blame', '--porcelain', pathRel], { timeoutMs: 60_000, decode: 'auto' });
    // git blame 失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.gitBlameFailed', { err: res.stderr.trim() }));
    const out: { rev: string; author: string; date: string; line: number; text: string }[] = [];
    const lines = res.stdout.split('\n');
    /** 提交 → 作者/时间。porcelain 对**同一个提交只在第一次出现时**输出 author/author-time，
     *  后面的行只有 "<sha> <原行号> <行号>" + 正文——不缓存就会得到作者/日期为空的行
     *  （原实现就是这样：界面上同一提交只有第一行有作者，日期列也会断成一段一段的） */
    const meta = new Map<string, { author: string; time: number }>();
    let i = 0;
    while (i < lines.length) {
      const l = lines[i]!;
      const m = l.match(/^([0-9a-f]{40}) \d+ (\d+)/);
      if (m && m[1] && m[2]) {
        const sha = m[1];
        let author = '';
        let time = 0;
        let text = '';
        i += 1;
        while (i < lines.length) {
          const ml = lines[i]!;
          if (ml.startsWith('author ')) author = ml.slice(7);
          else if (ml.startsWith('author-time ')) time = Number(ml.slice(12)) || 0;
          else if (ml.startsWith('\t')) {
            text = ml.slice(1);
            break;
          }
          i += 1;
        }
        const known = meta.get(sha);
        if (known) {
          author = known.author;
          time = known.time;
        } else {
          meta.set(sha, { author, time });
        }
        out.push({
          rev: sha.slice(0, 7),
          author,
          date: GitVcs.formatBlameDate(time),
          line: Number(m[2]),
          text,
        });
      }
      i += 1;
    }
    return out;
  }

  // ============ 清理未跟踪文件 ============

  /** git clean -ndx：预览将被删除的未跟踪文件（中英文输出兼容） */
  async cleanList(): Promise<string[]> {
    // -c core.quotepath=false：中文文件名不做八进制转义（与 status 一致，否则显示 \346\226\260…）
    const res = await this.exec(['-c', 'core.quotepath=false', 'clean', '-ndx'], { timeoutMs: 60_000 });
    // git clean 预览失败: {err}
    if (res.code !== 0) throw new Error(t('vcs.gitCleanPreviewFailed', { err: res.stderr.trim() }));
    return res.stdout
      .split('\n')
      .filter(Boolean)
      .map((l) => l.replace(/^(Would remove |将删除 |即将删除 )/, '')); // i18n-ignore: 解析 git clean 中英文输出前缀
  }

  /** git clean -fdx：删除未跟踪文件（危险，前端必须确认）；paths 非空时只清理指定路径，否则全量 */
  async clean(paths?: string[]): Promise<VcsResult> {
    const args = ['clean', '-fdx'];
    if (paths && paths.length) args.push('--', ...paths);
    const res = await this.exec(args, { timeoutMs: 120_000 });
    // 清理失败
    if (res.code !== 0) return { ok: false, message: res.stderr.trim() || t('vcs.cleanupFailed') };
    const n = paths?.length;
    // 已清理全部未跟踪文件 / 已清理 {n} 项未跟踪文件
    return { ok: true, message: n === undefined ? t('vcs.cleanedAll') : t('vcs.cleanedCount', { n }) };
  }

  // ============ 忽略文件 ============

  /** 追加忽略规则到 .gitignore */
  async ignoreAdd(pattern: string): Promise<VcsResult> {
    const gitignore = path.join(this.repo.root, '.gitignore');
    try {
      let content = '';
      if (fs.existsSync(gitignore)) content = fs.readFileSync(gitignore, 'utf8');
      if (!content.endsWith('\n') && content) content += '\n';
      content += pattern + '\n';
      fs.writeFileSync(gitignore, content);
      // 已加入忽略: {pattern}
      return { ok: true, message: t('vcs.ignoreAddedPattern', { pattern }) };
    } catch (err) {
      // 写入 .gitignore 失败: {err}
      return { ok: false, message: t('vcs.writeGitignoreFailed', { err: (err as Error).message }) };
    }
  }
}
