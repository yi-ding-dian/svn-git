/** HTTP API 集成测试：起真实服务，对 30+ 端点中安全/状态关键面发请求断言。
 * 测试仓库：svngit-test/git-repo（setup/teardown 均硬重置到固定提交,保证可重复）。
 * 覆盖本轮回归重点：路径越界拦截 ×6、CSRF、localhost 放行、软删 keep、写后缓存失效、核心数据结构。 */
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { run } from '../dist/vcs/exec.js';
import { startServer } from '../dist/server/index.js';

// 测试仓库位置（与 vcs-test.mjs 同一约定）
const TEST_BASE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'svngit-test');
const GIT_DIR = path.join(TEST_BASE, 'git-repo');
const GIT_BASE_COMMIT = 'b4f4eef2ffcf01bbb063c7a7a25d745d4818f39d';
const SVN_DIR = path.join(TEST_BASE, 'svn-wc');

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' | ' + extra : ''}`);
  if (cond) pass++;
  else fail++;
}

// ---------- setup：重置测试仓库（fixture 不入库,CI 首次自建仓库） ----------
console.log('== API 测试:构造测试状态 ==');
if (!fs.existsSync(path.join(GIT_DIR, '.git'))) {
  console.log('  git-repo 不存在,自建测试仓库…');
  fs.mkdirSync(GIT_DIR, { recursive: true });
  await run('git', ['init', '-q'], { cwd: GIT_DIR }); // 分支名无关断言(porcelain 相对路径); -b 需 git>=2.28 故不用
  await run('git', ['config', 'user.email', 'test@svngit.local'], { cwd: GIT_DIR });
  await run('git', ['config', 'user.name', 'svngit-test'], { cwd: GIT_DIR });
  fs.writeFileSync(`${GIT_DIR}/readme.md`, 'hello v0\n');
  fs.mkdirSync(`${GIT_DIR}/src`, { recursive: true });
  fs.writeFileSync(`${GIT_DIR}/src/app.js`, 'console.log(1)\n');
  await run('git', ['add', 'readme.md', 'src'], { cwd: GIT_DIR });
  await run('git', ['commit', '-qm', 'initial'], { cwd: GIT_DIR });
  fs.writeFileSync(`${GIT_DIR}/del.txt`, 'del\n');
  await run('git', ['add', 'del.txt'], { cwd: GIT_DIR });
  await run('git', ['commit', '-qm', 'add del.txt'], { cwd: GIT_DIR });
}
// 固定 hash 存在则用其重置（本地维护的仓库）;CI 自建仓库 hash 不同 → 重置当前 HEAD
const b4 = await run('git', ['cat-file', '-t', GIT_BASE_COMMIT], { cwd: GIT_DIR });
await run('git', ['reset', '-q', '--hard', b4.code === 0 ? GIT_BASE_COMMIT : 'HEAD'], { cwd: GIT_DIR });
process.env.SVNGIT_REPO_DIR = GIT_DIR;

// 测试只要"随便一个能用的端口"：别去接管 23456（那会把用户正在用的实例关掉）
process.env.SVNGIT_NO_PORT_TAKEOVER = '1';
const handle = await startServer();
const B = `http://127.0.0.1:${handle.port}`;
const get = async (p) => {
  const r = await fetch(B + p);
  return { code: r.status, body: await r.json().catch(() => ({})) };
};
const post = async (p, body = {}, headers = {}) => {
  const r = await fetch(B + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  return { code: r.status, body: await r.json().catch(() => ({})) };
};
/** NDJSON 流式端点：解析每一行，done 为最后一行里的结果对象 */
const getNdjson = async (p) => {
  const r = await fetch(B + p);
  const text = await r.text();
  const ticks = text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return {};
      }
    });
  return { code: r.status, ticks, done: ticks.find((tick) => tick.done) ?? null };
};
/** POST NDJSON（本地打包）：解析每一行事件，done 为终态事件 */
const postNdjson = async (p, body = {}) => {
  const r = await fetch(B + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!r.ok) return { code: r.status, events: [], done: null, body: await r.json().catch(() => ({})) };
  const text = await r.text();
  const events = text
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  return { code: r.status, events, done: events.find((e) => e.type === 'done') ?? null };
};
/** 从行数树里收集所有 path（断言目录归属） */
const treePaths = (nodes, out = []) => {
  for (const node of nodes ?? []) {
    out.push(node.path);
    treePaths(node.children, out);
  }
  return out;
};

try {
  // ---------- 1. 核心结构 ----------
  {
    const { code, body } = await get('/api/info');
    check('GET /api/info 200 且 root 正确', code === 200 && body.root === GIT_DIR, `code=${code} root=${body.root}`);
    const st = await get('/api/status');
    check('GET /api/status 200 且 items 为数组', st.code === 200 && Array.isArray(st.body.items));
    const pf = await get('/api/preflight');
    check(
      'GET /api/preflight 结构完整',
      pf.code === 200 && 'conflictRisk' in pf.body && 'remoteHasUpdate' in pf.body && 'updatedFiles' in pf.body
    );
    const br = await get('/api/branches');
    check('GET /api/branches 含 current/branches', br.code === 200 && typeof br.body.current === 'string' && Array.isArray(br.body.branches));
    // merge-check：git 无 mergeCheck 方法，回退 switchCheck（交集判断与合并阻塞定义相同）
    const cur = br.body.current;
    const mc = await get(`/api/merge-check?branch=${encodeURIComponent(cur)}`);
    check('GET /api/merge-check 结构完整', mc.code === 200 && typeof mc.body.changed === 'number' && Array.isArray(mc.body.conflicts) && Array.isArray(mc.body.lineConflicts));
    fs.writeFileSync(`${GIT_DIR}/merge-check-tmp.txt`, 'x');
    const mc2 = await get(`/api/merge-check?branch=${encodeURIComponent(cur)}`);
    check('merge-check 检出未跟踪改动', mc2.body.untracked >= 1 && mc2.body.changed >= 1);
    fs.rmSync(`${GIT_DIR}/merge-check-tmp.txt`, { force: true });
  }

  // ---------- 2. 路径越界拦截（本轮修复核心） ----------
  {
    const P = '../'.repeat(7); // 仓库深 7 层,出到根
    const cases = [
      ['/api/cat?path=' + encodeURIComponent(P + 'etc/hostname'), 400],
      ['/api/log?path=' + encodeURIComponent(P), 400],
      ['/api/diff?path=' + encodeURIComponent(P + 'etc/hostname'), 400],
      ['/api/ls?dir=' + encodeURIComponent(P), 400],
      ['/api/file-versions?path=' + encodeURIComponent(P + 'etc/hostname'), 403],
      ['/api/fs?dir=' + encodeURIComponent(P), 403],
    ];
    for (const [p, want] of cases) {
      const { code } = await get(p);
      check(`越界拦截 ${p.split('?')[0]} → ${want}`, code === want, `got=${code}`);
    }
  }

  // ---------- 2.1 /api/run-script 守卫（终端运行） ----------
  {
    // 只钉「拒绝」侧三条守卫：越界 / 不存在 / 不支持的类型。正例（真起终端窗口执行）不进 CI——
    // 无头环境没有终端模拟器，且弹窗不可控。文案不比较：拒绝语按平台不同（win=仅三类 / linux=仅 .sh）。
    const esc = await post('/api/run-script', { path: '../escape.bat' });
    check('run-script 越界 400', esc.code === 400, `got=${esc.code}`);
    const nf = await post('/api/run-script', { path: 'no-such-script.bat' });
    check('run-script 不存在 404', nf.code === 404, `got=${nf.code}`);
    const bad = await post('/api/run-script', { path: 'readme.md' });
    check('run-script 非脚本类型 500 + ok:false', bad.code === 500 && bad.body.ok === false, `got=${bad.code} ${JSON.stringify(bad.body)}`);
  }

  // ---------- 2.2 /api/run-executable 守卫（直接运行 AppImage） ----------
  {
    // 同样只钉拒绝侧三条守卫：越界 / 不存在 / 非 .AppImage。
    const esc = await post('/api/run-executable', { path: '../escape.AppImage' });
    check('run-executable 越界 400', esc.code === 400, `got=${esc.code}`);
    const nf = await post('/api/run-executable', { path: 'no-such.AppImage' });
    check('run-executable 不存在 404', nf.code === 404, `got=${nf.code}`);
    const bad = await post('/api/run-executable', { path: 'readme.md' });
    check('run-executable 非 AppImage 类型 500 + ok:false', bad.code === 500 && bad.body.ok === false, `got=${bad.code} ${JSON.stringify(bad.body)}`);
  }

  // ---------- 3. CSRF 与 Origin 放行 ----------
  {
    const evil = await post('/api/shutdown', {}, { Origin: 'http://evil.com' });
    check('跨站 Origin → 403', evil.code === 403, `got=${evil.code}`);
    // isSafeOrigin 要求 Origin 与 Host 同源（ec21db6 防 DNS rebinding 后不再对 localhost 任意端口放行）
    const local = await post('/api/config', {}, { Origin: B });
    check('同源 Origin 放行（非 403）', local.code !== 403, `got=${local.code}`);
    // 浏览器用 http://localhost:端口 打开时 Host 与 Origin 都是 localhost:端口——localhost 域名也应放行。
    // 不能手动改 Host 头（undici 会忽略），直接换用 localhost 访问同一个服务
    const LB = `http://localhost:${handle.port}`;
    const localHost = await fetch(`${LB}/api/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: LB },
      body: '{}',
    });
    check('localhost 同源 Origin 放行（非 403）', localHost.status !== 403, `got=${localHost.status}`);
  }

  // ---------- 4. 写后缓存失效（30s 缓存 bug 回归） ----------
  {
    const f = 'api-cache-test.txt';
    fs.writeFileSync(path.join(GIT_DIR, f), 'x');
    await get('/api/status?force=1'); // 注入 ? 缓存
    const before = await get('/api/status'); // 无 force,读缓存
    check('注入后状态为 ?（RAG-缓存生效）', before.body.items.some((i) => i.path === f && i.code === '?'));
    const addRes = await post('/api/add', { paths: [f] });
    check('add 成功', addRes.code === 200 && addRes.body.ok === true);
    const after = await get('/api/status'); // 无 force:缓存已被写后失效 → 必须重扫
    check('add 后立即变 A（缓存已失效）', after.body.items.some((i) => i.path === f && i.code === 'A'));
    await run('git', ['reset', '-q', 'HEAD', '--', f], { cwd: GIT_DIR });
  }

  // ---------- 4b. 未跟踪目录的状态刷新（git 折叠 "?? dir/" 回归） ----------
  {
    const d = 'api-untracked-dir';
    fs.mkdirSync(path.join(GIT_DIR, d), { recursive: true });
    fs.writeFileSync(path.join(GIT_DIR, d, 'a.txt'), 'a');
    fs.writeFileSync(path.join(GIT_DIR, d, 'b.txt'), 'b');
    const list = await get(`/api/fs?dir=${encodeURIComponent(d)}&force=1`);
    const listCodes = list.body.entries?.map((e) => e.code);
    check(
      '未跟踪目录：/api/fs 内部文件为 ?',
      listCodes?.length === 2 && listCodes.every((c) => c === '?'),
      JSON.stringify(listCodes)
    );
    // 预加载（light）先给空状态，进入目录后靠 fs-status 补 ?——之前这里返回空数组，页面一直显示 √
    const st = await get(`/api/fs-status?dir=${encodeURIComponent(d)}&deep=1`);
    const stCodes = st.body.items?.map((i) => i.code);
    check(
      '未跟踪目录：/api/fs-status 返回 ?（刷新能补状态）',
      stCodes?.length === 2 && stCodes.every((c) => c === '?'),
      JSON.stringify(st.body.items)
    );
    fs.rmSync(path.join(GIT_DIR, d), { recursive: true, force: true });
  }

  // ---------- 4b2. 被忽略条目要补 I（回归：根目录 light 加载 + fs-status 补状态，被忽略项显示成干净 ✓） ----------
  {
    const gi = path.join(GIT_DIR, '.gitignore');
    const giBefore = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
    const ignFile = 'api-ignored.md';
    const ignDir = 'api-ignored-dir';
    fs.writeFileSync(gi, `${giBefore}${giBefore && !giBefore.endsWith('\n') ? '\n' : ''}${ignFile}\n`);
    fs.writeFileSync(path.join(GIT_DIR, ignFile), 'x'); // 根目录下被忽略的文件（名字命中 .gitignore）
    fs.mkdirSync(path.join(GIT_DIR, ignDir), { recursive: true });
    fs.writeFileSync(path.join(GIT_DIR, ignDir, ignFile), 'x'); // 目录名不命中规则，内部全部被忽略
    const st = await get('/api/fs-status?dir=&deep=1&force=1');
    const byPath = new Map((st.body.items ?? []).map((i) => [i.path, i.code]));
    check('被忽略文件：/api/fs-status 返回 I（不再显示成干净 ✓）', byPath.get(ignFile) === 'I', `got=${byPath.get(ignFile)}`);
    check('只含被忽略文件的目录：/api/fs-status 返回 I', byPath.get(ignDir) === 'I', `got=${byPath.get(ignDir)}`);
    // 清理：恢复 .gitignore、删掉忽略项
    fs.writeFileSync(gi, giBefore);
    fs.rmSync(path.join(GIT_DIR, ignDir), { recursive: true, force: true });
    fs.rmSync(path.join(GIT_DIR, ignFile), { force: true });
  }

  // ---------- 4c. 历史解析重命名（git log 输出 R100\t旧\t新） ----------
  {
    const headBefore = (await run('git', ['rev-parse', 'HEAD'], { cwd: GIT_DIR })).stdout.trim();
    const oldF = 'api-rename-old.txt';
    fs.writeFileSync(path.join(GIT_DIR, oldF), 'rename content\n');
    await run('git', ['add', oldF], { cwd: GIT_DIR });
    await run('git', ['commit', '-qm', 'add rename fixture'], { cwd: GIT_DIR });
    await run('git', ['mv', oldF, 'api-rename-new.txt'], { cwd: GIT_DIR });
    await run('git', ['commit', '-qm', 'rename fixture'], { cwd: GIT_DIR });
    const log = await get('/api/log?limit=1');
    const changed = log.body.logs?.[0]?.changed ?? [];
    check(
      '历史解析重命名 R100（新路径进列表）',
      changed.some((c) => c.action === 'R' && c.path === 'api-rename-new.txt'),
      JSON.stringify(changed)
    );
    await run('git', ['reset', '-q', '--hard', headBefore], { cwd: GIT_DIR });
  }

  // ---------- 4d. 本地打包（检测 / 执行 / 产物差集） ----------
  {
    const deployDir = path.join(GIT_DIR, 'deploy');
    const releaseDir = path.join(deployDir, 'release');
    const isWin = process.platform === 'win32';
    const scriptName = isWin ? 'build.bat' : 'build.sh';
    const scriptPath = path.join(deployDir, scriptName);
    fs.mkdirSync(releaseDir, { recursive: true });
    // 旧产物：构建前就在、脚本也不碰它 → 不应出现在本次产物里（差集而不是时间窗）
    fs.writeFileSync(path.join(releaseDir, 'old-artifact.txt'), 'old');
    const past = new Date(Date.now() - 3600_000);
    fs.utimesSync(path.join(releaseDir, 'old-artifact.txt'), past, past);
    fs.writeFileSync(
      scriptPath,
      isWin
        ? '@echo off\r\necho build-stdout-line\r\necho build-stderr-line 1>&2\r\necho artifact>deploy\\release\\new-artifact.txt\r\necho debug>deploy\\release\\builder-debug.yml\r\nexit /b 0\r\n'
        : '#!/bin/sh\nset -e\nmkdir -p deploy/release\necho build-stdout-line\necho build-stderr-line >&2\nprintf "artifact\\n" > deploy/release/new-artifact.txt\nprintf "debug\\n" > deploy/release/builder-debug.yml\n'
    );

    const det = await get('/api/local-build/detect');
    check(
      '本地打包：检测到 deploy/build.*',
      det.code === 200 && det.body.found === true && det.body.script === `deploy/${scriptName}`,
      JSON.stringify(det.body)
    );
    check(
      '本地打包：文件浏览默认进 deploy 目录',
      det.body.startDir === path.join(GIT_DIR, 'deploy') && det.body.root === GIT_DIR,
      JSON.stringify({ startDir: det.body.startDir, root: det.body.root })
    );

    const run = await postNdjson('/api/local-build/run');
    check('本地打包：收到 done 事件', run.code === 200 && !!run.done, JSON.stringify(run.done));
    check(
      '本地打包：stdout 日志实时回传',
      run.events.some((e) => e.type === 'log' && e.stream === 'stdout' && e.line.includes('build-stdout-line'))
    );
    check(
      '本地打包：stderr 日志实时回传',
      run.events.some((e) => e.type === 'log' && e.stream === 'stderr' && e.line.includes('build-stderr-line'))
    );
    check('本地打包：退出码 0 → ok', run.done?.ok === true && run.done?.code === 0);
    const paths = (run.done?.artifacts ?? []).map((a) => a.path);
    check(
      '本地打包：产物是差集（新产物在、旧产物不在）',
      paths.includes('deploy/release/new-artifact.txt') && !paths.includes('deploy/release/old-artifact.txt'),
      paths.join(',')
    );
    check(
      '本地打包：构建元数据被过滤（builder-*.yml）',
      !paths.includes('deploy/release/builder-debug.yml'),
      paths.join(',')
    );

    // 手动指定脚本（非标准位置）+ 越界校验
    const manualName = isWin ? 'manual-build.bat' : 'manual-build.sh';
    fs.writeFileSync(
      path.join(deployDir, manualName),
      isWin ? '@echo off\r\necho manual-script-ok\r\nexit /b 0\r\n' : '#!/bin/sh\necho manual-script-ok\nexit 0\n'
    );
    const detManual = await get(`/api/local-build/detect?script=${encodeURIComponent(`deploy/${manualName}`)}`);
    check(
      '本地打包：可手动指定脚本',
      detManual.body.found === true && detManual.body.script === `deploy/${manualName}`,
      JSON.stringify(detManual.body)
    );
    const manualRun = await postNdjson('/api/local-build/run', { script: `deploy/${manualName}` });
    check(
      '本地打包：手动脚本被执行',
      manualRun.done?.ok === true &&
        manualRun.events.some((e) => e.type === 'log' && e.line.includes('manual-script-ok')),
      JSON.stringify(manualRun.done)
    );
    const outside = await post('/api/local-build/run', { script: '../outside.sh' });
    check('本地打包：仓库外脚本被拒绝', outside.code === 400, JSON.stringify(outside.body));
    // 选错扩展名：必须走 200 + reason（不能带 error 字段，否则前端 api() 会抛异常、面板被清空）
    const badExt = await get(`/api/local-build/detect?script=${encodeURIComponent('deploy/release/old-artifact.txt')}`);
    check(
      '本地打包：扩展名不支持返回 reason（非 error）',
      badExt.code === 200 &&
        badExt.body.found === false &&
        typeof badExt.body.reason === 'string' &&
        !badExt.body.error,
      JSON.stringify(badExt.body)
    );

    // 失败退出码
    fs.writeFileSync(scriptPath, isWin ? '@echo off\r\necho nope 1>&2\r\nexit /b 7\r\n' : '#!/bin/sh\necho nope >&2\nexit 7\n');
    const failRun = await postNdjson('/api/local-build/run');
    check('本地打包：非 0 退出码 → ok:false / code 7', failRun.done?.ok === false && failRun.done?.code === 7, JSON.stringify(failRun.done));

    // 超时（SVNGIT_LOCAL_BUILD_TIMEOUT_MS 测试钩子；脚本睡 3 秒）
    fs.writeFileSync(scriptPath, isWin ? '@echo off\r\nping -n 3 127.0.0.1 >nul\r\nexit /b 0\r\n' : '#!/bin/sh\nsleep 3\nexit 0\n');
    process.env.SVNGIT_LOCAL_BUILD_TIMEOUT_MS = '300';
    const toRun = await postNdjson('/api/local-build/run');
    delete process.env.SVNGIT_LOCAL_BUILD_TIMEOUT_MS;
    check('本地打包：超时 → timedOut', toRun.done?.timedOut === true && toRun.done?.ok === false, JSON.stringify(toRun.done));

    // 无脚本
    fs.rmSync(deployDir, { recursive: true, force: true });
    const noScript = await post('/api/local-build/run', {});
    check('本地打包：无脚本 404', noScript.code === 404, JSON.stringify(noScript.body));

    // 清状态缓存：deploy 目录已删，别把 ? 条目留给后续断言
    await get('/api/status?force=1');
  }

  // ---------- 5. 软删除 keep=本地保留 ----------
  {
    const f = 'api-keep-test.txt';
    fs.writeFileSync(path.join(GIT_DIR, f), 'keep');
    await post('/api/add', { paths: [f] });
    const okHas = fs.existsSync(path.join(GIT_DIR, f));
    const delKeep = await post('/api/delete', { paths: [f], keep: true });
    check('软删 keep 成功', delKeep.code === 200 && delKeep.body.ok === true);
    check('软删后磁盘文件保留', okHas && fs.existsSync(path.join(GIT_DIR, f)));
    // 清理（索引与磁盘均还原）
    await run('git', ['reset', '-q', 'HEAD', '--', f], { cwd: GIT_DIR });
    fs.rmSync(path.join(GIT_DIR, f), { force: true });
  }

  // ---------- 5.1 重命名：版本化 git mv + 磁盘改名 fs-move ----------
  {
    // vcs 重命名：版本化文件
    const f = 'api-move-old.txt';
    fs.writeFileSync(path.join(GIT_DIR, f), 'mv');
    await post('/api/add', { paths: [f] });
    const mv = await post('/api/move', { from: f, to: 'api-move-new.txt' });
    check('git mv API 成功', mv.code === 200 && mv.body.ok === true, mv.body?.message);
    check('git mv API 磁盘新名存在', fs.existsSync(path.join(GIT_DIR, 'api-move-new.txt')));
    check('git mv API 磁盘旧名不存在', !fs.existsSync(path.join(GIT_DIR, f)));
    const bad = await post('/api/move', { from: f, to: '../escape.txt' });
    check('git mv API 越界 400', bad.code === 400);
    const same = await post('/api/move', { from: 'api-move-new.txt', to: 'api-move-new.txt' });
    check('git mv API 同路径 400', same.code === 400);
    const dup = await post('/api/move', { from: 'api-move-new.txt', to: 'readme.md' });
    check('git mv API 目标已存在报错', dup.code === 200 && dup.body.ok === false);
    // 清理（索引还原 + 删文件）
    await run('git', ['reset', '-q', 'HEAD', '--', 'api-move-new.txt'], { cwd: GIT_DIR });
    fs.rmSync(path.join(GIT_DIR, 'api-move-new.txt'), { force: true });

    // 磁盘改名：未版本化文件（状态不变仍 ?）
    const uf = 'api-fsmove-old.txt';
    fs.writeFileSync(path.join(GIT_DIR, uf), 'x');
    const fmv = await post('/api/fs-move', { from: uf, to: 'api-fsmove-new.txt' });
    check('fs-move API 成功', fmv.code === 200 && fmv.body.ok === true, fmv.body?.message);
    check('fs-move API 磁盘新名存在', fs.existsSync(path.join(GIT_DIR, 'api-fsmove-new.txt')));
    const dupF = await post('/api/fs-move', { from: 'api-fsmove-new.txt', to: 'readme.md' });
    check('fs-move API 目标已存在 400', dupF.code === 400);
    const badge = await get('/api/status');
    check('fs-move 后状态仍 ?', badge.code === 200 && badge.body.items.some((i) => i.path === 'api-fsmove-new.txt' && i.code === '?'));
    fs.rmSync(path.join(GIT_DIR, 'api-fsmove-new.txt'), { force: true });
  }

  // ---------- 6. 认证识别字段与网络检测 ----------
  {
    const nc = await get('/api/net-check');
    check('net-check 返回 ok/reason 字段', nc.code === 200 && typeof nc.body.ok === 'boolean' && typeof nc.body.reason === 'string');
    const uc = await get('/api/git-unpushed-count');
    check('git-unpushed-count 数值', uc.code === 200 && typeof uc.body.count === 'number');
    // 提交前检查（preflight 远程信息带缓存：git-repo 无 origin → fetch 快速失败，接口本身快速返回）
    const t0 = Date.now();
    const pf = await get('/api/preflight');
    check(
      'preflight 返回结构（remoteHasUpdate/conflictRisk/updatedFiles）',
      pf.code === 200 && typeof pf.body.remoteHasUpdate === 'boolean' && typeof pf.body.behind === 'number' && Array.isArray(pf.body.conflictRisk) && Array.isArray(pf.body.updatedFiles),
      `timing=${Date.now() - t0}ms remoteHasUpdate=${pf.body.remoteHasUpdate}`,
    );
    const pf2 = await get('/api/preflight');
    check('preflight 二次调用命中缓存（快速返回）', pf2.code === 200 && Date.now() - t0 < 3000, `timing=${Date.now() - t0}ms`);
  }

  // ---------- 7. SVN 侧:net-check 用 vcs.info URL（恒"未配置"bug 回归） ----------
  if (fs.existsSync(SVN_DIR)) {
    process.env.SVNGIT_REPO_DIR = SVN_DIR;
    const nc = await get('/api/net-check');
    check(
      // 断言 ok=true 且 reason 为空（= 一切正常、无可说）。**别改成断言某句文案** ——
      // 那句"网络正常"已随 i18n 移除：前端曾拿它做字符串比较，语言一换就失效（现改为判空，见 routes/host.ts）
      'SVN net-check 正常（ok=true, reason 为空）',
      nc.code === 200 && nc.body.ok === true && nc.body.reason === '',
      `ok=${nc.body.ok} reason=${JSON.stringify(nc.body.reason)}`
    );
    // svn 缺失条目（磁盘删除已跟踪文件/目录 → status '!' missing）→ /api/fs miss 行 + revert 恢复
    {
      const svnDel = path.join(SVN_DIR, 'readme.md');
      if (fs.existsSync(svnDel)) fs.rmSync(svnDel, { force: true });
      const fsSvn = await get('/api/fs?dir=&force=1');
      const svnEntry = fsSvn.body.entries?.find((e) => e.name === 'readme.md');
      check(
        'svn 缺失文件显示 ! + miss 标记',
        fsSvn.code === 200 && svnEntry?.code === '!' && svnEntry?.miss === true && svnEntry?.isDir === false,
        `entry=${JSON.stringify(svnEntry)}`,
      );
      const svnRev = await post('/api/revert', { paths: ['readme.md'] });
      check('svn 缺失文件还原成功（svn revert 拉回）', svnRev.code === 200 && svnRev.body.ok === true, `msg=${svnRev.body.message}`);
      check('svn 还原后文件回到磁盘', fs.existsSync(svnDel));
      const fsSvn2 = await get('/api/fs?dir=');
      const svnEntry2 = fsSvn2.body.entries?.find((e) => e.name === 'readme.md');
      check('svn 还原后 miss 行消失（回到干净）', fsSvn2.code === 200 && !svnEntry2?.miss, `entry=${JSON.stringify(svnEntry2)}`);
      // 缺失文件"从版本库删除"（有意删除未走移除流程）：svn delete --keep-local → 显示 D 调度行 → revert 可恢复
      if (fs.existsSync(svnDel)) fs.rmSync(svnDel, { force: true });
      const delSvn = await post('/api/delete', { paths: ['readme.md'] });
      check('svn 缺失文件从版本库删除成功', delSvn.code === 200 && delSvn.body.ok === true, `msg=${delSvn.body.message}`);
      const fsSvnD = await get('/api/fs?dir=&force=1');
      const svnD = fsSvnD.body.entries?.find((e) => e.name === 'readme.md');
      check('svn 删除后显示 D 调度行（非 miss）', fsSvnD.code === 200 && svnD?.code === 'D' && !svnD?.miss, `entry=${JSON.stringify(svnD)}`);
      const svnRevD = await post('/api/revert', { paths: ['readme.md'] });
      check('svn 从版本库删除后可再还原', svnRevD.code === 200 && svnRevD.body.ok === true && fs.existsSync(svnDel), `msg=${svnRevD.body.message}`);
      // 缺失目录（kind=dir '!'）：目录整棵磁盘删除 → revert 走 --depth infinity（isDir 判定用状态 kind 兜底）
      const svnDir = path.join(SVN_DIR, 'src');
      if (fs.existsSync(svnDir)) fs.rmSync(svnDir, { recursive: true, force: true });
      const fsSvnDir = await get('/api/fs?dir=&force=1');
      const svnDirEntry = fsSvnDir.body.entries?.find((e) => e.name === 'src');
      check(
        'svn 缺失目录显示 ! miss（isDir=true）',
        fsSvnDir.code === 200 && svnDirEntry?.code === '!' && svnDirEntry?.miss === true && svnDirEntry?.isDir === true,
        `entry=${JSON.stringify(svnDirEntry)}`,
      );
      const svnDirRev = await post('/api/revert', { paths: ['src'] });
      check('svn 缺失目录还原成功（--depth infinity）', svnDirRev.code === 200 && svnDirRev.body.ok === true, `msg=${svnDirRev.body.message}`);
      check('svn 目录还原后回到磁盘', fs.existsSync(svnDir));
      const fsSvnDir2 = await get('/api/fs?dir=');
      const svnDirEntry2 = fsSvnDir2.body.entries?.find((e) => e.name === 'src');
      check('svn 缺失目录还原后 miss 行消失', fsSvnDir2.code === 200 && !svnDirEntry2?.miss, `entry=${JSON.stringify(svnDirEntry2)}`);
      // 还原到指定版本（svn cat -r 写回工作区，文件级）：readme 改脏 → 还原 r1 内容
      const r1 = (await run('svn', ['cat', '-r', '1', path.join(SVN_DIR, 'readme.md')], { cwd: SVN_DIR })).stdout;
      fs.writeFileSync(svnDel, `${r1}dirty\n`);
      const rvSvn = await post('/api/restore-version', { path: 'readme.md', rev: '1' });
      check('svn 还原到 r1 成功', rvSvn.code === 200 && rvSvn.body.ok === true, `msg=${rvSvn.body.message}`);
      check('svn 还原后内容 = r1（含写回）', fs.readFileSync(svnDel, 'utf8') === r1, `got=${JSON.stringify(fs.readFileSync(svnDel, 'utf8').slice(0, 40))}`);
      // 清理：svn revert 回到当前修订（避免污染后续测试与仓库）
      await run('svn', ['revert', 'readme.md'], { cwd: SVN_DIR });
      check('svn 还原测试后工作区干净', (await get('/api/fs?dir=&force=1')).body.entries?.find((e) => e.name === 'readme.md')?.miss !== true, ``);
    }
  } else {
    console.log('⚠️ 跳过 SVN net-check 断言（svn-wc 不存在,先跑 vcs-test 生成）');
  }
  // ---------- 8. 模块索引（md 文件说明注入）：注入/勾选过滤/清除 ----------
  {
    // 第 7 段 SVN 检查切换过 SVNGIT_REPO_DIR，本段恢复 git 仓库
    process.env.SVNGIT_REPO_DIR = GIT_DIR;
    fs.writeFileSync(
      path.join(GIT_DIR, 'api-index-demo.md'),
      `# Api Index Demo
\`\`\`
api-index-demo.md   ← 测试 md 自身
src/
├── app.js          ← 测试应用入口
└── helper.js       ← 测试辅助函数
\`\`\`
| util.js | 测试工具 |
`
    );
    const idxFile = path.join(GIT_DIR, 'api-index-demo.md');
    const preview = await get(`/api/module-index/preview?md=${encodeURIComponent('api-index-demo.md')}`);
    check(
      'module-index preview 解析树图+表格（层级：src/app.js）',
      preview.code === 200 && preview.body.entries?.length === 4 && preview.body.entries.some((e) => e.path === 'src/app.js'),
      `code=${preview.code} entries=${preview.body.entries?.length}`
    );
    const inj = await post('/api/module-index', { dir: '', md: 'api-index-demo.md', included: null });
    check('module-index 注入成功（全保留 4 条）', inj.code === 200 && inj.body.ok === true && inj.body.count === 4, `count=${inj.body.count}`);
    const rd = await get('/api/module-index');
    check(
      'module-index 读取命中（src/app.js → 描述）',
      rd.code === 200 && rd.body.indexes?.['']?.entries?.some((e) => e.path === 'src/app.js' && e.desc.includes('应用入口')),
    );
    const inj2 = await post('/api/module-index', { dir: '', md: 'api-index-demo.md', included: ['util.js'] });
    check('module-index 更新（勾选过滤为 1 条）', inj2.code === 200 && inj2.body.count === 1, `count=${inj2.body.count}`);
    const rd2 = await get('/api/module-index');
    check('module-index 过滤后读取（仅 util.js）', rd2.code === 200 && rd2.body.indexes?.['']?.entries?.length === 1 && rd2.body.indexes[''].entries[0].path === 'util.js');
    const clear = await post('/api/module-index/clear', { dir: '' });
    check('module-index 清除成功', clear.code === 200 && clear.body.ok === true);
    const rd3 = await get('/api/module-index');
    check('module-index 清除后为空', rd3.code === 200 && (rd3.body.indexes?.[''] ?? null) === null);
    fs.rmSync(idxFile, { force: true });
  }
  // ---------- 9. 忽略三向（git）：.gitignore 与 .git/info/exclude 写入/删除（global 涉及用户全局配置，不在此测） ----------
  {
    // target=exclude：写入测试仓库 .git/info/exclude
    const demoFile = path.join(GIT_DIR, 'api-exclude-demo.txt');
    fs.writeFileSync(demoFile, 'x');
    const ex1 = await post('/api/ignore', { path: '', pattern: 'api-exclude-demo.txt', target: 'exclude' });
    check('ignore exclude 写入成功', ex1.code === 200 && ex1.body.ok === true && /info\/exclude/.test(ex1.body.message), `msg=${ex1.body.message}`);
    // 渲染侧兜底：status 无条目文件（exclude 来源）→ /api/fs 标 I（三来源检测回归：此前只认 .gitignore）
    const fsI = await get('/api/fs?dir=');
    check(
      '/api/fs 对 exclude 忽略文件标 I（非 √）',
      fsI.code === 200 && fsI.body.entries?.some((e) => e.name === 'api-exclude-demo.txt' && e.code === 'I'),
      `code=${JSON.stringify(fsI.body.entries?.find((e) => e.name === 'api-exclude-demo.txt')?.code)}`,
    );
    const rd = await get('/api/ignore');
    check(
      'ignore GET 含来源（sources 标 .git/info/exclude）',
      rd.code === 200 && rd.body.rules?.includes('api-exclude-demo.txt') && rd.body.sources?.some((s) => s.pattern === 'api-exclude-demo.txt' && s.where.includes('info/exclude')),
    );
    // target=gitignore（默认）写入仓库 .gitignore
    const gi1 = await post('/api/ignore', { path: '', pattern: 'api-gitignore-demo.txt' });
    check('ignore .gitignore 写入成功', gi1.code === 200 && gi1.body.ok === true && /\.gitignore/.test(gi1.body.message), `msg=${gi1.body.message}`);
    // 删除：ignore-remove 扫三处（exclude 中的规则）
    const rm1 = await post('/api/ignore-remove', { path: '', pattern: 'api-exclude-demo.txt' });
    check('ignore-remove 删除（扫到 exclude）', rm1.code === 200 && rm1.body.ok === true && /info\/exclude/.test(rm1.body.message), `msg=${rm1.body.message}`);
    const rm2 = await post('/api/ignore-remove', { path: '', pattern: 'api-gitignore-demo.txt' });
    check('ignore-remove 删除（.gitignore）', rm2.code === 200 && rm2.body.ok === true, `msg=${rm2.body.message}`);
    fs.rmSync(demoFile, { force: true });

    // 循环守卫：忽略→取消（! 行真实写入测试仓库）→再忽略（清 ! 重写，非"规则已存在"）
    const cyc = await post('/api/ignore', { path: '', pattern: 'api-cyc-demo.txt', target: 'exclude' });
    check('循环-1 忽略写入', cyc.code === 200 && cyc.body.ok === true, `msg=${cyc.body.message}`);
    const cycU = await post('/api/unignore', { path: 'api-cyc-demo.txt' });
    const mockExclude = fs.readFileSync(path.join(GIT_DIR, '.git', 'info', 'exclude'), 'utf8');
    const mainExclude = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), '.git', 'info', 'exclude');
    check(
      '循环-2 取消忽略写对仓库（! 行入测试仓库且不污染主仓库）',
      cycU.code === 200 && cycU.body.ok === true &&
        mockExclude.split('\n').some((l) => l.trim() === '!api-cyc-demo.txt') &&
        (!fs.existsSync(mainExclude) || !fs.readFileSync(mainExclude, 'utf8').includes('api-cyc-demo')),
    );
    const cyc2 = await post('/api/ignore', { path: '', pattern: 'api-cyc-demo.txt', target: 'exclude' });
    const mockExclude2 = fs.readFileSync(path.join(GIT_DIR, '.git', 'info', 'exclude'), 'utf8').split('\n').filter((l) => l.includes('api-cyc-demo'));
    // 有效判定标准：! 行已清（文件仅剩正规则）且 git 判定确实忽略——正规则已存在时提示"已恢复生效"同样算成功
    const igCyc = await run('git', ['check-ignore', '-q', '--', 'api-cyc-demo.txt'], { cwd: GIT_DIR });
    check(
      '循环-3 再忽略生效（! 清掉且 git 判定忽略）',
      cyc2.code === 200 && cyc2.body.ok === true &&
        mockExclude2.length === 1 && mockExclude2[0] === 'api-cyc-demo.txt' && igCyc.code === 0,
      `msg=${cyc2.body.message}`,
    );
    const cycRm = await post('/api/ignore-remove', { path: '', pattern: 'api-cyc-demo.txt' });
    check('循环-4 清理', cycRm.code === 200 && cycRm.body.ok === true, `msg=${cycRm.body.message}`);
    // 跨档取反治理：高层 .gitignore 的 !（优先级高于 exclude）→ target=exclude 忽略应清掉它并生效
    const gifile = path.join(GIT_DIR, '.gitignore');
    const giOrig = fs.readFileSync(gifile, 'utf8');
    fs.writeFileSync(gifile, giOrig.replace(/\n*$/, '') + '\n!api-cyc2-demo.txt\n');
    const c3 = await post('/api/ignore', { path: '', pattern: 'api-cyc2-demo.txt', target: 'exclude' });
    const giAfter = fs.readFileSync(gifile, 'utf8');
    const ig = await run('git', ['check-ignore', '-q', '--', 'api-cyc2-demo.txt'], { cwd: GIT_DIR });
    check(
      '跨档取反被清（高层 ! 移除且 git 判定忽略）',
      c3.code === 200 && c3.body.ok === true && !giAfter.includes('!api-cyc2-demo') && ig.code === 0,
      `msg=${c3.body.message} checkIgnoreCode=${ig.code}`,
    );
    fs.writeFileSync(gifile, giOrig); // 还原 .gitignore 原始内容
    const c3Rm = await post('/api/ignore-remove', { path: '', pattern: 'api-cyc2-demo.txt' });
    check('跨档取反清理', c3Rm.code === 200 && c3Rm.body.ok === true, `msg=${c3Rm.body.message}`);
  }
  // ---------- 9b. 锚定忽略规则 /rel：只忽略那一处（复制到子目录的副本不受影响，目录也不因全忽略变 I） ----------
  {
    const gif = path.join(GIT_DIR, '.gitignore');
    const giBackup = fs.readFileSync(gif, 'utf8');
    const anchorDir = path.join(GIT_DIR, 'api-anchor-dir');
    fs.writeFileSync(path.join(GIT_DIR, 'api-anchor-demo.txt'), 'root');
    fs.mkdirSync(anchorDir, { recursive: true });
    fs.writeFileSync(path.join(anchorDir, 'api-anchor-demo.txt'), 'copy');
    const a1 = await post('/api/ignore', { path: '', pattern: '/api-anchor-demo.txt' });
    check('锚定-1 规则写入成功', a1.code === 200 && a1.body.ok === true, `msg=${a1.body.message}`);
    const igRoot = await run('git', ['check-ignore', '-q', '--', 'api-anchor-demo.txt'], { cwd: GIT_DIR });
    const igSub = await run('git', ['check-ignore', '-q', '--', 'api-anchor-dir/api-anchor-demo.txt'], { cwd: GIT_DIR });
    check('锚定-2 只命中根目录那一处（子目录同名副本不忽略）', igRoot.code === 0 && igSub.code === 1, `root=${igRoot.code} sub=${igSub.code}`);
    const fsRoot = await get('/api/fs?dir=');
    const rootEntry = fsRoot.body.entries?.find((e) => e.name === 'api-anchor-demo.txt');
    const dirEntry = fsRoot.body.entries?.find((e) => e.name === 'api-anchor-dir');
    const fsSub = await get('/api/fs?dir=api-anchor-dir');
    const subEntry = fsSub.body.entries?.find((e) => e.name === 'api-anchor-demo.txt');
    check(
      '锚定-3 文件显示 I、子目录仍为 ?（不因全忽略变 I）、副本为 ?',
      rootEntry?.code === 'I' && dirEntry?.code === '?' && subEntry?.code === '?',
      `root=${rootEntry?.code} dir=${dirEntry?.code} sub=${subEntry?.code}`,
    );
    // 取消忽略写 !rel，再忽略 /rel：两种否定写法都要被清掉，且 git 判定确实忽略（! 行不能留下反覆盖）
    const a2 = await post('/api/unignore', { path: 'api-anchor-demo.txt' });
    const a3 = await post('/api/ignore', { path: '', pattern: '/api-anchor-demo.txt' });
    const giLines = fs.readFileSync(gif, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l.includes('api-anchor-demo'));
    const igAgain = await run('git', ['check-ignore', '-q', '--', 'api-anchor-demo.txt'], { cwd: GIT_DIR });
    check(
      '锚定-4 取消忽略→再忽略生效（否定行已清、git 判定忽略）',
      a2.code === 200 && a2.body.ok === true && a3.code === 200 && a3.body.ok === true &&
        giLines.length === 1 && giLines[0] === '/api-anchor-demo.txt' && igAgain.code === 0,
      `lines=${JSON.stringify(giLines)} checkIgnore=${igAgain.code} msg=${a3.body.message}`,
    );
    const a4 = await post('/api/ignore-remove', { path: '', pattern: '/api-anchor-demo.txt' });
    check('锚定-5 规则清理', a4.code === 200 && a4.body.ok === true, `msg=${a4.body.message}`);
    fs.rmSync(path.join(GIT_DIR, 'api-anchor-demo.txt'), { force: true });
    fs.rmSync(anchorDir, { recursive: true, force: true });
    fs.writeFileSync(gif, giBackup);
  }
  // ---------- 10. 目录全忽略 → I（.claude 场景：目录名不命中规则,内部文件全部被忽略） ----------
  {
    const gif = path.join(GIT_DIR, '.gitignore');
    const giBackup = fs.readFileSync(gif, 'utf8');
    fs.writeFileSync(gif, giBackup.replace(/\n*$/, '') + '\n*.local.json\n');
    fs.mkdirSync(path.join(GIT_DIR, 'cfg-dir'), { recursive: true });
    fs.writeFileSync(path.join(GIT_DIR, 'cfg-dir', 'settings.local.json'), '{}');
    const fsDir = await get('/api/fs?dir=');
    check(
      '目录全忽略显示 I（.claude 场景）',
      fsDir.code === 200 && fsDir.body.entries?.some((e) => e.name === 'cfg-dir' && e.code === 'I'),
      `code=${JSON.stringify(fsDir.body.entries?.find((e) => e.name === 'cfg-dir')?.code)}`,
    );
    fs.rmSync(path.join(GIT_DIR, 'cfg-dir'), { recursive: true, force: true });
    fs.writeFileSync(gif, giBackup);
  }

  // ---------- 11. 磁盘缺失条目（git " D" → '!'）：/api/fs 合并 miss 行 + revert 拉回 ----------
  {
    const delFile = path.join(GIT_DIR, 'del.txt');
    if (fs.existsSync(delFile)) fs.rmSync(delFile, { force: true });
    const fsRoot = await get('/api/fs?dir=&force=1');
    const entry = fsRoot.body.entries?.find((e) => e.name === 'del.txt');
    check(
      'git 缺失文件显示 ! + miss 标记',
      fsRoot.code === 200 && entry?.code === '!' && entry?.miss === true,
      `entry=${JSON.stringify(entry)}`,
    );
    const rev = await post('/api/revert', { paths: ['del.txt'] });
    check('git 缺失文件还原成功（checkout 拉回）', rev.code === 200 && rev.body.ok === true, `msg=${rev.body.message}`);
    check('git 还原后文件回到磁盘', fs.existsSync(delFile));
    const fsRoot2 = await get('/api/fs?dir=');
    const entry2 = fsRoot2.body.entries?.find((e) => e.name === 'del.txt');
    check('git 还原后 miss 行消失（回到干净）', fsRoot2.code === 200 && !entry2?.miss && (entry2?.code ?? '') === '', `entry=${JSON.stringify(entry2)}`);
    // 缺失文件"从版本库删除"（有意删除未走移除流程）：git rm --cached 只清索引、不碰磁盘 → 行消失
    if (fs.existsSync(delFile)) fs.rmSync(delFile, { force: true });
    const del2 = await post('/api/delete', { paths: ['del.txt'] });
    check('git 缺失文件从版本库删除成功', del2.code === 200 && del2.body.ok === true, `msg=${del2.body.message}`);
    const fsRootD = await get('/api/fs?dir=');
    const entryD = fsRootD.body.entries?.find((e) => e.name === 'del.txt');
    check('git 删除后缺失行消失（版本库记录已清）', fsRootD.code === 200 && (entryD === undefined || !entryD?.miss), `entry=${JSON.stringify(entryD)}`);
    // 删除后仍可改主意：HEAD 还在，还原可拉回文件
    const rev2 = await post('/api/revert', { paths: ['del.txt'] });
    check('git 从版本库删除后可再还原（HEAD 仍在）', rev2.code === 200 && rev2.body.ok === true && fs.existsSync(delFile), `msg=${rev2.body.message}`);
    const fsRoot3 = await get('/api/fs?dir=');
    check('git 再还原后干净', fsRoot3.code === 200 && (fsRoot3.body.entries?.find((e) => e.name === 'del.txt')?.code ?? '') === '', `entry=${JSON.stringify(fsRoot3.body.entries?.find((e) => e.name === 'del.txt'))}`);
  }

  // ---------- 12. 还原到指定版本（git checkout REV -- path，历史视图右键） ----------
  {
    const f = path.join(GIT_DIR, 'readme.md');
    // 内容带时间戳：测试仓库 HEAD 可能正好就是 "version-one"（固定基线提交已不在时 setup 会 reset 到 HEAD），
    // 写同样内容会得到"nothing to commit"，把本段的准备步骤误判成失败
    fs.writeFileSync(f, `version-one-${Date.now()}\n`);
    const c1 = await post('/api/commit', { paths: ['readme.md'], message: 'v1' });
    check('restore-version 准备：v1 提交成功', c1.code === 200 && c1.body.ok === true, `msg=${c1.body.message}`);
    fs.writeFileSync(f, 'version-two\n');
    // 还原到 BASE（根提交），工作区 ≠ HEAD → M；内容断言动态取 base 版本（测试仓库 readme 内容随维护变化）
    const revBase = (await run('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: GIT_DIR })).stdout.trim();
    const baseContent = (await run('git', ['show', `${revBase}:readme.md`], { cwd: GIT_DIR })).stdout;
    const rv = await post('/api/restore-version', { path: 'readme.md', rev: revBase });
    check('git 还原到指定版本成功', rv.code === 200 && rv.body.ok === true, `msg=${rv.body.message}`);
    // 按行尾无关比较：Windows + core.autocrlf=true 时检出会把 LF 写成 CRLF（git 的正常行为，
    // 不是还原出错），直接比对内容这条断言就只在 Linux 上成立
    const eolInsensitive = (s) => s.replace(/\r\n/g, '\n');
    check('git 还原后文件内容为该版本内容', eolInsensitive(fs.readFileSync(f, 'utf8')) === eolInsensitive(baseContent), `got=${JSON.stringify(fs.readFileSync(f, 'utf8'))}`);
    const st12 = await get('/api/status');
    const item12 = st12.body.items?.find((i) => i.path === 'readme.md');
    check('git restore 后显示 M（工作区修改，可提交）', st12.code === 200 && item12?.code === 'M', `code=${item12?.code}`);
  }

  // ---------- 13. 行数过滤（/api/line-scan） ----------
  {
    const lineDir = path.join(GIT_DIR, 'line-scan-fixture');
    fs.mkdirSync(path.join(lineDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(lineDir, 'five.txt'), '1\n2\n3\n4\n5\n');
    // 无尾换行：19 个 \n + 最后一行 = 20 行
    fs.writeFileSync(path.join(lineDir, 'sub', 'twenty.txt'), Array.from({ length: 20 }, (_, i) => String(i)).join('\n'));
    fs.writeFileSync(path.join(lineDir, 'hundred.txt'), 'x\n'.repeat(100));
    fs.writeFileSync(path.join(lineDir, 'empty.txt'), '');
    fs.writeFileSync(path.join(lineDir, 'binary.dat'), Buffer.from([0, 1, 2, 3, 10]));

    const findNode = (nodes, target) => {
      for (const node of nodes ?? []) {
        if (node.path === target) return node;
        const hit = findNode(node.children, target);
        if (hit) return hit;
      }
      return null;
    };

    const gte20 = await getNdjson('/api/line-scan?dir=line-scan-fixture&op=gte&value=20');
    const paths20 = treePaths(gte20.done?.tree);
    check(
      '行数扫描 gte 20：命中 2 个文件',
      gte20.code === 200 && gte20.done?.matched === 2,
      `done=${JSON.stringify(gte20.done && { matched: gte20.done.matched, scanned: gte20.done.scanned })}`,
    );
    check(
      '行数扫描 gte 20：树按目录归属含 20 行与 100 行文件',
      paths20.includes('line-scan-fixture/sub/twenty.txt') && paths20.includes('line-scan-fixture/hundred.txt'),
      `paths=${paths20.join(',')}`,
    );
    check(
      '行数扫描：节点带准确行数（无尾换行算一行）',
      findNode(gte20.done?.tree, 'line-scan-fixture/sub/twenty.txt')?.lines === 20 &&
        findNode(gte20.done?.tree, 'line-scan-fixture/hundred.txt')?.lines === 100,
      `twenty=${findNode(gte20.done?.tree, 'line-scan-fixture/sub/twenty.txt')?.lines} hundred=${findNode(gte20.done?.tree, 'line-scan-fixture/hundred.txt')?.lines}`,
    );
    check(
      '行数扫描：空文件与二进制文件被跳过',
      (gte20.done?.skippedEmpty ?? 0) >= 1 && (gte20.done?.skippedBinary ?? 0) >= 1,
      `empty=${gte20.done?.skippedEmpty} binary=${gte20.done?.skippedBinary}`,
    );

    const gt20 = await getNdjson('/api/line-scan?dir=line-scan-fixture&op=gt&value=20');
    check(
      '行数扫描 gt 20：严格大于（20 行文件不命中）',
      gt20.done?.matched === 1 && treePaths(gt20.done?.tree).includes('line-scan-fixture/hundred.txt'),
      `matched=${gt20.done?.matched}`,
    );

    const lt20 = await getNdjson('/api/line-scan?dir=line-scan-fixture&op=lt&value=20');
    check(
      '行数扫描 lt 20：只有 5 行文件（空文件跳过）',
      lt20.done?.matched === 1 && treePaths(lt20.done?.tree).includes('line-scan-fixture/five.txt'),
      `matched=${lt20.done?.matched}`,
    );

    const gte5 = await getNdjson('/api/line-scan?dir=line-scan-fixture&op=gte&value=5');
    check('行数扫描 gte 5：边界值命中（5 行 = ≥ 5）', gte5.done?.matched === 3, `matched=${gte5.done?.matched}`);

    const sub = await getNdjson('/api/line-scan?dir=line-scan-fixture/sub&op=gte&value=1');
    const subPaths = treePaths(sub.done?.tree);
    check(
      '行数扫描限定子目录：不越界到兄弟目录',
      sub.done?.matched === 1 && subPaths.includes('line-scan-fixture/sub/twenty.txt') && !subPaths.includes('line-scan-fixture/five.txt'),
      `paths=${subPaths.join(',')}`,
    );

    const badOp = await get('/api/line-scan?dir=line-scan-fixture&op=xx&value=5');
    check('行数扫描：非法比较符 400', badOp.code === 400, `code=${badOp.code}`);
    const badValue = await get('/api/line-scan?dir=line-scan-fixture&op=gte&value=0');
    check('行数扫描：0 行阈值 400', badValue.code === 400, `code=${badValue.code}`);
    const outOfScope = await get('/api/line-scan?dir=../&op=gte&value=5');
    check('行数扫描：目录越界 403', outOfScope.code === 403, `code=${outOfScope.code}`);

    fs.rmSync(lineDir, { recursive: true, force: true });
  }
} finally {
  // ---------- teardown：重置仓库,仅保留 api 测试文件之外的状态 ----------
  process.env.SVNGIT_REPO_DIR = GIT_DIR;
  const b4t = await run('git', ['cat-file', '-t', GIT_BASE_COMMIT], { cwd: GIT_DIR });
  await run('git', ['reset', '-q', '--hard', b4t.code === 0 ? GIT_BASE_COMMIT : 'HEAD'], { cwd: GIT_DIR });
  fs.rmSync(path.join(GIT_DIR, 'api-cache-test.txt'), { force: true });
  fs.rmSync(path.join(GIT_DIR, 'api-keep-test.txt'), { force: true });
  fs.rmSync(path.join(GIT_DIR, 'line-scan-fixture'), { recursive: true, force: true });
  await handle.close();
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
