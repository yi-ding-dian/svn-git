/** 历史域端点：提交历史与仓库只读查询（log/diff/status/remotes/info）。 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isBinaryFile, inRepoRoot, realpathSafe } from '../path-safety.js';
import { sendJson, type Ctx } from '../http/response.js';
import { getStatusCached, vcsOf, repoInfo, START_DIR, INSTANCE_ID, fullStatusValid, setFullStatus, setFullIgnored } from '../repo-context.js';
import { currentScope } from '../viewer-context.js';
import { run } from '../../vcs/exec.js';
import type { RepoInfo } from '../../vcs/types.js';
import { detectVcsOverlap } from '../../vcs/detect.js';
import { MSG_PATH_OUT_OF_BOUNDS } from '../errors.js';
import { t } from '../../shared/i18n/index.js';
import { detectBuildScript } from '../build-script.js';
import { streamZip } from '../archive/zip-stream.js';

/** 某目录（含子树）的变更列表。
 *  目录本身处于**独立检出的工作副本**时，必须用该 WC 自己的 status：父 WC 的 status 不会
 *  递归进另一个 WC，直接用父级列表会得到"没有变更文件"（用户实报：嵌套 WC 目录里右键
 *  空白处提交报空，但右键单个文件能提交）。返回路径统一相对仓库根。 */
async function statusOfDir(
  vcs: {
    status(rel?: string): Promise<{ path: string; code: string; absPath?: string }[]>;
    statusAt?: (root: string, rel?: string, shallow?: boolean) => Promise<{ path: string; code: string; absPath?: string }[]>;
    wcRootOf?: (abs: string) => Promise<string | null>;
  },
  repo: RepoInfo,
  rel: string,
): Promise<{ path: string; code: string; absPath?: string }[]> {
  const abs = path.join(repo.root, rel);
  if (repo.type === 'svn' && vcs.wcRootOf && vcs.statusAt && fs.existsSync(path.join(abs, '.svn'))) {
    const cw = await vcs.wcRootOf(abs);
    if (cw) {
      const cRel = path.relative(realpathSafe(repo.root), cw).split(path.sep).join('/');
      if (cRel && !cRel.startsWith('..')) {
        const st = await vcs.statusAt(cw);
        // absPath 也要按 WC 根重算：statusAt 给的是相对该 WC 根拼的，直接用会少掉前缀
        return st.map((i) => ({
          ...i,
          path: cRel ? `${cRel}/${i.path}` : i.path,
          absPath: path.join(repo.root, cRel, i.path),
        }));
      }
    }
  }
  return vcs.status(rel);
}

/** 超大工作副本且没有有效的完整扫描结果：角标/提交列表可能不含子目录内部变更。
 *  **只在打开仓库根（scope 为空）时提示**：打开子项目/浏览子目录时 status 已按该路径全量，
 *  角标与提交列表是完整的，再提示只会打扰用户。
 *  前端据此显示「完整扫描当前范围」横幅。 */
function statusIncompleteOf(repo: RepoInfo, vcs: { isHugeWc?: () => boolean }): boolean {
  return (
    (currentScope(repo.root) === '') && (vcs.isHugeWc?.() ?? false) && !fullStatusValid(repo)
  );
}

/** 在途的完整扫描（并发去重）：同一仓库+范围同时点多次只跑一遍 */
const fullScanInflight = new Map<string, Promise<unknown[]>>();

/** 完整扫描顺带采集忽略集合的输出上限：忽略条目本身只用来标 I，太大不值得同步解析 */
const FULL_IGNORE_MAX_BYTES = 8 * 1024 * 1024;

/** 完整扫描时顺带跑一次 `svn status --no-ignore`（限定范围），结果缓存 5 分钟：
 *  超大工作副本平时会跳过忽略检测（条目标 ? 而非 I），完整扫描后用户应看到准确标记。 */
async function collectFullIgnored(repo: RepoInfo, scope: string, signal?: AbortSignal): Promise<void> {
  try {
    const args = ['status', '--no-ignore'];
    if (scope) args.push(scope);
    const r = await run('svn', args, { cwd: repo.root, timeoutMs: 120_000, signal });
    if (r.code !== 0 || r.stdout.length > FULL_IGNORE_MAX_BYTES) return;
    const paths = new Set<string>();
    for (const line of r.stdout.split('\n')) {
      if (!line.startsWith('I')) continue;
      const m = line.match(/^I\s+(\S.*)$/);
      if (m) paths.add(m[1]!.trim());
    }
    setFullIgnored(repo, paths);
  } catch {
    /* 采集失败：忽略标记维持浅扫描策略，不影响状态结果 */
  }
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { res, url } = ctx;
  const p = url.pathname;

      if (p === '/api/info') {
        // 版本与构建日期：构建脚本写入 dist/build-info.json（每次 npm run build 更新）
        // package.json 相对 misc 编译产物有 1-2 层（dist 或 dist/routes），逐个候选路径尝试
        let version = '';
        let buildDate = '';
        let commit = '';
        let dirty = false;
        /** 作者 / 主页 / 协议：关于弹窗展示，打包元数据也来自同一份 package.json */
        let author = '';
        let authorUrl = '';
        let homepage = '';
        let license = '';
        {
          // package.json 在项目根、build-info.json 在 dist/ 下，而编译产物位于 dist 下任意深度
          // （dist/routes、dist/server/routes…）。这里**逐级向上找、不写死层数** ——
          // 上一版是"候选路径列表"，每拆一次目录就得加一层（拆到 server/routes 后直接失效）
          const readUp = (name: string): string | null => {
            let dir = import.meta.dirname ?? '.';
            for (let i = 0; i < 4; i++) {
              try {
                return fs.readFileSync(path.join(dir, name), 'utf8');
              } catch {
                dir = path.dirname(dir); // 这层没有，往上走
              }
            }
            return null;
          };
          try {
            const pkg = JSON.parse(readUp('package.json') ?? '{}') as {
              version?: unknown;
              author?: unknown;
              homepage?: unknown;
              license?: unknown;
            };
            version = String(pkg.version ?? '');
            if (typeof pkg.author === 'string') author = pkg.author;
            else if (pkg.author && typeof pkg.author === 'object') {
              const a = pkg.author as { name?: unknown; url?: unknown };
              author = String(a.name ?? '');
              authorUrl = String(a.url ?? '');
            }
            homepage = String(pkg.homepage ?? '');
            license = String(pkg.license ?? '');
          } catch {
            /* 读不到就留空 */
          }
          try {
            // 构建标识：date=哪天构建的；commit=哪次代码（短 hash）；dirty=构建时有未提交的已跟踪改动
            const b = JSON.parse(readUp('build-info.json') ?? '{}');
            buildDate = b.buildDate ?? '';
            commit = b.commit ?? '';
            dirty = b.dirty === true;
          } catch {
            /* 同上 */
          }
        }
        const repo = repoInfo();
        if (!repo) {
          sendJson(res, 200, { type: null, root: null, url: null, revOrBranch: null, startDir: START_DIR, home: os.homedir(), version, buildDate, commit, dirty, author, authorUrl, homepage, license, instanceId: INSTANCE_ID, canRelease: false, chmodSupported: process.platform !== 'win32', overlap: null });
          return true;
        }
        const { vcs } = vcsOf();
        let url2 = repo.url ?? '';
        let rev = repo.revOrBranch ?? '';
        try {
          if (repo.type === 'svn') {
            const info = await vcs.info?.();
            url2 = info?.url ?? url2;
            rev = info?.revision ? `r${info.revision}` : rev;
          } else if (repo.type === 'git') {
            const [b, r] = await Promise.all([vcs.branch?.(), vcs.remote?.()]);
            rev = b || rev;
            url2 = r || url2;
          }
          // dir（文件夹项目）：没有 URL/分支可查，保持空
        } catch {
          /* 忽略 */
        }
        sendJson(res, 200, {
          type: repo.type,
          root: repo.root,
          url: url2,
          revOrBranch: rev,
          startDir: START_DIR,
          // 当前操作范围(相对仓库根,大仓库子项目场景):浏览起点 + 状态扫描范围
          startRel: currentScope(repo.root),
          home: os.homedir(),
          version,
          buildDate,
          commit,
          dirty,
          author,
          authorUrl,
          homepage,
          license,
          instanceId: INSTANCE_ID,
          // 一键发版入口：只对项目根自带 deploy/release.mjs 的 git 项目显示
          canRelease:
            repo.type === 'git' && fs.existsSync(path.join(repo.root, 'deploy', 'release.mjs')),
          // 本地打包入口：有打包脚本的 git 项目（没有远程、没接入发版也能用）
          canLocalBuild: repo.type === 'git' && detectBuildScript(repo.root) !== null,
          // 是否支持修改文件权限（Linux/WSL 才有 Unix 权限位；Windows 前端隐藏相关入口/提示）
          chmodSupported: process.platform !== 'win32',
          // .git / .svn 并存（同目录或嵌套）：打开后前端据此弹窗提醒核实
          overlap: detectVcsOverlap(repo.cwd) ?? null,
        });
        return true;
      }

      if (p === '/api/git-info') {
        // Git 信息：分支 / 远程 / 上游 / 最近提交
        const { vcs, repo } = vcsOf();
        if (repo.type !== 'git') {
          // 非 Git 仓库
          sendJson(res, 400, { error: t('srv.notGitRepo') });
          return true;
        }
        sendJson(res, 200, await vcs.gitInfo?.());
        return true;
      }

      if (p === '/api/status/full' && ctx.req.method === 'POST') {
        // 用户主动触发的**完整扫描**：范围 = 当前操作范围（打开的子项目；打开根则整仓）。
        // 前端把它当后台任务跑（顶栏任务面板可取消）；请求断开/取消时终止 svn 子进程。
        // 结果缓存 5 分钟，期间列目录/轮询/提交列表都优先用它，不会被浅扫描重新冲掉。
        const { vcs, repo } = vcsOf();
        const scope = currentScope(repo.root);
        const key = `${repo.root}::${scope}`;
        const t0 = Date.now();
        const ac = new AbortController();
        ctx.res.on('close', () => {
          if (!ctx.res.writableEnded) ac.abort();
        });
        let task = fullScanInflight.get(key);
        if (!task) {
          // statusAt 走 execAt，不做 huge 降级判断 —— 这正是"强制全量"的入口。
          // 忽略集合顺带并行采集：同一次用户等待里把标记也补准（`--no-ignore` 限定同范围）。
          task = (async () => {
            const [st] = await Promise.all([
              repo.type === 'svn' && vcs.statusAt
                ? vcs.statusAt(repo.root, scope || undefined, false, ac.signal)
                : vcs.status(scope || undefined),
              repo.type === 'svn' ? collectFullIgnored(repo, scope, ac.signal) : Promise.resolve(),
            ]);
            return st;
          })();
          fullScanInflight.set(key, task);
          void task.finally(() => fullScanInflight.delete(key));
        }
        const items = await task;
        setFullStatus(repo, items);
        sendJson(res, 200, { ok: true, count: items.length, elapsedMs: Date.now() - t0 });
        return true;
      }

      if (p === '/api/status') {
        const { vcs, repo } = vcsOf();
        const force = url.searchParams.get('force') === '1';
        const rel = (url.searchParams.get('dir') ?? '').replace(/^\/+|\/+$/g, '');
        if (!rel) {
          const items = await getStatusCached(repo, force);
          sendJson(res, 200, { items, ...(statusIncompleteOf(repo, vcs) ? { statusIncomplete: true } : {}) });
          return true;
        }
        const abs = path.join(repo.root, rel);
        if (!inRepoRoot(repo.root, abs)) {
          sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
          return true;
        }
        const items = await statusOfDir(vcs, repo, rel);
        // 范围内直接子目录里的独立工作副本：svn 不能从父 WC 一次提交另一个 WC 的内容，
        // 列表里不会有它们；带回去让前端提示用户去各自目录提交（避免"没有变更文件"的误导）。
        const nestedWcDirs: string[] = [];
        const rootReal = realpathSafe(repo.root);
        try {
          for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
            if (!e.isDirectory()) continue;
            if (!fs.existsSync(path.join(abs, e.name, '.svn'))) continue;
            const cw = (await vcs.wcRootOf?.(path.join(abs, e.name))) ?? null;
            if (!cw) continue;
            const cRel = path.relative(rootReal, cw).split(path.sep).join('/');
            // 父 WC 自己能看到内部变更时（部分 svn 客户端会递归进嵌套 WC），列表已经覆盖，
            // 不必再提示"不在此列表"——避免提示与列表自相矛盾
            if (cRel && !cRel.startsWith('..') && !items.some((i) => i.path.startsWith(cRel + '/'))) {
              nestedWcDirs.push(cRel);
            }
          }
        } catch {
          /* 探测失败：不给提示不影响提交 */
        }
        sendJson(res, 200, {
          items,
          ...(nestedWcDirs.length ? { nestedWcDirs } : {}),
          ...(statusIncompleteOf(repo, vcs) ? { statusIncomplete: true } : {}),
        });
        return true;
      }

      if (p === '/api/revision-download' && ctx.req.method === 'GET') {
        // 「下载此版本」：文件 → 该版本的原始字节；目录 → 该提交在该目录下**改动过**的文件的 zip。
        // 删除的文件在该版本里已不存在（git show / svn cat 拿不到），跳过不打包。
        const { vcs, repo } = vcsOf();
        const rev = (url.searchParams.get('rev') || '').trim();
        const rel = (url.searchParams.get('path') || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        const isDir = url.searchParams.get('mode') === 'dir';
        if (!rev) {
          // 缺少版本号
          sendJson(res, 400, { error: t('srv.missingRev') });
          return true;
        }
        const abs = path.resolve(repo.root, rel);
        if (!inRepoRoot(repo.root, abs)) {
          sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
          return true;
        }
        const short = repo.type === 'svn' ? `r${rev}` : rev.slice(0, 7);
        const base = path.basename(abs) || 'repo';
        /** 文件名里的非法字符换成下划线（Windows 保存框不接受） */
        const safeName = (s: string): string => s.replace(/[\\/:*?"<>|]/g, '_');
        /** check=1：只做校验、返回文件名/大小，不传内容。
         *  前端先探这一下再触发下载 —— 否则该版本没有可下载内容时，浏览器会把
         *  JSON 错误当成文件下载下来（用户看到的是 revision-download.json）。 */
        const check = url.searchParams.get('check') === '1';

        if (!isDir) {
          const r = await vcs.fileAtRevision?.(rev, rel);
          if (!r?.ok || !r.buf) {
            // 该版本里没有这个文件（可能是该提交里被删除）
            sendJson(res, 404, { error: r?.message || t('srv.fileNotFoundAtRev', { rev }) });
            return true;
          }
          const ext = path.extname(base);
          const name = `${path.basename(base, ext)}@${short}${ext}`;
          if (check) {
            sendJson(res, 200, { name: safeName(name), size: r.buf.length });
            return true;
          }
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Length': r.buf.length,
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(safeName(name))}`,
            'Cache-Control': 'no-store',
          });
          res.end(r.buf);
          return true;
        }

        const changed = (await vcs.changedAtRevision?.(rev, rel)) ?? [];
        const files = changed.filter((c) => c.action !== 'D');
        if (files.length === 0) {
          // 没有可下载的文件（该提交在这一目录下可能只有删除）
          sendJson(res, 404, { error: t('srv.noFilesAtRev') });
          return true;
        }
        if (check) {
          // 目录的 check 只跑一次 log 拿文件数，不逐个读内容
          sendJson(res, 200, { name: safeName(`${base}@${short}.zip`), files: files.length });
          return true;
        }
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svngit-rev-'));
        try {
          let n = 0;
          for (const c of files) {
            const r = await vcs.fileAtRevision?.(rev, c.path);
            if (!r?.ok || !r.buf) continue; // 该文件在这一版读不到：跳过，不让整包失败
            const sub = rel && c.path.startsWith(`${rel}/`) ? c.path.slice(rel.length + 1) : c.path;
            const dst = path.resolve(tmp, sub);
            // 路径越界防护：VCS 给的路径理论上都在仓库内，仍按解析后的绝对路径再挡一次
            if (!dst.startsWith(path.resolve(tmp) + path.sep)) continue;
            fs.mkdirSync(path.dirname(dst), { recursive: true });
            fs.writeFileSync(dst, r.buf);
            n++;
          }
          if (n === 0) {
            // 没有可下载的文件（该提交在这一目录下可能只有删除）
            sendJson(res, 404, { error: t('srv.noFilesAtRev') });
            return true;
          }
          await streamZip(res, tmp, safeName(`${base}@${short}.zip`));
          return true;
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
      }

      if (p === '/api/log') {
        const { vcs, repo } = vcsOf();
        const pathRel = url.searchParams.get('path') || undefined;
        // 路径越界校验：svn log 会把 ../ 解析到仓库外的其他工作副本
        if (pathRel && !inRepoRoot(repo.root, path.resolve(repo.root, pathRel))) {
          sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
          return true;
        }
        // limit 缺省 200（首屏）；显式 limit=0 → 全量。offset=已加载条数（git --skip 续拉）；afterRev=已加载最老版本（svn -r rev-1:1 续拉）
        const limitRaw = url.searchParams.get('limit');
        const limit = limitRaw === null ? 200 : Number(limitRaw);
        const offset = Number(url.searchParams.get('offset') ?? 0) || 0;
        const afterRev = url.searchParams.get('afterRev') || undefined;
        // 日志（svn 不做总数探测——无轻量接口，全量 -q 会拖慢首次加载；git rev-list 秒级精确）
        const logs = await vcs.log(limit, pathRel, offset, afterRev);
        let total = 0;
        if (repo.type === 'git') {
          try {
            const info = (await vcs.logTotal?.(pathRel)) ?? { count: 0, exact: true };
            total = info.count;
          } catch {
            /* 探测失败不阻断历史列表 */
          }
        }
        const totalGt = false;
        let unpushed: string[] = [];
        if (repo.type === 'git') {
          try {
            unpushed = (await vcs.unpushed?.()) ?? [];
          } catch {
            /* 计算失败不阻断历史列表 */
          }
        }
        sendJson(res, 200, { logs, unpushed, total, totalGt });
        return true;
      }

      if (p === '/api/diff') {
        const { vcs, repo } = vcsOf();
        const pathRel = url.searchParams.get('path') || undefined;
        // 路径越界校验：svn diff 会把 ../ 解析到仓库外的其他工作副本
        if (pathRel && !inRepoRoot(repo.root, path.resolve(repo.root, pathRel))) {
          sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
          return true;
        }
        if (pathRel && isBinaryFile(pathRel)) {
          // 二进制文件（{path}），不支持文本对比
          sendJson(res, 200, { ok: false, output: '', error: t('srv.binaryNoDiff', { path: pathRel }) });
          return true;
        }
        const a = url.searchParams.get('a') || undefined;
        const b = url.searchParams.get('b') || undefined;
        const d = await vcs.diff(a, b, pathRel);
        let output = d.output;
        // git 工作区模式：合并暂存区改动（否则已 git add 的修改行不会标记）
        if (repo.type === 'git' && !a && !b) {
          const staged = await vcs.diffStaged?.(pathRel);
          if (staged?.ok && staged.output.trim()) output = output + (output ? '\n' : '') + staged.output;
        }
        sendJson(res, 200, { ...d, output });
        return true;
      }

      if (p === '/api/remotes') {
        const { repo, vcs } = vcsOf();
        if (repo.type !== 'git') {
          sendJson(res, 200, { remotes: [] });
          return true;
        }
        const remotes = (await vcs.remoteList?.()) ?? [];
        sendJson(res, 200, { remotes });
        return true;
      }

  return false;
}
