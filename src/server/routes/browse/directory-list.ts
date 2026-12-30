/** 目录列表端点：未版本化文件、过滤树、工作副本目录浏览。
 *  只读：把磁盘目录与版本库状态合并后返回给前端。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeGitIgnoreChecker } from '../../../vcs/ignore.js';
import { detectRepo } from '../../../vcs/detect.js';
import { compareName } from '../../../shared/types.js';
import { run } from '../../../vcs/exec.js';
import { inRepoRoot, realpathSafe } from '../../path-safety.js';
import { sendJson, type Ctx } from '../../http/response.js';
import { fullIgnoredSet, fullStatusItems, fullStatusValid, getStatusCached, vcsOf } from '../../repo-context.js';
import { currentScope } from '../../viewer-context.js';
import { MSG_OUT_OF_SCOPE } from '../../errors.js';
import { CODES_ORDER, CODE_RANK } from '../../../vcs/status-codes.js';
import { t } from '../../../shared/i18n/index.js';
import { fileMeta, modeOctal, ownerText, permText, accessFlags, permClassOf } from '../../file-metadata.js';

/** 忽略检测（svn status --no-ignore）的输出上限：超过就不解析。
 *  它只用来把被忽略的条目标成 I，而超大工作副本上这个扫描有 5MB+、解析要秒级——收益不值。
 *  实测参考：正常仓库几十 KB；某 35 万文件的工作副本 5.6MB / 4.3 万行。 */
const MAX_IGNORE_SCAN_BYTES = 1024 * 1024;

/** 独立工作副本的状态聚合：按它自己的版本化变更取最高码 + 变更数
 *  （内部未版本化 ? 不计入数量；它不影响目录"干净/有改动"的判定）。 */
/** 直接子目录里是否是**独立检出的工作副本**，是则返回它自身 WC 的状态聚合。
 *  父 WC 可能把它报成 ?（未版本化），也可能完全不给条目（稀疏/排除后视为正常目录节点，
 *  且 svn status 不递归进去）——后者是用户实报「父目录角标 M 几秒后消失」的根源：
 *  父级聚合拿不到内部变更，deep 刷新就用空结果把角标冲掉了。
 *  预筛用 `.svn` 存在性（零进程成本），命中后才探测 wc-root + 在它自己的 WC 里查状态。 */
async function nestedWcOf(
  vcs: {
    wcRootOf?: (p: string) => Promise<string | null>;
    statusAt?: (root: string, rel?: string, shallow?: boolean) => Promise<{ code: string }[]>;
  },
  rootReal: string,
  childAbs: string,
): Promise<{ agg: ReturnType<typeof aggregateNestedWc>; cwRel: string } | null> {
  if (!vcs.wcRootOf || !vcs.statusAt) return null;
  if (!fs.existsSync(path.join(childAbs, '.svn'))) return null;
  try {
    const cw = await vcs.wcRootOf(childAbs);
    if (!cw || cw === rootReal) return null;
    const cwRel = path.relative(rootReal, cw).split(path.sep).join('/');
    if (!cwRel || cwRel.startsWith('..')) return null;
    return { agg: aggregateNestedWc(await vcs.statusAt(cw)), cwRel };
  } catch {
    return null;
  }
}

/** 符号链接展示信息（/api/fs 返回给前端标链环 + 悬浮看目标） */
interface SymlinkInfo {
  isSymlink: true;
  /** 链接指向的目标路径（readlink 原样，去掉 Windows 的 \\?\ / \??\ 设备前缀） */
  linkTarget?: string;
  /** 目标不存在（失效链接）：stat 跟随失败，条目仍保留展示 */
  linkBroken?: boolean;
}

/** 采集符号链接信息：是否链接由 readdir 的 Dirent 给出（省一次 lstat）；
 *  targetStat 为 null 表示跟随链接 stat 失败 → 判为失效链接。
 *  Windows 的目录联接（junction）同样被 Dirent 标成符号链接，一并生效。 */
function symlinkInfoOf(absPath: string, isLink: boolean, targetStat: fs.Stats | null): SymlinkInfo | null {
  if (!isLink) return null;
  let linkTarget: string | undefined;
  try {
    linkTarget = fs.readlinkSync(absPath).replace(/^(\\\\\?\\|\\\?\?\\)/, '');
  } catch {
    /* 读不到目标路径：仍标成链接，只是悬浮提示里没有目标 */
  }
  return {
    isSymlink: true,
    ...(linkTarget ? { linkTarget } : null),
    ...(targetStat ? null : { linkBroken: true }),
  };
}

function aggregateNestedWc(st: { code: string }[]): { code: string; codes?: string[]; count?: number; unversioned: number } {
  const ops = new Set<string>();
  let count = 0;
  let unversioned = 0;
  for (const s of st) {
    if (s.code === '?') {
      unversioned++;
      continue;
    }
    if (!s.code || s.code === ' ' || s.code === 'X') continue;
    count++;
    ops.add(s.code);
  }
  let best = '';
  for (const c of ops) if ((CODE_RANK[c] ?? -1) > (CODE_RANK[best] ?? -1)) best = c;
  return {
    code: best,
    codes: ops.size ? [...ops].sort((a, b) => CODES_ORDER.indexOf(a) - CODES_ORDER.indexOf(b)) : undefined,
    count: count || undefined,
    unversioned,
  };
}

/** 修改时间格式化: "2026/8/23 11:17"（不同于 toLocaleString.slice 会留下尾冒号） */
function fmtMtime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, url } = ctx;
  const p = url.pathname;

  // 文件权限详情：详情面板选中时按需查询（列表条目已带权限位/所有者，悬浮不请求）。
  // 可读/可写按**服务进程用户**判断（fs.access），比只看 mode 位更准（ACL/挂载也会影响）。
  if (p === '/api/file-stat' && req.method === 'GET') {
    const { repo } = vcsOf();
    const rel = String(url.searchParams.get('path') ?? '');
    const abs = rel && !path.isAbsolute(rel) ? path.resolve(repo.root, rel) : '';
    if (!abs || !inRepoRoot(repo.root, abs)) {
      sendJson(res, 403, { error: MSG_OUT_OF_SCOPE() });
      return true;
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      sendJson(res, 404, { error: t('srv.fileNotFound') });
      return true;
    }
    const can = (mode: number) => {
      try {
        fs.accessSync(abs, mode);
        return true;
      } catch {
        return false;
      }
    };
    const euid = typeof process.geteuid === 'function' ? process.geteuid() : null;
    let currentUser = '';
    try {
      currentUser = os.userInfo().username;
    } catch {
      currentUser = euid !== null ? String(euid) : '';
    }
    sendJson(res, 200, {
      ok: true,
      isDir: st.isDirectory(),
      size: st.size,
      mtime: fmtMtime(st.mtimeMs),
      // Windows 没有 Unix 权限位/所有者；可读可写仍按 fs.access 判断
      supported: process.platform !== 'win32',
      perm: permText(st),
      owner: ownerText(st),
      mode: modeOctal(st),
      readable: can(fs.constants.R_OK),
      writable: can(fs.constants.W_OK),
      executable: can(fs.constants.X_OK),
      // 非所有者且非 root：改权限需要 sudo 提权（前端弹密码框提示用）
      needSudo: process.platform !== 'win32' && euid !== null && euid !== 0 && st.uid !== euid,
      currentUser,
      permClass: permClassOf(st),
    });
    return true;
  }

  if (p === '/api/new-files') {
    // 目录及所有子目录中的未版本化文件（'?' 条目；目录条目递归展开内部文件）。
    // 用于筛选"仅新文件"时平铺列出全部新文件，双击跳转定位
    const { repo } = vcsOf();
    const dir = url.searchParams.get('dir') || '';
    const prefix = dir ? dir + '/' : '';
    const items = (await getStatusCached(repo, false)) as { path: string; code: string; isDir: boolean }[];
    const files: { path: string }[] = [];
    const seen = new Set<string>();
    const walkDir = (relDir: string) => {
      let names: string[];
      try {
        names = fs.readdirSync(path.join(repo.root, relDir));
      } catch {
        return;
      }
      for (const n of names) {
        if (n === '.svn' || n === '.git') continue;
        const base = relDir.replace(/\/+$/, ''); // 防御性去尾斜杠（如 "?? dir/"）
        const rel = base ? `${base}/${n}` : n;
        if (seen.has(rel)) continue;
        const abs = path.join(repo.root, rel);
        let st: fs.Stats;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        seen.add(rel);
        if (st.isDirectory()) walkDir(rel);
        else files.push({ path: rel });
      }
    };
    for (const it of items) {
      if (it.code !== '?' || !it.path.startsWith(prefix) || seen.has(it.path)) continue;
      seen.add(it.path);
      if (it.isDir) walkDir(it.path);
      else files.push({ path: it.path });
    }
    files.sort((a, b) => compareName(a.path, b.path));
    sendJson(res, 200, { files });
    return true;
  }

  if (p === '/api/filtered-tree') {
    // 过滤后的树：目录及子目录中，状态码匹配的条目按目录层级构建树（'?' 目录展开内部全部文件）。
    // 供"仅修改/仅新文件/仅删除"过滤在树视图展示
    const { repo } = vcsOf();
    const dir = url.searchParams.get('dir') || '';
    const codes = new Set((url.searchParams.get('codes') || '').split(',').filter(Boolean));
    const prefix = dir ? dir + '/' : '';
    const items = (await getStatusCached(repo, false)) as { path: string; code: string; isDir: boolean }[];
    interface TNode {
      name: string;
      path: string;
      isDir: boolean;
      code: string;
      /** 文件大小（目录 0）与修改时间（目录空）——供悬浮卡片展示 */
      size?: number;
      mtime?: string;
      readable?: boolean;
      writable?: boolean;
      children: TNode[];
    }
    const root: TNode[] = [];
    const map = new Map<string, TNode>();
    const ensureDir = (rel: string): TNode => {
      let n = map.get(rel);
      if (!n) {
        n = { name: rel.split('/').pop() || rel, path: rel, isDir: true, code: '', children: [] };
        const dAbs = path.join(repo.root, rel);
        try {
          if (fs.existsSync(dAbs)) Object.assign(n, accessFlags(dAbs));
        } catch {
          /* ignore */
        }
        map.set(rel, n);
        const i = rel.lastIndexOf('/');
        if (i < 0) root.push(n);
        else ensureDir(rel.slice(0, i)).children.push(n);
      }
      return n;
    };
    const pushFile = (rel: string, code: string) => {
      const i = rel.lastIndexOf('/');
      const parent = i < 0 ? null : ensureDir(rel.slice(0, i));
      const arr = parent ? parent.children : root;
      if (!map.has(rel)) {
        const n: TNode = { name: rel.split('/').pop() || rel, path: rel, isDir: false, code, children: [] };
        // 大小/修改时间: 供过滤视图的悬浮卡片展示（与 /api/fs 一致）
        try {
          const fAbs = path.join(repo.root, rel);
          const st = fs.statSync(fAbs);
          n.size = st.size;
          n.mtime = fmtMtime(st.mtimeMs);
          Object.assign(n, accessFlags(fAbs));
        } catch {
          /* ignore */
        }
        map.set(rel, n);
        arr.push(n);
      }
    };
    // 忽略判定（与 /api/fs 同一套：直接问 git）
    const gitIgnore = makeGitIgnoreChecker(repo.root);
    // '?' 目录：递归展开内部全部文件（未版本化目录内的所有内容都是新文件）
    const walkUnversionedDir = async (relDir: string) => {
      let names: string[];
      try {
        names = fs.readdirSync(path.join(repo.root, relDir));
      } catch {
        return;
      }
      for (const n of names) {
        if (n === '.svn' || n === '.git') continue;
        // 被忽略（如 dist/、node_modules/）→ 不视为新文件，跳过
        if (await gitIgnore.isIgnored(relDir, n)) continue;
        const base = relDir.replace(/\/+$/, '');
        const rel = base ? `${base}/${n}` : n;
        const abs = path.join(repo.root, rel);
        let st: fs.Stats;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        if (st.isDirectory()) {
          // 递归子目录：未版本化目录内的子目录同为未版本化，'?'
          const sub = ensureDir(rel);
          sub.code = '?';
          await walkUnversionedDir(rel);
        } else pushFile(rel, '?');
      }
    };
    for (const it of items) {
      if (!it.path.startsWith(prefix) || !codes.has(it.code)) continue;
      if (it.code === '?' && it.isDir) {
        // 未版本化目录（如 git status 的 "?? dir/" 聚合条目）：目录自身显示 '?'，展开内部全部文件
        const d = ensureDir(it.path);
        d.code = '?';
        await walkUnversionedDir(it.path);
      } else if (it.isDir) {
        // 目录自身有状态码（svn 目录 M/A/D 等）：容器节点用其状态码，而非一律显示无状态
        ensureDir(it.path).code = it.code;
      } else {
        pushFile(it.path, it.code);
      }
    }
    // 排序：目录在前，名称排序
    const sortTree = (nodes: TNode[]) => {
      nodes.sort((a, b) => Number(b.isDir) - Number(a.isDir) || compareName(a.name, b.name));
      for (const n of nodes) sortTree(n.children);
    };
    sortTree(root);
    sendJson(res, 200, { tree: root });
    return true;
  }

  if (p === '/api/fs-status') {
    // 当前目录浅状态轮询（供前端每 30 秒刷新外部修改的 M）：
    // svn 用 status -N（毫秒级，不会像全量 status 那样卡 1.8s）；
    // git 没有 -N，走全量 status 后只保留直接子项。
    const { vcs, repo } = vcsOf();
    const rel = url.searchParams.get('dir') ?? '';
    const abs = path.join(repo.root, rel);
    if (!inRepoRoot(repo.root, abs)) {
      sendJson(res, 403, { error: MSG_OUT_OF_SCOPE() });
      return true;
    }
    let items: { path: string; code: string; codes?: string[]; count?: number; treeConflicted?: boolean; nestedWc?: boolean }[] = [];
    /** 当前范围内树冲突条数：两阶段加载的第二阶段据此点亮横幅（light 数据里没有这个字段） */
    let treeConflicts = 0;
    /** 当前目录自身未版本化（父工作副本没跟踪它）：前端把所有条目标成 ?，任意深度都成立 */
    let dirSelf: '?' | undefined;
    const deep = url.searchParams.get('deep') === '1';
    if (repo.type === 'svn' && vcs.statusShallow) {
      // 嵌套/独立工作副本：用它自己的工作副本根查状态（父 WC 的 status 不会进入别人的 WC）。
      // 不存在的路径（未 add / 被排除）→ 整个目录未版本化，直接告诉前端。
      const rootReal = realpathSafe(repo.root);
      let wcRoot: string | null = null; // 非空 = 用这个嵌套工作副本根查状态
      let wcRel = '';
      if (rel && vcs.wcRootOf) {
        const raw = await vcs.wcRootOf(abs);
        if (!raw) dirSelf = '?'; // 本地不是工作副本的一部分（未 add / 被排除）
        else if (raw !== rootReal) {
          const r = path.relative(rootReal, raw).split(path.sep).join('/');
          if (r && !r.startsWith('..')) {
            wcRoot = raw;
            wcRel = r;
          }
        }
      }
      // 用户点过「完整扫描」：结果缓存 5 分钟，这里优先用它 —— 否则 deep 刷新又会跑一次
      // 全量/浅扫，轮询还会把完整角标冲回浅结果。嵌套 WC 内部仍按它自己的 WC 查（缓存不含其内部）。
      const fullList = fullStatusItems(repo) as { path: string; code: string; treeConflicted?: boolean }[] | null;
      const fullPrefix = rel ? rel + '/' : '';
      const fromFull = fullList
        ? fullList.filter((i) => {
            if (i.path === rel || !i.path.startsWith(fullPrefix)) return false;
            if (deep) return true;
            return !i.path.slice(fullPrefix.length).includes('/');
          })
        : null;
      // deep：查当前目录子树（42ms 级），用于把深层 M 聚合到直接子目录；
      // 不 deep：只查直接子项，供 30 秒轮询用。
      const list =
        wcRoot && vcs.statusAt
          ? (
              await vcs.statusAt(wcRoot, rel === wcRel ? undefined : rel.slice(wcRel.length + 1), !deep)
            ).map((i) => ({ ...i, path: `${wcRel}/${i.path}` }))
          : fromFull
            ? fromFull
            : deep
              ? await vcs.status(rel)
              : await vcs.statusShallow(rel);
      items = list.map((i) => ({
        path: i.path,
        code: i.code,
        ...(i.treeConflicted ? { treeConflicted: true } : {}),
      }));
      treeConflicts = list.filter((i) => i.treeConflicted).length;
      // 父 WC 认为是未版本化的**直接子目录**里，有些其实是独立检出的工作副本（自己的 .svn）。
      // 外层列表没有完整数据可补，这里不识别就会把有效工作副本标成 ?（用户实报）。
      // 另外有些独立 WC 在父 WC 里是**正常目录节点**（稀疏/排除后单独检出）：父 WC 不给条目，
      // svn status 也不递归进去 —— 父级聚合拿不到内部 M，返回上级后角标会被 deep 刷新冲掉
      // （用户实报：M 几秒后消失）。两类都按它自己的 WC 查。
      if (deep && vcs.wcRootOf && vcs.statusAt) {
        const selfPrefix = rel ? rel + '/' : '';
        for (let idx = 0; idx < items.length; idx++) {
          const it = items[idx]!;
          if (it.code !== '?') continue;
          const seg = it.path.slice(selfPrefix.length);
          if (!seg || seg.includes('/')) continue; // 只看直接子项
          const r = await nestedWcOf(vcs, rootReal, path.join(repo.root, it.path));
          if (r && r.cwRel === it.path) {
            items[idx] = { path: it.path, code: r.agg.code, codes: r.agg.codes, count: r.agg.count, nestedWc: true };
          }
        }
        // 父 WC 里**没有条目的独立 WC**：条目不会出现在上面 items 里，只能从磁盘直接子目录探测
        let children: string[] = [];
        try {
          children = fs
            .readdirSync(abs, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => e.name);
        } catch {
          children = [];
        }
        for (const name of children) {
          const childRel = selfPrefix + name;
          if (items.some((i) => i.path === childRel)) continue;
          const r = await nestedWcOf(vcs, rootReal, path.join(abs, name));
          if (!r || r.cwRel !== childRel) continue;
          // 父 WC 自己会递归进嵌套 WC 时（部分 svn 客户端），items 里已有内部文件条目：
          // 折叠成目录聚合一条，避免前端把同一变更既按文件又按目录重复计一次
          items = items.filter((i) => !i.path.startsWith(childRel + '/'));
          items.push({ path: childRel, code: r.agg.code, codes: r.agg.codes, count: r.agg.count, nestedWc: true });
        }
      }
    } else {
      const all = (await getStatusCached(repo, true, rel)) as { path: string; code: string }[];
      // 当前目录是否落在未跟踪目录内（含自身）：git 把未跟踪目录折叠成一条 "?? dir/"
      // （内部文件不单列）。只按前缀过滤会得到空数组 → 进入目录后的刷新补不到状态，
      // 预加载缓存里的空 code 会一直渲染成干净 √（用户实报「未跟踪目录里的文件显示 √」）。
      // 这种情况直接读盘列直接子项，统一按 '?' 返回（与 /api/fs 的 dirSelf 语义一致）。
      let unversionedSubtree = false;
      let acc = '';
      for (const part of rel ? rel.split('/') : []) {
        acc = acc ? `${acc}/${part}` : part;
        if (all.some((i) => i.path === acc && i.code === '?')) {
          unversionedSubtree = true;
          break;
        }
      }
      if (unversionedSubtree) {
        const gitIgnore = makeGitIgnoreChecker(repo.root);
        let names: string[] = [];
        try {
          names = fs.readdirSync(abs);
        } catch {
          /* 读不到：按空处理 */
        }
        for (const n of names) {
          if (n === '.git' || n === '.svn') continue;
          // 被忽略的条目不属于未跟踪范围（前端保留 /api/fs 给的 I）
          if (await gitIgnore.isIgnored(rel, n)) continue;
          items.push({ path: `${rel}/${n}`, code: '?' });
        }
      } else {
        const prefix = rel ? rel + '/' : '';
        items = all
          .filter((i) => {
            if (i.path === rel || !i.path.startsWith(prefix)) return false;
            // deep：保留整棵子树，交给前端按前缀把深层状态聚合到直接子目录
            // （根目录也要能显示"内部有修改"，否则浏览视图根下目录永远显示 ✓）
            if (deep) return true;
            return !i.path.slice(prefix.length).includes('/');
          })
          .map((i) => ({ path: i.path, code: i.code }));
        // git 不跟踪目录：空目录根本不会出现在 status 里（/api/fs 完整数据有同样兜底，这里也必须补，
        // 否则根目录 light 加载 + /api/fs-status 补状态后，新建空文件夹 code 为空 → 显示成干净的 ✓）。
        const gitIgnore = makeGitIgnoreChecker(repo.root);
        let childDirs: string[] = [];
        try {
          childDirs = fs
            .readdirSync(abs, { withFileTypes: true })
            .filter((e) => e.isDirectory())
            .map((e) => e.name);
        } catch {
          childDirs = [];
        }
        for (const name of childDirs) {
          if (name === '.git' || name === '.svn') continue;
          const childRel = rel ? `${rel}/${name}` : name;
          if (items.some((i) => i.path === childRel)) continue;
          try {
            if (fs.readdirSync(path.join(abs, name)).length > 0) continue;
          } catch {
            continue;
          }
          if (await gitIgnore.isIgnored(rel, name)) continue;
          items.push({ path: childRel, code: '?' });
        }
        // 被忽略条目（I）：git status 默认不报 ignored（要 --ignored 才报），而仓库根目录不拉
        // /api/fs 完整数据（整仓 status 太大），被忽略的文件/目录在 fs-status 里补不上 I 就会被
        // 渲染成「干净 ✓」（用户实报：根目录 record/ 里只有被 .gitignore 的 record.md 命中，却显示 √）。
        // 只补当前目录的直接子项（目录角标聚合只用变更码，深层被忽略项不参与）。
        // 忽略判定按目录缓存，先把「当前目录 + 无状态子目录」合批预取，避免每项各 spawn 一次 git。
        const rest: { name: string; childRel: string; isDir: boolean }[] = [];
        try {
          for (const name of fs.readdirSync(abs)) {
            if (name === '.git' || name === '.svn') continue;
            const childRel = rel ? `${rel}/${name}` : name;
            // 已有状态条目（已跟踪/未跟踪/变更）或子树里有条目 → 不是忽略项，绝不标 I
            if (items.some((i) => i.path === childRel || i.path.startsWith(childRel + '/'))) continue;
            let isDir = false;
            try {
              isDir = fs.statSync(path.join(abs, name)).isDirectory();
            } catch {
              /* 失效软链等读不到：只按名字判忽略 */
            }
            rest.push({ name, childRel, isDir });
          }
        } catch {
          /* 目录读不到：不补 I */
        }
        if (rest.length > 0) {
          await gitIgnore.prefetch([rel, ...rest.filter((r) => r.isDir).map((r) => r.childRel)]);
          for (const r of rest) {
            let ignored = await gitIgnore.isIgnored(rel, r.name);
            // 目录名没被规则命中、但内部条目全部被忽略（如 .claude/ 只含 *.local.json）→ 整体 I
            // （与 /api/fs 完整数据同口径；record/ 里只有一个被忽略的 record.md 就靠这一条）
            if (!ignored && r.isDir) ignored = await gitIgnore.allIgnored(r.childRel);
            if (ignored) items.push({ path: r.childRel, code: 'I' });
          }
        }
      }
    }
    sendJson(res, 200, {
      items,
      treeConflicts,
      ...(dirSelf ? { dirSelf } : {}),
      // 超大工作副本且没有完整扫描：角标可能不含子目录内部变更（前端显示「完整扫描」横幅）。
      // 只在打开仓库根（scope 为空）时提示——子项目/子目录的 status 已按路径全量，角标是完整的。
      ...((currentScope(repo.root) === '') && (vcs.isHugeWc?.() ?? false) && !fullStatusValid(repo)
        ? { statusIncomplete: true }
        : {}),
    });
    return true;
  }

  if (p === '/api/fs') {
    // 工作副本文件夹浏览：磁盘目录 + 状态匹配
    const { vcs, repo } = vcsOf();
    const rel = url.searchParams.get('dir') ?? '';
    const force = url.searchParams.get('force') === '1';
    const abs = path.join(repo.root, rel);
    if (!inRepoRoot(repo.root, abs)) {
      sendJson(res, 403, { error: MSG_OUT_OF_SCOPE() });
      return true;
    }
    // 目录项目：当前浏览目录若处于 SVN/Git 工作副本内（与「打开项目」弹窗同一识别：向上找 .git/.svn），
    // 返回给前端弹横幅提示可用此目录打开成项目；已是 svn/git 项目时为 null（不提示）
    const detectedRepo = repo.type === 'dir' ? detectRepo(abs) : null;
    // light=1：预加载专用，只读磁盘目录结构，不查 SVN/Git 状态。
    // 大 SVN 工作副本每个目录都跑一遍全量 svn status / status --no-ignore，是预加载慢的主因；
    // 状态徽标等用户真正进入目录时由正常请求补齐，目录树缓存照样秒开。
    if (url.searchParams.get('light') === '1') {
      let dirEntries: fs.Dirent[];
      try {
        dirEntries = fs.readdirSync(abs, { withFileTypes: true });
      } catch (err) {
        sendJson(res, 500, { error: t('srv.readDirFailed', { msg: (err as Error).message }) });
        return true;
      }
      const dirs: string[] = [];
      const files: string[] = [];
      const meta = new Map<string, { size: number; mtime: string; perm?: string; owner?: string; mode?: number; readable?: boolean; writable?: boolean } & Partial<SymlinkInfo>>();
      for (const ent of dirEntries) {
        const n = ent.name;
        const p = path.join(abs, n);
        let st: fs.Stats | null = null;
        try {
          st = fs.statSync(p);
        } catch {
          /* 可能是失效的符号链接，下面按 linkBroken 判定是否保留 */
        }
        const link = symlinkInfoOf(p, ent.isSymbolicLink(), st);
        if (!st) {
          if (!link?.linkBroken) continue;
          try {
            st = fs.lstatSync(p);
          } catch {
            continue;
          }
        }
        meta.set(n, { size: link?.linkBroken ? 0 : st.size, mtime: fmtMtime(st.mtimeMs), ...fileMeta(st), ...accessFlags(p), ...(link ?? null) });
        if (st.isDirectory()) {
          dirs.push(n);
        } else {
          files.push(n);
        }
      }
      dirs.sort(compareName);
      files.sort(compareName);
      const entries = [
        // 目录：size 保持 0（不统计目录大小），mtime 用目录自身的修改时间（列表「修改时间」列）
        ...dirs.map((name) => {
          const m = meta.get(name)!;
          return { name, isDir: true, size: 0, mtime: m.mtime, code: '', perm: m.perm, owner: m.owner, mode: m.mode, readable: m.readable, writable: m.writable, isSymlink: m.isSymlink, linkTarget: m.linkTarget, linkBroken: m.linkBroken };
        }),
        ...files.map((name) => {
          const m = meta.get(name)!;
          return { name, isDir: false, size: m.size, mtime: m.mtime, code: '', perm: m.perm, owner: m.owner, mode: m.mode, readable: m.readable, writable: m.writable, isSymlink: m.isSymlink, linkTarget: m.linkTarget, linkBroken: m.linkBroken };
        }),
      ];
      sendJson(res, 200, { dir: rel, abs, root: repo.root, entries, ...(detectedRepo ? { detectedRepo } : {}) });
      return true;
    }
    // 嵌套/独立工作副本识别：父工作副本不跟踪它（父级 status 报 ?），但它本地有自己的 .svn，
    // 内部是正常版本化的。这种目录的状态必须用**它自己的工作副本根**查，否则内部会被当成未版本化。
    const rootReal = realpathSafe(repo.root);
    let statusRoot = rootReal;
    let statusRootRel = ''; // 查询根相对仓库根（'' = 父工作副本）
    let nestedWc = false;
    let selfWcRoot: string | null = null;
    if (repo.type === 'svn' && vcs.wcRootOf && vcs.statusAt) {
      selfWcRoot = await vcs.wcRootOf(abs);
      if (selfWcRoot && selfWcRoot !== rootReal) {
        const r = path.relative(rootReal, selfWcRoot).split(path.sep).join('/');
        if (r && !r.startsWith('..')) {
          statusRoot = selfWcRoot;
          statusRootRel = r;
          nestedWc = true;
        }
      }
    }
    const items = (
      nestedWc && vcs.statusAt
        ? (
            await vcs.statusAt(
              statusRoot,
              rel === statusRootRel ? undefined : rel.slice(statusRootRel.length + 1),
            )
          ).map((i) => ({ ...i, path: `${statusRootRel}/${i.path}` }))
        : await getStatusCached(repo, force, rel)
    ) as { path: string; code: string; isDir: boolean; treeConflicted?: boolean; origPath?: string }[];
    const entries: ({ name: string; isDir: boolean; size: number; mtime: string; code: string; origPath?: string; count?: number; codes?: string[]; unversionedCount?: number; miss?: boolean; treeConflicted?: boolean; innerTreeConflict?: boolean; nestedWc?: boolean; readable?: boolean; writable?: boolean } & Partial<SymlinkInfo>)[] = [];
    let dirEntries: fs.Dirent[];
    try {
      dirEntries = fs.readdirSync(abs, { withFileTypes: true });
    } catch (err) {
      // 无法读取目录: {msg}
      sendJson(res, 500, { error: t('srv.readDirFailed', { msg: (err as Error).message }) });
      return true;
    }
    const names = dirEntries.map((d) => d.name);
    const symlinkNames = new Set(dirEntries.filter((d) => d.isSymbolicLink()).map((d) => d.name));
    // 目录/文件分离：提前到这里——下面的忽略合批预取需要子目录清单，
    // 且必须赶在"祖先链忽略判定"之前完成，否则那里又会逐级各自 spawn 一次 git。
    const prefix = rel ? rel + '/' : '';
    const dirs: string[] = [];
    const files: string[] = [];
    /** 符号链接展示信息（目标路径 / 是否失效），key 为条目名；普通条目不在表内 */
    const linkMeta = new Map<string, SymlinkInfo>();
    for (const n of names) {
      const p = path.join(abs, n);
      let st: fs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        // 失效的符号链接（目标不存在）：仍保留条目并标记，避免凭空消失
        if (!symlinkNames.has(n)) continue;
        const link = symlinkInfoOf(p, true, null);
        if (link) linkMeta.set(n, link);
        files.push(n);
        continue;
      }
      const link = symlinkInfoOf(p, symlinkNames.has(n), st);
      if (link) linkMeta.set(n, link);
      (st.isDirectory() ? dirs : files).push(n);
    }
    dirs.sort(compareName);
    files.sort(compareName);
    // 目录自身或其任一祖先未版本化 → 内部全部未版本化
    // （svn status 对嵌套未版本化目录可能只标记最外层，深层需沿祖先链判断）
    let unversionedAncestor = false;
    {
      const parts = rel.split('/');
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        const anc = items.find((i) => i.path === acc);
        if (anc && anc.code === '?') {
          unversionedAncestor = true;
          break;
        }
      }
    }
    // 当前目录自身是否未版本化（父工作副本视角）：
    // - 嵌套工作副本内部（nestedWc）：它是版本化的（状态已用它自己的 WC 根查），不标 ?
    // - 父 WC 内 wc-root 查不到（本地没有 .svn）→ 未 add / 被排除 → ?
    //   （被忽略的目录例外：下面的 ignoredAncestor 会判成 I，dirSelf 要排在它之后再定）
    // 不能用"父级 svn status -N"判断：嵌套 WC 的 -N 不列内部，深层会漏。
    let selfUnversioned = false;
    if (!nestedWc && rel && repo.type === 'svn' && !selfWcRoot) selfUnversioned = true;
    // 祖先目录删除调度（svn delete 目录 → 整树调度删除，status 只列目录行不递归列出内部）：
    // 内部所有条目统一显示 D（随目录从版本库移除），避免外层 D 内层 √ 的误导
    let deletedAncestor = false;
    {
      const parts = rel.split('/');
      let acc = '';
      for (const p of parts) {
        acc = acc ? `${acc}/${p}` : p;
        const anc = items.find((i) => i.path === acc);
        if (anc && anc.code === 'D') {
          deletedAncestor = true;
          break;
        }
      }
    }

    // 忽略规则检测：status 无条目的磁盘文件/目录，若被忽略则标记 'I'
    // （git：直接问 git —— check-ignore 权威判定，子目录 .gitignore/带路径规则/否定规则全归它算；
    //   svn：status --no-ignore 权威判定）
    const gitIgnore = makeGitIgnoreChecker(repo.root);
    // git 忽略判定合批：把「本目录 + 祖先链 + 全部子目录」的忽略判定合并成一次 `git check-ignore`
    // （见 ignore.ts 的 prefetch）。不合批时每个子目录各 spawn 一个 git 进程，Windows 上每次 ~150ms，
    // 根目录十几项就是 2s+——这是"进文件夹要等一会儿"的主因。svn 的忽略走下方 status --no-ignore 集合。
    if (repo.type === 'git') {
      const targets = ['']; // 祖先链（含仓库根）：isIgnoredEntry 逐级判定用
      if (rel) {
        let acc = '';
        for (const part of rel.split('/')) {
          acc = acc ? `${acc}/${part}` : part;
          targets.push(acc);
        }
      }
      for (const d of dirs) targets.push(prefix + d);
      await gitIgnore.prefetch(targets);
    }
    // svn 忽略族：`svn status --no-ignore` 单次全量取 ignored 路径集合（规则来源一律权威：
    // svn:ignore 属性 / 客户端 global-ignores / 服务器端——注意 svn status --xml 默认不含
    // ignored 条目，必须用 plain 文本解析；被忽略目录整体标 I，其内部条目由祖先链判定）
    let svnIgnored: Set<string> | null = null;
    const getSvnIgnored = async (): Promise<Set<string>> => {
      if (!svnIgnored) {
        // 完整扫描时已顺带采集过：直接用（否则完整模式下每次列目录都要重跑 --no-ignore）
        const full = fullIgnoredSet(repo);
        if (full) return full;
        svnIgnored = new Set();
        // 超大工作副本且没有完整扫描：这个全量命令本身就要 0.8s 扫全库（输出 5MB+），而收益只是把被忽略的
        // 条目标成 I——连跑都不值。被忽略的条目会显示为未版本化 ?，提交/还原照常。
        if (vcs.isHugeWc?.() && !fullStatusValid(repo)) return svnIgnored;
        try {
          // 限定到**当前操作范围**（打开子项目时的 scope）：整仓 `--no-ignore` 在大工作副本上
          // 要把全库扫一遍（实测同事的 CWBS-SCA：目录加载 7 秒，主因就是这条），而忽略集合只需要
          // 覆盖当前浏览目录及其子目录/祖先链。浏览目录在范围外（理论上不会）时退回全量，不误标。
          const scope = currentScope(repo.root);
          const args = ['status', '--no-ignore'];
          if (scope && (rel === scope || rel.startsWith(scope + '/'))) args.push(scope);
          const r = await run('svn', args, { cwd: repo.root, timeoutMs: 120_000 });
          if (r.code === 0 && r.stdout.length <= MAX_IGNORE_SCAN_BYTES) {
            for (const line of r.stdout.split('\n')) {
              // 首列 I = ignored；! 列（missing）非忽略，排除；路径可能与列粘连（非 8 列对齐的版本），用正则取尾段
              if (line.startsWith('I')) {
                const m = line.match(/^I\s+(\S.*)$/);
                if (m) svnIgnored.add(m[1]!.trim());
              }
            }
          }
        } catch {
          /* 收集失败：不误标 I */
        }
      }
      return svnIgnored;
    };
    /** 当前仓库忽略判定：svn 用 status 集合（权威）；git 用 git check-ignore（同样权威） */
    const isIgnoredEntry = async (dirRel: string, name: string): Promise<boolean> => {
      if (repo.type === 'svn') {
        return (await getSvnIgnored()).has((dirRel === '' || dirRel === '.' ? '' : dirRel + '/') + name);
      }
      return gitIgnore.isIgnored(dirRel, name);
    };
    // 祖先链上有被忽略目录（如 .gitignore 的 node_modules/）→ 内部所有内容都算忽略（I）
    // （被忽略目录不在 status 条目里，需逐级用忽略规则匹配祖先目录名）
    let ignoredAncestor = false;
    {
      const parts = rel.split('/');
      let acc = '';
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!;
        acc = acc ? `${acc}/${part}` : part;
        const parentOf = path.dirname(acc);
        if (await isIgnoredEntry(parentOf === '.' ? '' : parentOf, part)) {
          ignoredAncestor = true;
          break;
        }
      }
    }
    // 未版本化判定要排在忽略判定之后：忽略目录内部是 I，不能显示成 ?
    const dirSelf = unversionedAncestor || (selfUnversioned && !ignoredAncestor);
    for (const d of dirs) {
      const relDir = prefix + d;
      let code = dirSelf ? '?' : '';
      // 祖先删除调度（含自身）→ 目录随删，优先于规则/无状态判定
      if (deletedAncestor && !code) code = 'D';
      let count: number | undefined;
      let codes: string[] | undefined;
      let unversionedCount = 0;
      // 目录自身在 status 中的条目（如 svn/git 的 '?' 未版本化目录）优先采用。
      // svn 的 dirSelf（整个目录不在版本库/被父 WC 排除）例外：排除过的路径里残留的
      // !/A 等条目只是元数据假象，内部一律按未版本化 ? 显示（用户实报：CWBS-SCA 里出现 ! 4）。
      const self = dirSelf && repo.type === 'svn' ? undefined : items.find((i) => i.path === relDir);
      if (self && self.code !== 'none') code = self.code;
      // 无条目且非未版本化：祖先被忽略（如 node_modules 内）→ 直接 I；否则按忽略规则判断
      if (!code && !self) {
        if (ignoredAncestor) code = 'I';
        else {
          const parentOf = path.dirname(relDir) === '.' ? '' : path.dirname(relDir);
          if (await isIgnoredEntry(parentOf, d)) code = 'I';
          // git：目录名未被规则命中，但目录内全部条目都被忽略 → 目录整体视作"已忽略"（.claude 场景）
          else if (repo.type === 'git' && (await gitIgnore.allIgnored(relDir))) code = 'I';
          // git 不跟踪目录：**空目录根本不会出现在 status 里**，走到这儿 code 还是空 → 渲染成"干净 ✓"，
          // 可它其实完全不在版本库里（用户实报"新建的文件夹是打√的"）。
          // 磁盘上有、status 无、又没被忽略 → 就是未版本化的空目录，标 '?'。
          // （SVN 会正常报告 `? 空目录`，不需要这一手；空**文件** git 也会照常报 ??，同理不需要）
          else if (repo.type === 'git') {
            try {
              if (fs.readdirSync(path.join(repo.root, relDir)).length === 0) code = '?';
            } catch {
              /* 读不到：不标，维持原样 */
            }
          }
        }
      }
      const sub = dirSelf && repo.type === 'svn' ? [] : items.filter((i) => i.path.startsWith(relDir + '/'));
      if (sub.length > 0) {
        for (const s of sub) {
          const rk = { C: 10, '!': 9, D: 8, M: 7, A: 6, R: 5, '~': 4, U: 3, '?': 2 }[s.code] ?? 0;
          // 子项全部删除调度（D）时不把目录自身升级为 D：目录自身仍版本化（可右键「从版本库移除」），
          // D 只进角标集合；目录自身 D 调度（self D）仍走 D 分支（撤销删除）
          if (s.code === 'D' && !self) continue;
          // 子项未版本化(?)不升级目录为 ?——目录本体已版本化（无 self）时，子 ? 交给 unversionedCount
          // 角标提示；只有目录自身就是 ?（未添加/未跟踪）才显示 ? 菜单。
          // **git 也必须这样**：git status 对"已跟踪目录里混了未跟踪文件"只报子项 ??、不报目录，
          // 一旦让子 ? 升级，scripts/ 这种目录会被当成整个未版本化 —— 右键菜单退化成"添加/忽略/删除"，
          // 连「查看历史」都没有（用户实报："scripts 显示 √，但右键没有查看历史"）。
          // 未跟踪目录不受影响：git 会给出 `?? dir/` 聚合条目（self.code === '?'），照样是 ? 菜单
          if (s.code === '?' && !(self && self.code === '?')) continue;
          if (rk > ({ C: 10, '!': 9, D: 8, M: 7, A: 6, R: 5, '~': 4, U: 3, '?': 2 }[code] ?? 0)) code = s.code;
        }
        // 变更数只统计已版本化条目（未版本化 '?' 未纳入版本控制，不计数）
        // 外部引用 'X' 同样不计：它装的是另一个仓库路径的内容，不是本目录的变更。
        // 它在 status 里**恒常**存在，徽标那边排除了、这里之前没排除 ——
        // 于是父目录就成了自相矛盾的「✓ + 数字 1」（用户实报"引用产生的数字还在"）
        count = sub.filter((s) => s.code !== '?' && s.code !== 'X').length;
        // 内部未版本化数量（'?' 不在徽标显示，但筛选"仅新文件"时需要提示新文件在哪）
        unversionedCount = sub.filter((s) => s.code === '?').length;
        // 目录操作集合：同时显示 M/A/D 等全部操作标识；排除未版本化 '?' 与无变更 ' '；
        // 外部引用 'X' 不进父目录集合（只显示在引用目录自身，避免 src/trunk 等全带标识）
        const opCodes = [...new Set(sub.map((s) => s.code).filter((c) => c && c !== '?' && c !== ' ' && c !== 'none' && c !== 'X'))];
        codes = opCodes.length ? opCodes : undefined; // 空数组别留着：[] 是 truthy，!codes 之类的兜底会失效
      }
      // 目录自身调度（svn D/A 目录本体，如"已删除"）并入角标集合——位于子项块之外：
      // svn delete 目录后 status 只输出目录自身行（子项不单列），sub 为空时也要能显示 D。
      // **'?' 不在这里并入**：它是"这个目录不在版本库里"而非"一次操作"，无条件并进来会让
      // `git rm --cached -r dir` 之后的目录同时挂着 ? 和 D 两个徽标、自相矛盾（用户实报）；
      // 纯未跟踪目录由下面那行 `code === '?' && !codes?.length` 的兜底负责，照样显示 ?。
      if (self && self.code && self.code !== ' ' && self.code !== 'none' && self.code !== 'X' && self.code !== '?' && !codes?.includes(self.code)) {
        codes = [...(codes ?? []), self.code];
      }
      if (codes) codes.sort((a, b) => CODES_ORDER.indexOf(a) - CODES_ORDER.indexOf(b));
      // 目录自身被忽略(I)：子级无操作时徽标也应显示 I（避免被误显示为干净的 √）
      if (code === 'I' && !codes?.length) codes = ['I'];
      // 删除调度（目录自身或祖先）同样兜底——避免 DirBadge 无徽标时显示 √
      if (code === 'D' && !codes?.length) codes = ['D'];
      // 目录自身未版本化（整个目录不在版本库）：徽标显示 '?'（与文件一致，避免误显干净的 √）
      if (code === '?' && !codes?.length) codes = ['?'];
      // 目录自身是外部引用（svn:externals 拉取的内容）：自身显示链环标识（父目录不显示）
      if (code === 'X' && !codes?.includes('X')) codes = codes ? [...codes, 'X'] : ['X'];
      // 树冲突（本地已添加 vs 服务器同路径已删除/移动）：status 的 item 是 added，
      // 状态列上看不出冲突，界面显示成普通的 A（用户实报"标着 A 点进去却不对"）→ 单独带出去给角标用。
      // 分两种，渲染时语义不同：
      //   treeConflicted    —— 本目录自身就是冲突项（self 条目带 tree-conflicted）
      //   innerTreeConflict —— 目录**内部**有冲突（不管多深，含直接子项）
      // 内部这条**不排除直接子项**：角标本来就是"内部状态聚合"（子项有 M 父目录就显示 M），
      // 冲突同理——否则站在 src 层看 VW-PlatForm_Solution 只是个普通 A，完全看不出里面有问题（用户实报）
      // 只在全量扫描（非超大工作副本）时有数据：浅扫描的 items 只有直接子项，sub 恒为空
      const selfConflict = self?.treeConflicted === true;
      const innerConflict = sub.some((s) => s.treeConflicted);
      // 父工作副本未跟踪它（?），但它本地是**独立检出的工作副本**（自己的 .svn）：
      // 父仓库里它确实是未版本化的，但内部是正常版本化的 —— 按它自己的工作副本显示，
      // 而不是把一个有效工作副本标成未版本化（用户实报：VWEL-SCA_2.0 整个被标 ?）。
      // 父 WC 把它当**正常目录节点**（code 空）的情况同样要识别：稀疏/排除后单独检出的目录，
      // svn status 不递归进去，父级角标就看不到内部变更（用户实报：角标 M 几秒后消失）。
      let nestedWcChild = false;
      if (repo.type === 'svn' && (code === '?' || !code)) {
        const r = await nestedWcOf(vcs, rootReal, path.join(abs, d));
        if (r && r.cwRel === relDir) {
          code = r.agg.code;
          count = r.agg.count;
          codes = r.agg.codes;
          unversionedCount = r.agg.unversioned;
          nestedWcChild = true;
        }
      }
      // 目录在磁盘上存在就总是显示（svn/git status 对干净目录无条目，不 push 会丢失目录）
      let dirMeta: { perm?: string; owner?: string; mode?: number; mtime?: string; readable?: boolean; writable?: boolean } = {};
      try {
        const dirAbs = path.join(abs, d);
        const dst = fs.statSync(dirAbs);
        dirMeta = { ...fileMeta(dst), mtime: fmtMtime(dst.mtimeMs), ...accessFlags(dirAbs) };
      } catch {
        /* 刚被删等：不显示权限 */
      }
      entries.push({
        name: d,
        isDir: true,
        size: 0,
        mtime: dirMeta.mtime ?? '',
        code,
        count,
        codes,
        unversionedCount: unversionedCount || undefined,
        treeConflicted: selfConflict || undefined,
        innerTreeConflict: innerConflict || undefined,
        nestedWc: nestedWcChild || undefined,
        ...dirMeta,
        ...(linkMeta.get(d) ?? null),
      });
    }
    for (const f of files) {
      const p = path.join(abs, f);
      const link = linkMeta.get(f);
      let st: fs.Stats;
      try {
        st = fs.statSync(p);
      } catch {
        // 失效链接：stat 跟随失败，用 lstat 拿自身信息继续展示（大小置 0）
        if (!link?.linkBroken) continue;
        try {
          st = fs.lstatSync(p);
        } catch {
          continue;
        }
      }
      const relFile = prefix + f;
      // svn 的 dirSelf（整个目录不在版本库/被排除）：内部残留的 !/A 等条目不可信，一律 ?
      const it = dirSelf && repo.type === 'svn' ? undefined : items.find((i) => i.path === relFile);
      // **文件自己的状态优先于"目录未版本化"**：`git rm --cached -r dir` 之后，
      // 目录本身是 ?（文件还在磁盘、已脱离版本库），但里面的文件在 index 里**有独立的 D 记录**
      // （等提交的删除）。原来写成 `dirSelf ? '?' : it?.code`，把 D 盖成了 ?，
      // 用户看到"从版本库移除后文件显示未版本化"——语义完全不对（用户实报）。
      // 普通未跟踪目录不受影响：那种情况下 git 折叠成一行 `?? dir/`，文件没有独立条目 → it 为空 → 仍走 dirSelf。
      let code = it?.code ?? (dirSelf ? '?' : '');
      // 祖先删除调度（含当前目录自身 D）→ 文件随目录移除，显示 D
      if (deletedAncestor && !code) code = 'D';
      // 无条目且非未版本化：祖先被忽略（如 node_modules 内）→ 直接 I；否则按忽略规则判断
      if (!code && !it) {
        if (ignoredAncestor) code = 'I';
        else {
          const parentOf = path.dirname(relFile) === '.' ? '' : path.dirname(relFile);
          if (await isIgnoredEntry(parentOf, f)) code = 'I';
        }
      }
      entries.push({
        name: f,
        isDir: false,
        size: link?.linkBroken ? 0 : st.size,
        mtime: fmtMtime(st.mtimeMs),
        code,
        // 重命名带出来源（列表 tooltip 用；提交时后端自己按路径补全，前端不参与）
        origPath: it?.origPath || undefined,
        // 文件同样可能带树冲突（本地改/加 vs 服务器删除）——角标与目录共用一套渲染
        treeConflicted: it?.treeConflicted || undefined,
        ...fileMeta(st),
        ...accessFlags(p),
        ...(link ?? null),
      });
    }
    // 合并 status 中磁盘已删除的条目：磁盘不存在但版本库有记录 → 显示缺失/删除标识（虚拟行）
    // code '!'（svn 缺失 / git " D" 磁盘删除）与 'D' 都是磁盘没有、版本库还在：
    // '!' 渲染为虚化缺失条目（miss 标记，悬浮"已在磁盘上缺失"、右键可还原）；
    // D（用户主动删除调度）与 R（重命名旧路径）保持原有删除标识，不标 miss（不是"意外缺失"）
    // git 的 R（重命名）旧路径同样磁盘不存在：一并合并（现状保留）
    for (const it of items) {
      if (it.path === rel || !it.path.startsWith(prefix)) continue;
      const name = it.path.slice(prefix.length);
      if (!name || name.includes('/')) continue; // 只处理当前目录直接子项
      if (it.code !== 'D' && it.code !== 'R' && it.code !== '!') continue;
      if (fs.existsSync(path.join(abs, name))) continue; // 磁盘存在已由 dirs/files 处理
      // 目录缺失（svn kind=dir 的 '!'）：磁盘已不在，仍显示目录条目（进入拦截在渲染侧）
      entries.push({
        name,
        isDir: it.isDir,
        size: 0,
        mtime: '',
        code: it.code,
        miss: it.code === '!',
        // 磁盘已不在但仍是树冲突（实报的 DXJFingerHelper/LibDbHelper：本地目录被删 + 服务器也要删）：
        // 这类不显示成 A 而显示成虚化的 !，同样要能看出"这里是冲突，得先定夺"
        treeConflicted: it.treeConflicted || undefined,
      });
    }
    // SVN：自己锁定的文件列表（显示锁图标）
    let selfLocked: string[] = [];
    if (repo.type === 'svn') {
      try {
        selfLocked = (await vcs.selfLockedFiles?.(rel || undefined)) ?? [];
      } catch {
        /* ignore */
      }
    }
    // 工作副本异常：SVN 把**当前目录自身**标成 '!'。这种状态下其下条目会被误判为未版本化（满屏 ?），
    // 用户一头雾水。三种成因修法不同，所以分开告诉前端：
    //   wcLocked     —— 被锁定：上次 SVN 操作没正常结束（或别的进程正占着），先停其他 SVN 程序再 cleanup
    //   wcIncomplete —— 工作副本不完整：上次操作中途失败，cleanup 即可修复（item=incomplete，被映射成了 '!'）
    //   wcBroken     —— 真·缺失：磁盘上确实没有，需 update/重新检出
    const normPath = (p: string) => (p === '.' ? '' : p.replace(/^\.\//, ''));
    const selfEntry = items.find((i) => normPath(i.path) === rel) as
      | { code?: string; locked?: boolean; incomplete?: boolean }
      | undefined;
    const wcIncomplete = selfEntry?.incomplete === true;
    const wcLocked = selfEntry?.locked === true;
    const wcBroken = selfEntry?.code === '!' && !wcIncomplete;
    // 树冲突计数（零成本：status 已经带出来了）。>0 时前端再去 /api/wc-conflicts 问服务器
    const treeConflicts = (items as { treeConflicted?: boolean }[]).filter((i) => i.treeConflicted).length;
    sendJson(res, 200, {
      dir: rel,
      abs,
      root: repo.root,
      entries,
      selfLocked,
      wcBroken,
      wcLocked,
      wcIncomplete,
      treeConflicts,
      ...(detectedRepo ? { detectedRepo } : {}),
      // 超大工作副本且没有完整扫描：角标/忽略标记可能不完整（前端显示「完整扫描」横幅）。
      // 只在打开仓库根（scope 为空）时提示——子项目/子目录的 status 已按路径全量，角标是完整的。
      ...((currentScope(repo.root) === '') && (vcs.isHugeWc?.() ?? false) && !fullStatusValid(repo)
        ? { statusIncomplete: true }
        : {}),
    });
    return true;
  }

  return false;
}
