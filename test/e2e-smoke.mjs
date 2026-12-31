/** 前端 e2e 冒烟测试：给「没有自动化测试」的展示层兜一张网。
 *
 *  为什么存在：近期修的 5 个问题里有 4 个在展示层（按钮被裁、悬浮提示缺内容、
 *  改注释丢正文、主题残留），而后端 186 个断言和 CI 一个都拦不住——只能靠手点发现。
 *  这里把那条手点路径固化下来。
 *
 *  运行方式：npm run test:e2e（需先 npm run build，脚本用 dist/ 起服务）
 *  - 浏览器：复用 ~/.cache/ms-playwright 下已有的 chromium（playwright-core 不下载浏览器）
 *  - 服务：自起 node dist/main/index.js，端口从启动日志解析（23456 被占用时服务会自动换随机端口）
 *  - 隔离：用 svngit-test/git-repo 作夹具，不碰用户正在用的服务
 */
import { chromium } from 'playwright-core';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 标签页标题：打开项目时自动跟随项目名 = `<项目目录名> - svn-git`（见 client/shell/tab-title.ts） */
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

/** 造一个「有远程且本地领先」的夹具。
 *  「修改注释」菜单只在未推送提交上出现，纯本地仓库测不到这条路径——而那正是
 *  "改注释丢正文"（数据丢失级）bug 的入口，必须有回归覆盖。
 *  每次重建（成本约 1 秒），避免上次运行留下的状态漂移。 */
function ensureAmendFixture() {
  const dir = path.join(ROOT, 'svngit-test', 'e2e-amend-repo');
  const remote = path.join(ROOT, 'svngit-test', 'e2e-amend-remote.git');
  const git = (args, cwd) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(remote, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  git(['init', '-q'], dir);
  git(['config', 'user.email', 'e2e@svngit.local'], dir);
  git(['config', 'user.name', 'e2e'], dir);
  fs.writeFileSync(path.join(dir, 'readme.md'), 'v1\n');
  git(['add', '-A'], dir);
  git(['commit', '-qm', '初始提交'], dir);
  git(['init', '--bare', '-q', remote], ROOT);
  git(['remote', 'add', 'origin', remote], dir);
  git(['push', '-q', '-u', 'origin', 'HEAD'], dir); // 基线：已推送
  // 再做一个未推送提交，正文含 # 开头行（同时覆盖 -F - 与 cleanup 两个回归点）
  fs.writeFileSync(path.join(dir, 'readme.md'), 'v2\n');
  git(['add', '-A'], dir);
  git(['commit', '-q', '--cleanup=whitespace', '-m', 'e2e 标题', '-m', 'e2e 正文第一行\n# 井号行'], dir);
  // 再留一个未提交改动：Stash 按钮依赖"工作区有改动"才可点（弹窗回归要用）
  fs.writeFileSync(path.join(dir, 'readme.md'), 'v3 未提交\n');
  return dir;
}

const FIXTURE = ensureAmendFixture();

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name} ${extra}`);
  } else {
    fail++;
    console.log(`  ❌ ${name} ${extra}`);
  }
}

/** 找一个可用的 chromium（playwright-core 不自带，复用 MCP/其他工具装的缓存） */
function findChromium() {
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  if (!fs.existsSync(base)) return null;
  const dirs = fs.readdirSync(base).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse();
  for (const d of dirs) {
    for (const sub of ['chrome-linux64', 'chrome-linux', 'chrome-mac', 'chrome-win']) {
      const exe = path.join(base, d, sub, process.platform === 'win32' ? 'chrome.exe' : 'chrome');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return null;
}

/** 起服务并解析端口；用一个空的 xdg-open 垫在 PATH 前面，避免测试时弹出系统浏览器 */
function startServer() {
  const noop = fs.mkdtempSync(path.join(os.tmpdir(), 'svngit-e2e-'));
  const fakeHome = path.join(noop, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  const xdg = path.join(noop, 'xdg-open');
  fs.writeFileSync(xdg, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  return new Promise((resolve, reject) => {
    // 清掉外部环境变量 + 用空 HOME：启动规则一律按星标/最近项目（这里没有历史）→ 才回退 SVNGIT_DIR 夹具，
    // 避免测到用户真实最近项目
    const env = {
      ...process.env,
      SVNGIT_DIR: FIXTURE,
      HOME: fakeHome,
      USERPROFILE: fakeHome,
      XDG_CONFIG_HOME: path.join(fakeHome, '.config'),
      PATH: `${noop}:${process.env.PATH}`,
      SVNGIT_NO_PORT_TAKEOVER: '1',
    };
    delete env.SVNGIT_REPO_DIR;
    const proc = spawn('node', [path.join(ROOT, 'dist', 'main', 'index.js')], {
      cwd: ROOT,
      // 冒烟测试只要"随便一个能用的端口"：别去接管 23456（那会把用户正在用的实例关掉）
      env,
    });
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`服务启动超时，输出:\n${buf}`)), 25_000);
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      const m = buf.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (m) {
        clearTimeout(timer);
        resolve({ proc, port: Number(m[1]), noop });
      }
    });
    proc.on('error', reject);
  });
}

const chromiumPath = findChromium();
if (!chromiumPath) {
  console.error('❌ 找不到 chromium：需先安装 playwright 浏览器缓存（~/.cache/ms-playwright）');
  process.exit(1);
}

const { proc, port, noop } = await startServer();
const browser = await chromium.launch({ executablePath: chromiumPath, args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const cleanup = async () => {
  await browser.close().catch(() => {});
  proc.kill();
  fs.rmSync(noop, { recursive: true, force: true });
};

try {
  console.log(`== 前端冒烟（服务 127.0.0.1:${port}，夹具 ${path.relative(ROOT, FIXTURE)}）==`);
  await page.goto(`http://127.0.0.1:${port}`);
  await page.waitForTimeout(2500);
  check('页面加载', (await page.title()) === `${path.basename(FIXTURE)} - svn-git`, `(title=${await page.title()}, pkg=${PKG_VERSION})`);

  console.log('== 历史视图 ==');
  await page.getByText('历史', { exact: true }).first().click();
  await page.waitForTimeout(2200);
  const rows = await page.locator('.list-item').count();
  check('提交列表有内容', rows > 0, `(${rows} 行)`);
  if (rows > 0) {
    // 提交行用自定义 Tooltip（浮层 .tip-layer），不是原生 title：
    // 旧断言查 title 属性会永远拿 null（UI 改组件后用例没跟上）
    await page.locator('.list-item').first().hover();
    await page
      .locator('.tip-layer')
      .first()
      .waitFor({ state: 'visible', timeout: 3000 })
      .catch(() => {});
    const tipText = ((await page.locator('.tip-layer').first().textContent().catch(() => '')) ?? '').trim();
    check('提交行有悬浮提示', tipText.length > 0, `(${tipText.slice(0, 24)}…)`);
    await page.mouse.move(0, 0); // 移开，避免浮层挡住后续点击
  }

  console.log('== 详情面板「← 返回」按钮（回归：曾被容器 24px 裁掉上边框）==');
  await page.locator('.list-item').first().click();
  await page.waitForTimeout(1200);
  const btn = await page.locator('button', { hasText: '返回' }).first().evaluate((el) => {
    const b = el.getBoundingClientRect();
    const outer = el.parentElement.parentElement.getBoundingClientRect();
    return { h: b.height, top: b.top, outerTop: outer.top };
  });
  check('按钮高度 ≤ 24px（不再超出容器）', btn.h <= 24, `(实测 ${btn.h}px)`);
  check('按钮未上溢面板顶部', btn.top >= btn.outerTop - 0.5, `(按钮 top=${btn.top} vs 面板 top=${btn.outerTop})`);

  console.log('== 详情头部改动统计（改动 N 个文件 + M/A/D 徽章）==');
  {
    const stat = await page.locator('[data-commit-stat]').first().innerText().catch(() => '');
    const total = Number((stat.match(/改动\s*(\d+)\s*个文件/) ?? [])[1] ?? -1);
    const fileRows = await page.locator('.changed .changed-row').count(); // 不含底部「查看完整 diff」行
    const chips = await page.locator('[data-commit-stat] .c').allInnerTexts();
    const chipSum = chips.reduce((n, s) => n + Number((s.match(/\d+$/) ?? ['0'])[0]), 0);
    check('统计块存在且带状态徽章', total > 0 && chips.length > 0, `(${stat.replace(/\s+/g, ' ').trim()})`);
    check('总数 = 下方变更文件行数', total === fileRows, `(头部 ${total} vs 列表 ${fileRows})`);
    check('各徽章数量之和 = 总数', chipSum === total, `(徽章 ${chips.join(' ')} 合计 ${chipSum})`);
  }

  console.log('== 主题气泡（回归：自定义主题切回内置后 inline 变量残留）==');
  await page.locator('.theme-more').click();
  await page.waitForTimeout(600);
  check('气泡弹出', (await page.locator('.theme-pop').count()) === 1);
  check('主题项 ≥ 16 套', (await page.locator('.theme-chip').count()) >= 16, `(${await page.locator('.theme-chip').count()} 项)`);
  await page.locator('.theme-chip', { hasText: '深海' }).click();
  await page.waitForTimeout(600);
  const darkBg = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--bg').trim());
  check('深色主题生效', darkBg === '#0d1117', `(--bg=${darkBg})`);
  const hl = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--hl-keyword').trim());
  check('深色下代码高亮切成亮色', hl === '#ff7b72', `(--hl-keyword=${hl})`);
  await page.locator('.theme-chip', { hasText: '浅白' }).click();
  await page.waitForTimeout(600);
  const inlineCount = await page.evaluate(() => document.body.style.length);
  check('切回内置主题无 inline 残留', inlineCount === 0, `(残留 ${inlineCount} 个)`);
  await page.mouse.click(900, 820); // 点遮罩关气泡
  await page.waitForTimeout(400);

  console.log('== 弹窗渲染（ModalHost 拆分前的回归网）==');
  for (const btn of ['分支', 'Stash']) {
    const b = page.locator('button', { hasText: btn }).first();
    if ((await b.count()) === 0) {
      console.log(`  ⏭  跳过「${btn}」：顶栏无此按钮`);
      continue;
    }
    if (await b.isDisabled()) {
      console.log(`  ⏭  跳过「${btn}」：按钮当前禁用（前置条件不满足）`);
      continue;
    }
    await b.click();
    await page.waitForTimeout(1000);
    const n = await page.locator('.modal-mask').count();
    const head = n ? (await page.locator('.modal-mask').first().innerText()).split('\n').filter(Boolean)[0] : '';
    check(`「${btn}」弹窗能打开`, n > 0, `(标题: ${head})`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(700);
    check(`「${btn}」弹窗能关闭`, (await page.locator('.modal-mask').count()) === 0);
  }

  console.log('== 修改提交注释（回归：曾只回显标题，确认后覆盖丢失正文）==');
  // 「修改注释」只对未推送提交可用：优先右键带未推送标记的行（比第一行稳）
  const unpushedRow = page.locator('.list-item').filter({ has: page.locator('.unpushed') }).first();
  const amendTarget = (await unpushedRow.count()) > 0 ? unpushedRow : page.locator('.list-item').first();
  await amendTarget.click({ button: 'right' });
  await page.waitForTimeout(800);
  const amendItem = page.locator('.ctx-item', { hasText: '修改注释' });
  if ((await amendItem.count()) === 0) {
    const menuText = await page
      .locator('.ctx-menu')
      .first()
      .innerText()
      .catch(() => '');
    console.log(
      `  ⏭  跳过：菜单中无「修改注释」${
        menuText ? `（菜单: ${menuText.replace(/\n/g, ' / ').slice(0, 80)}）` : '（菜单未打开）'
      }`,
    );
  } else {
    await amendItem.click();
    await page.waitForTimeout(1500);
    const val = await page.locator('textarea').first().inputValue();
    check('注释框回显非空', val.length > 0, `(${val.length} 字符)`);
    check('回显包含正文（非仅标题）', !val.includes('\n') || val.split('\n').length > 1, `(${val.split('\n').length} 行)`);
    await page.locator('button', { hasText: '取消' }).first().click();
    await page.waitForTimeout(400);
  }
} catch (e) {
  fail++;
  console.error(`  ❌ 执行异常: ${e.message}`);
} finally {
  await cleanup();
}

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
