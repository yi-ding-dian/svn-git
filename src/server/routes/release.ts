/** 发版域：应用内「发布新版本」弹窗的预检与执行。
 *
 *  **流程不在这里重写**：升版本号、提交、打 tag、推送、盯 CI 全在 deploy/release.mjs；
 *  这里只做只读预检（当前版本/默认说明/工作区状态）并带参数调用脚本，
 *  避免"脚本一份、界面一份"两套实现分叉。 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../../vcs/exec.js';
import { sendJson, readBody, type Ctx } from '../http/response.js';
import { repoInfo } from '../repo-context.js';
import { loadConfig } from '../../config.js';
import { parseGithub } from '../../shared/github.js';
import { t } from '../../shared/i18n/index.js';
import {
  readReleaseArtifacts,
  resolveDockerImages,
  detectReleaseKind,
} from '../release-artifacts.js';
import { dockerImageSize } from '../docker-registry.js';
import { FETCH_TIMEOUT_MS, githubFetchRaw } from '../github/client.js';
import { loadHistory } from '../recent/history-store.js';

const LEVELS = new Set(['patch', 'minor', 'major']);

/** 应用自身根目录：dist/server/routes → 项目根（开发与打包结构一致） */
const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
/** 发版指南文件名（固定，不允许客户端指定路径） */
const GUIDE_FILE = '发版脚本生成指南.md';
/** 指南下载：合并为一份，AI 自行判断发布方式；旧参数保留兼容 */
const GUIDE_FILES: Record<string, string> = {
  all: GUIDE_FILE,
  package: GUIDE_FILE,
  docker: GUIDE_FILE,
};
/** 打包版没带 docs 时的回退地址 */
const GUIDE_RAW = 'https://raw.githubusercontent.com/yi-ding-dian/svn-git/main/docs/';

async function gitOut(root: string, args: string[]): Promise<string> {
  const r = await run('git', args, { cwd: root, timeoutMs: 15_000 });
  return r.code === 0 ? r.stdout.trim() : '';
}

/** 发布相关文件是否已经在 origin/main 上：根 package.json、发版脚本，
 *  Docker 项目还要 release-artifacts.json；GitHub 项目还要求 CI 工作流。
 *  非 GitHub 项目没有 Actions，不把 workflow 当必需项。 */
async function checkCiReady(
  root: string,
  kind: 'package' | 'docker',
  isGithub: boolean,
): Promise<{ ready: boolean; missing: string[]; hasWorkflow: boolean }> {
  let workflows: string[] = [];
  try {
    workflows = fs
      .readdirSync(path.join(root, '.github', 'workflows'))
      .filter((f) => /\.ya?ml$/i.test(f))
      .map((f) => `.github/workflows/${f}`);
  } catch {
    /* 没有 workflows 目录 */
  }
  const base =
    kind === 'docker'
      ? ['package.json', 'deploy/release.mjs', 'deploy/release-artifacts.json']
      : ['package.json', 'deploy/release.mjs'];
  const required = isGithub ? [...base, ...workflows] : base;
  const remote = await gitOut(root, ['ls-tree', '-r', '--name-only', 'origin/main']);
  const remoteSet = new Set(remote.split('\n').map((s) => s.trim()).filter(Boolean));
  const missing = required.filter((f) => !remoteSet.has(f));
  return {
    ready: missing.length === 0 && (!isGithub || workflows.length > 0),
    missing,
    hasWorkflow: workflows.length > 0,
  };
}

/** 默认发布说明：上个 tag 以来最新一条提交主题（与 release.mjs 的 defaultReleaseNote 同逻辑） */
async function defaultNote(root: string, tag: string): Promise<string> {
  const last = await gitOut(root, ['describe', '--tags', '--abbrev=0']);
  const args = ['log', '-1', '--format=%s'];
  if (last) args.push(`${last}..HEAD`);
  return ((await gitOut(root, args)) || `${tag} 发布`).slice(0, 60);
}

/** 上个 tag 以来的提交主题（发布前确认"这次带什么"，最多 8 条） */
async function commitsSinceLastTag(root: string): Promise<string[]> {
  const last = await gitOut(root, ['describe', '--tags', '--abbrev=0']);
  const out = await gitOut(root, ['log', '--format=%s', '-n', '8', last ? `${last}..HEAD` : 'HEAD']);
  return out
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** origin 是否指向 GitHub，返回 owner/repo（发布镜像地址替换用；解析统一走 shared/github.ts）。 */
async function githubOwnerRepo(root: string): Promise<{ owner: string; repo: string } | null> {
  const remote = await gitOut(root, ['remote', 'get-url', 'origin']);
  return parseGithub(remote);
}

function bump(cur: string, level: 'patch' | 'minor' | 'major'): string {
  const [a = 0, b = 0, c = 0] = cur.split('.').map((n) => Number(n) || 0);
  if (level === 'major') return `${a + 1}.0.0`;
  if (level === 'minor') return `${a}.${b + 1}.0`;
  return `${a}.${b}.${c + 1}`;
}

/** 查某个 tag 对应的 CI 运行状态（供发布后台任务轮询） */
async function releaseStatus(
  root: string,
  tag: string,
): Promise<{
  ok: boolean;
  error?: string;
  status: 'pending' | 'queued' | 'in_progress' | 'completed';
  conclusion: string | null;
  htmlUrl: string;
  artifacts: { name: string; size: number }[];
  /** Release 上的产物数量（用户能下载的 assets）；undefined = 还没查到/没有 Release */
  releaseAssets?: number;
}> {
  const remote = await gitOut(root, ['remote', 'get-url', 'origin']);
  const gh = parseGithub(remote);
  if (!gh) return { ok: false, error: t('srv.releaseNoGithub'), status: 'pending', conclusion: null, htmlUrl: '', artifacts: [] };
  const token = loadConfig().git?.password ?? '';
  // Docker 项目同时有 ci.yml 和 docker.yml：只认 docker.yml 的 run，
  // 否则可能把普通 CI 跑完误判成"镜像发布成功"。
  const docker = readReleaseArtifacts(root).kind === 'docker';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await githubFetchRaw(`/repos/${gh.owner}/${gh.repo}/actions/runs?per_page=30`, {
      signal: ctl.signal,
      token,
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}`, status: 'pending', conclusion: null, htmlUrl: '', artifacts: [] };
    }
    const data = (await res.json()) as { workflow_runs?: Record<string, unknown>[] };
    // 兜底：个别情况下 run 的 head_branch 不是 tag 名（或为空），再用 tag 指向的提交 sha 匹配。
    // 只认本地存在的 tag；解析失败（tag 未拉到本地）就只用 head_branch。
    const tagSha = (await gitOut(root, ['rev-parse', `${tag}^{}`])).trim();
    const runInfo = (data.workflow_runs ?? []).find(
      (r) =>
        (r.head_branch === tag || (tagSha !== '' && r.head_sha === tagSha)) &&
        (!docker || String(r.path ?? '') === '.github/workflows/docker.yml'),
    );
    if (!runInfo) {
      // 还没排队：Actions 页面正常，几秒内会出现运行记录
      return {
        ok: true,
        status: 'pending',
        conclusion: null,
        htmlUrl: `https://github.com/${gh.owner}/${gh.repo}/actions`,
        artifacts: [],
      };
    }
    const status = String(runInfo.status ?? 'pending') as 'queued' | 'in_progress' | 'completed';
    const conclusion = (runInfo.conclusion as string | null) ?? null;
    const htmlUrl = String(runInfo.html_url ?? '');
    let artifacts: { name: string; size: number }[] = [];
    let releaseAssets: number | undefined;
    if (status === 'completed' && conclusion === 'success') {
      const ar = await githubFetchRaw(`/repos/${gh.owner}/${gh.repo}/actions/runs/${runInfo.id}/artifacts`, {
        signal: ctl.signal,
        token,
      });
      if (ar.ok) {
        const ad = (await ar.json()) as { artifacts?: Record<string, unknown>[] };
        artifacts = (ad.artifacts ?? []).map((a) => ({
          name: String(a.name ?? ''),
          size: Number(a.size_in_bytes ?? 0),
        }));
      }
      // Release assets 才是用户能下载的产物：有些项目不传 Actions artifacts，
      // 直接 gh release upload（my-Agent 这类），只看 artifacts 会误报 0 个产物
      try {
        const rr = await githubFetchRaw(
          `/repos/${gh.owner}/${gh.repo}/releases/tags/${encodeURIComponent(tag)}`,
          { signal: ctl.signal, token },
        );
        if (rr.ok) {
          const rd = (await rr.json()) as { assets?: unknown };
          releaseAssets = Array.isArray(rd.assets) ? rd.assets.length : 0;
        }
      } catch {
        /* Release 同步延迟/网络失败：保持 undefined，前端回退到 artifacts */
      }
    }
    return { ok: true, status, conclusion, htmlUrl, artifacts, releaseAssets };
  } catch (e) {
    return {
      ok: false,
      error: (e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message,
      status: 'pending',
      conclusion: null,
      htmlUrl: '',
      artifacts: [],
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, url } = ctx;
  const p = url.pathname;
  if (
    p !== '/api/release' &&
    p !== '/api/release-run' &&
    p !== '/api/release-status' &&
    p !== '/api/docker-image-sizes' &&
    p !== '/api/release-guide' &&
    p !== '/api/release-guide-prompt'
  ) {
    return false;
  }

  const repo = repoInfo();
  if (!repo || repo.type !== 'git') {
    sendJson(res, 400, { error: t('srv.releaseGitOnly') });
    return true;
  }
  const script = path.join(repo.root, 'deploy', 'release.mjs');
  const artifacts = readReleaseArtifacts(repo.root);
  const kindInfo = detectReleaseKind(repo.root);
  const hasScript = fs.existsSync(script);
  // 只有真正执行发版时才要求脚本；预检/历史/状态/指南下载都允许未接入项目访问，
  // 由前端展示"引导态"。
  if (p === '/api/release-run' && !hasScript) {
    sendJson(res, 400, { error: t('srv.releaseUnsupported') });
    return true;
  }

  if (p === '/api/release-guide' && req.method === 'GET') {
    const name = String(url.searchParams.get('name') ?? '');
    const file = Object.prototype.hasOwnProperty.call(GUIDE_FILES, name)
      ? GUIDE_FILES[name]
      : undefined;
    if (!file) {
      sendJson(res, 400, { error: t('srv.releaseBadGuide') });
      return true;
    }
    try {
      const content = fs.readFileSync(path.join(APP_ROOT, 'docs', file));
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        // 中文文件名用 RFC 5987 的 filename*，避免浏览器把中文变成乱码
        'Content-Disposition': `attachment; filename="guide.md"; filename*=UTF-8''${encodeURIComponent(file)}`,
      });
      res.end(content);
    } catch {
      // 打包版可能没有 docs：回退到 GitHub raw（仍是固定文件，不能注入路径）
      res.writeHead(302, { Location: GUIDE_RAW + encodeURIComponent(file) });
      res.end();
    }
    return true;
  }

  if (p === '/api/release-guide-prompt' && req.method === 'GET') {
    let guide: string;
    try {
      guide = fs.readFileSync(path.join(APP_ROOT, 'docs', GUIDE_FILE), 'utf8');
    } catch {
      sendJson(res, 500, { ok: false, error: t('srv.releaseGuideMissing') });
      return true;
    }
    // 提示词里带项目根和完整指南，用户复制后直接粘给 AI，不需要再下载文件
    const text = [
      `工作目录：${repo.root}`,
      '',
      '请按下面的指南为当前项目接入一键发版。',
      '',
      '要求：',
      '- 先判断发布方式，汇报判断依据和拟做的事；',
      '- 等我确认后再创建或修改文件；',
      '- 不要提交、不要推送、不要改 origin；',
      '- 生成后按指南的检测清单自测。',
      '',
      '---- 指南开始 ----',
      guide,
      '---- 指南结束 ----',
    ].join('\n');
    sendJson(res, 200, { ok: true, text });
    return true;
  }

  if (p === '/api/release' && req.method === 'GET') {
    let version = '';
    try {
      version = String(JSON.parse(fs.readFileSync(path.join(repo.root, 'package.json'), 'utf8')).version ?? '');
    } catch {
      /* 没有 package.json：版本留空，前端会提示 */
    }
    const branch = await gitOut(repo.root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    // 只看已跟踪文件（未跟踪文件不影响 npm version，见 release.mjs 的同款判断）
    const dirty = (await gitOut(repo.root, ['status', '--porcelain', '--untracked-files=no'])) !== '';
    // origin 是否 GitHub：决定发布历史/CI 轮询是否可用；发版本身不依赖 GitHub
    const gh = await githubOwnerRepo(repo.root);
    const isGithub = gh !== null;
    const ci = await checkCiReady(repo.root, kindInfo.kind, isGithub);
    const next = {
      patch: bump(version, 'patch'),
      minor: bump(version, 'minor'),
      major: bump(version, 'major'),
    };
    // 镜像地址里的 ${owner}/${repo} 按 origin 替换；${version} 留给前端
    const images = gh ? resolveDockerImages(artifacts.images, gh.owner, gh.repo) : artifacts.images;
    sendJson(res, 200, {
      ok: true,
      // 发起发布时的项目根：后台任务轮询 CI 要固定用它，避免用户中途切项目后查错仓库
      root: repo.root,
      // 是否已接入一键发版（本地有 deploy/release.mjs）；false 时前端显示引导页
      supported: hasScript,
      // origin 是否 GitHub：非 GitHub 也能发版，只是不轮询 Actions
      isGithub,
      version,
      branch,
      dirty,
      note: await defaultNote(repo.root, `v${next.patch}`),
      next,
      // 本次发布包含的提交（上个 tag 之后），发版前确认用
      commits: await commitsSinceLastTag(repo.root),
      // 项目自定义的产物清单：Docker 项目展示镜像，安装包项目展示文件名
      kind: kindInfo.kind,
      kindSource: kindInfo.source,
      kindEvidence: kindInfo.evidence,
      guide: kindInfo.kind,
      images,
      artifacts: artifacts.items,
      // CI 文件是否已推送到 origin/main：没推送只能打标签，不会出包
      ciReady: ci.ready,
      ciMissing: ci.missing,
      missing: ci.missing,
      ciHasWorkflow: ci.hasWorkflow,
    });
    return true;
  }

  if (p === '/api/docker-image-sizes' && req.method === 'GET') {
    const tag = String(url.searchParams.get('tag') ?? '').trim();
    if (!/^v[0-9]/.test(tag) || tag.length > 100) {
      sendJson(res, 400, { error: t('srv.releaseBadTag') });
      return true;
    }
    // 只有 Docker 项目有镜像；安装包项目返回空数组
    if (artifacts.kind !== 'docker' || artifacts.images.length === 0) {
      sendJson(res, 200, { ok: true, sizes: [] });
      return true;
    }
    const gh = await githubOwnerRepo(repo.root);
    const images = gh ? resolveDockerImages(artifacts.images, gh.owner, gh.repo) : artifacts.images;
    // 每个镜像单独查 GHCR manifest；失败返回 0，前端不显示大小
    const sizes = await Promise.all(
      images.map(async (x) => ({
        name: x.name,
        image: x.image,
        size: await dockerImageSize(x.image, tag),
      })),
    );
    sendJson(res, 200, { ok: true, sizes });
    return true;
  }

  if (p === '/api/release-status' && req.method === 'GET') {
    const tag = String(url.searchParams.get('tag') ?? '').trim();
    if (!/^v[0-9]/.test(tag) || tag.length > 100) {
      sendJson(res, 400, { error: t('srv.releaseBadTag') });
      return true;
    }
    // 发布后台任务会带上发起时的项目根：用户中途切项目后，轮询仍查原仓库的 CI。
    // 只接受当前项目或最近项目列表里的路径（避免任意路径触发 git 命令）。
    const rootParam = String(url.searchParams.get('root') ?? '').trim();
    let statusRoot = repo.root;
    if (rootParam) {
      const abs = path.resolve(rootParam);
      const known =
        abs === path.resolve(repo.root) || loadHistory().some((h) => path.resolve(h.path) === abs);
      if (!known) {
        sendJson(res, 400, { error: t('srv.releaseBadRoot') });
        return true;
      }
      statusRoot = abs;
    }
    sendJson(res, 200, await releaseStatus(statusRoot, tag));
    return true;
  }

  if (p === '/api/release-run' && req.method === 'POST') {
    const body = await readBody(req);
    const level = String(body.level ?? '');
    const note = String(body.note ?? '').trim();
    if (!LEVELS.has(level)) {
      sendJson(res, 400, { error: t('srv.releaseBadLevel') });
      return true;
    }
    if (!note || note.length > 200 || /[\r\n]/.test(note)) {
      sendJson(res, 400, { error: t('srv.releaseBadNote') });
      return true;
    }
    // 非交互调用脚本：--yes 跳过确认，--no-watch 不等 CI（弹窗不阻塞十分钟）
    const r = await run(
      process.execPath,
      [script, `--${level}`, '--yes', '--note', note, '--no-watch'],
      { cwd: repo.root, timeoutMs: 300_000, decode: 'auto' },
    );
    if (r.code !== 0) {
      // 失败把脚本输出原样带回，界面直接展示（脚本里已有中文原因）
      sendJson(res, 200, { ok: false, message: (r.stderr || r.stdout).trim(), timedOut: r.timedOut === true });
      return true;
    }
    sendJson(res, 200, { ok: true, message: r.stdout.trim() });
    return true;
  }

  return false;
}
