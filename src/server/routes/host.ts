/** 宿主环境域端点：跟**运行本工具的这台机器**打交道（打开方式/图标/字体/环境安装/目录选择）。
 *  与仓库无关——路径可以不在任何仓库内，故不做 inRepoRoot 校验。
 *  （名字不叫 sys：项目里已有 src/platform/ 做平台抽象，"系统"太笼统，容易和它撞语义。） */

import fs from 'node:fs';
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { detectRepo } from '../../vcs/detect.js';
import { platform } from '../../platform/index.js';
import { BINARY_EXTS, compareName } from '../../shared/types.js';
import { run } from '../../vcs/exec.js';
import { buildGitSshEnvironment, githubSshKeyArgument, isGitAuthenticationError } from '../../vcs/git-ssh.js';
import { createAskPass } from '../../vcs/git.js';
import { gitAuthFor } from '../../config.js';
import { resolveSvnBin } from '../../vcs/svn.js';
import { isAuthLike } from '../../vcs/auth-errors.js';
import { inRepoRoot } from '../path-safety.js';
import { sendJson, readBody, type Ctx } from '../http/response.js';
import { vcsOf, START_DIR } from '../repo-context.js';
import { MSG_PATH_OUT_OF_BOUNDS } from '../errors.js';
import { t } from '../../shared/i18n/index.js';
import type { RepoInfo } from '../../vcs/index.js';

/** 纯 node（浏览器/--browser 模式）的系统目录选择框：Linux zenity/kdialog、Windows PowerShell、macOS osascript。
 *  Electron 打包版走注入的 pickDirHandler，不经过这里。取消返回 path=null；环境没有可用工具返回 unsupported。 */
function pickDirSystem(): Promise<{ path: string | null; unsupported: boolean }> {
  const title = t('srv.pickDirTitle');
  return new Promise((resolve) => {
    const tryCmd = (cmd: string, args: string[], onOut: (out: string) => string | null, next: () => void) => {
      const child = spawn(cmd, args, { windowsHide: true });
      let out = '';
      let err = '';
      let done = false;
      child.stdout.on('data', (d) => (out += d.toString()));
      child.stderr.on('data', (d) => (err += d.toString()));
      child.on('error', () => {
        if (done) return;
        done = true;
        next(); // 命令不存在（ENOENT）→ 试下一个
      });
      child.on('close', (code) => {
        if (done) return;
        done = true;
        if (code === 0) resolve({ path: onOut(out), unsupported: false });
        else if (code === 1 || /cancel/i.test(err)) resolve({ path: null, unsupported: false }); // 用户取消
        else next();
      });
    };
    if (process.platform === 'win32') {
      const ps = [
        'Add-Type -AssemblyName System.Windows.Forms;',
        '$f = New-Object System.Windows.Forms.FolderBrowserDialog;',
        `$f.Description = '${title.replace(/'/g, "''")}';`,
        "if ($f.ShowDialog() -eq 'OK') { Write-Output $f.SelectedPath }",
      ].join(' ');
      tryCmd('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], (o) => o.trim() || null, () =>
        resolve({ path: null, unsupported: true }),
      );
      return;
    }
    if (process.platform === 'darwin') {
      tryCmd(
        'osascript',
        ['-e', `POSIX path of (choose folder with prompt "${title.replace(/"/g, '\\"')}")`],
        (o) => o.trim().replace(/\/+$/, '') || null,
        () => resolve({ path: null, unsupported: true }),
      );
      return;
    }
    // Linux：zenity 优先，其次 kdialog
    tryCmd('zenity', ['--file-selection', '--directory', `--title=${title}`], (o) => o.trim().split('\n')[0]?.trim() || null, () => {
      tryCmd('kdialog', ['--title', title, '--getexistingdirectory', os.homedir()], (o) => o.trim() || null, () =>
        resolve({ path: null, unsupported: true }),
      );
    });
  });
}

/** 系统目录选择器（Electron dialog 注入；纯 node 为 null） */
let pickDirHandler: (() => Promise<string | null>) | null = null;
export function setPickDirHandler(fn: () => Promise<string | null>): void {
  pickDirHandler = fn;
}

/** 系统「另存为」对话框（Electron dialog 注入；纯 node / 浏览器模式为 null）。
 *  与 pickDirHandler 分开：导出报告需要**预填文件名**、并默认落在项目目录——
 *  目录选择器给不了文件名，浏览器端的 showSaveFilePicker 也控制不了初始目录。 */
let saveFileHandler: ((opts: { defaultPath: string; filterName: string }) => Promise<string | null>) | null = null;
export function setSaveFileHandler(fn: (opts: { defaultPath: string; filterName: string }) => Promise<string | null>): void {
  saveFileHandler = fn;
}

/** 目录浏览（打开仓库页用）：列目录 + 仓库识别 */
/** Windows 盘符列表（目录浏览器的「此电脑」层）；Linux 返回空数组。
 *  用 A-Z + existsSync 试探：不在 PATH 上起 wmic/PowerShell（右键弹窗里点开就要出结果）；
 *  空光驱/未就绪的盘 existsSync 为 false，自然被过滤掉。 */
function listDrives(): { name: string; path: string }[] {
  if (process.platform !== 'win32') return [];
  const out: { name: string; path: string }[] = [];
  for (let c = 'A'.charCodeAt(0); c <= 'Z'.charCodeAt(0); c++) {
    const letter = String.fromCharCode(c);
    const root = `${letter}:\\`;
    try {
      if (fs.existsSync(root)) out.push({ name: `${letter}:`, path: root });
    } catch {
      /* 设备未就绪/无权限：跳过 */
    }
  }
  return out;
}

function browseDirs(dir: string): { entries: { name: string; isDir: boolean }[]; repo: RepoInfo | null } {
  const out: { name: string; isDir: boolean }[] = [];
  const cur = path.resolve(dir);
  // readdirSync 的原始 errno 错误（带 code）直接上抛：路由层按 ENOENT 给"目录不存在"的友好文案——
  // 若包成新 Error 会把 code 丢掉，没法区分"不存在"与"没权限"等
  const entries = fs.readdirSync(cur);
  if (cur !== '/') out.push({ name: '..', isDir: true });
  const dirs: string[] = [];
  const files: string[] = [];
  for (const n of entries) {
    if (n.startsWith('.')) continue; // 隐藏目录默认过滤
    let isDir = false;
    try {
      isDir = fs.statSync(path.join(cur, n)).isDirectory();
    } catch {
      continue;
    }
    if (isDir) dirs.push(n);
    else files.push(n);
  }
  dirs.sort(compareName);
  files.sort(compareName);
  for (const d of dirs) out.push({ name: d, isDir: true });
  for (const f of files) out.push({ name: f, isDir: false });
  return { entries: out, repo: detectRepo(cur) };
}

/** 扩展名 → MIME（办公文档/图片/文本/压缩包,用于匹配系统 .desktop 程序） */
const EXT_MIME: Record<string, string> = {
  pdf: 'application/pdf', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text', ods: 'application/vnd.oasis.opendocument.spreadsheet', odp: 'application/vnd.oasis.opendocument.presentation',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp', ico: 'image/x-icon',
  txt: 'text/plain', md: 'text/markdown', log: 'text/plain', rst: 'text/plain', csv: 'text/csv',
  html: 'text/html', htm: 'text/html', xhtml: 'application/xhtml+xml', xml: 'text/xml', mhtml: 'application/x-mimearchive',
  zip: 'application/zip', rar: 'application/vnd.rar', '7z': 'application/x-7z-compressed', tar: 'application/x-tar', gz: 'application/gzip',
};

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, url } = ctx;
  const p = url.pathname;

      if (p === '/api/fonts') {
        // 系统字体表（字体设置：不存在的字体不给选；系统级查询无仓库语义，仅受 CSRF 同源限制）
        sendJson(res, 200, { families: platform.listFontFamilies() });
        return true;
      }

      if (p === '/api/drives') {
        // 目录浏览器的「此电脑」层：盘符之上没有真实目录，只能前端合成这一级
        sendJson(res, 200, { drives: listDrives() });
        return true;
      }

      if (p === '/api/browse') {
        const dir = String(url.searchParams.get('path') ?? START_DIR);
        try {
          const result = browseDirs(dir);
          sendJson(res, 200, { ...result, dir });
        } catch (e) {
          // 打错路径（目录不存在）等：400 + 明确原因，前端错误条直接显示；
          // 原先裸抛 → 全局 500「服务器内部错误」，用户输入错路径时不知所以
          const err = e as NodeJS.ErrnoException;
          const msg = err.code === 'ENOENT' ? t('srv.dirNotFound', { path: dir }) : t('srv.readDirFailed', { msg: err.message });
          sendJson(res, 400, { error: msg });
        }
        return true;
      }

      if (p === '/api/mkdir' && req.method === 'POST') {
        // 目录选择器：新建文件夹——系统级目录操作（打开项目的路径选择处使用,路径可不在任何仓库内,
        // 无仓库路径语义,故不做 inRepoRoot 校验,仅受 CSRF 同源限制（本地凭证场景））
        const body = await readBody(req);
        const dir = String(body.path ?? '');
        if (!dir) {
          // 路径为空
          sendJson(res, 400, { error: t('srv.pathEmpty') });
          return true;
        }
        try {
          fs.mkdirSync(dir);
          sendJson(res, 200, { ok: true });
        } catch (e) {
          sendJson(res, 500, { error: (e as Error).message });
        }
        return true;
      }

      if (p === '/api/rename' && req.method === 'POST') {
        // 目录选择器：重命名文件夹——同 mkdir,系统级操作不校验仓库路径。
        const body = await readBody(req);
        const from = String(body.from ?? '');
        const to = String(body.to ?? '');
        if (!from || !to) {
          // 路径为空
          sendJson(res, 400, { error: t('srv.pathEmpty') });
          return true;
        }
        try {
          fs.renameSync(from, to);
          sendJson(res, 200, { ok: true });
        } catch (e) {
          sendJson(res, 500, { error: (e as Error).message });
        }
        return true;
      }

      if (p === '/api/open-url' && req.method === 'POST') {
        // 用系统默认浏览器打开外链（GitHub 仓库页等）——仅 http(s)：
        // xdg-open/start 能打开的东西很多（file://、注册协议…），限协议把命令面收窄
        const body = await readBody(req);
        const target = String(body.url ?? '');
        if (!/^https?:\/\//i.test(target)) {
          // 仅支持 http/https 链接
          sendJson(res, 400, { error: t('srv.badUrl') });
          return true;
        }
        platform.openUrl(target);
        sendJson(res, 200, { ok: true });
        return true;
      }

      if (p === '/api/pick-dir') {
        // 系统目录选择对话框：Electron 用注入的 dialog；浏览器/纯 node 模式用系统工具（zenity/kdialog/PowerShell/osascript）
        if (pickDirHandler) {
          const picked = await pickDirHandler();
          sendJson(res, 200, { path: picked, unsupported: false });
          return true;
        }
        sendJson(res, 200, await pickDirSystem());
        return true;
      }

      if (p === '/api/pick-save-file' && req.method === 'POST') {
        // 系统「另存为」对话框（导出报告用）：默认目录 + 预填文件名由调用方给，
        // 用户选完返回**完整路径**；纯 node / 浏览器模式返回 unsupported，前端自行降级。
        if (!saveFileHandler) {
          sendJson(res, 200, { path: null, unsupported: true });
          return true;
        }
        const body = await readBody(req);
        const startDir = String(body.startDir ?? '');
        const name = String(body.name ?? '');
        if (!name) {
          // 路径为空
          sendJson(res, 400, { error: t('srv.pathEmpty') });
          return true;
        }
        // 默认路径 = 项目目录/文件名（项目目录不存在就退回文件名本身，让对话框用系统默认位置）
        const defaultPath = startDir && fs.existsSync(startDir) ? path.join(startDir, name) : name;
        try {
          const picked = await saveFileHandler({ defaultPath, filterName: t('srv.mdFilter') });
          sendJson(res, 200, { path: picked, unsupported: false });
        } catch (e) {
          sendJson(res, 500, { error: (e as Error).message });
        }
        return true;
      }

      if (p === '/api/save-text' && req.method === 'POST') {
        // 把前端生成的文本落到用户刚在「另存为」里选的路径（宿主级操作：路径可不在任何仓库内，
        // 与 mkdir / rename 同一档权限——只受 CSRF 同源限制）。写盘面收窄的三条约束：
        // 必须是绝对路径、父目录必须已存在（不隐式 mkdir）、目标不能是目录。
        const body = await readBody(req);
        const target = String(body.path ?? '');
        const content = String(body.content ?? '');
        if (!target || !path.isAbsolute(target)) {
          // 路径为空
          sendJson(res, 400, { error: t('srv.pathEmpty') });
          return true;
        }
        const parent = path.dirname(target);
        if (!fs.existsSync(parent) || !fs.statSync(parent).isDirectory()) {
          sendJson(res, 400, { error: t('srv.dirNotFound', { path: parent }) });
          return true;
        }
        if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
          sendJson(res, 400, { error: t('srv.saveTargetIsDir', { path: target }) });
          return true;
        }
        try {
          // 报告是纯文本：显式 utf8（不用 encodeText——那是给仓库内文件保留原编码用的）
          fs.writeFileSync(target, content, 'utf8');
          sendJson(res, 200, { ok: true, path: target });
        } catch (e) {
          sendJson(res, 500, { error: t('srv.writeFailed', { msg: (e as Error).message }) });
        }
        return true;
      }

      if (p === '/api/shutdown' && req.method === 'POST') {
        sendJson(res, 200, { ok: true });
        setTimeout(() => process.exit(0), 200);
        return true;
      }

      if (p === '/api/env-check') {
        const check = async (cmd: string): Promise<{ installed: boolean; version: string }> => {
          try {
            // decode 'auto'：版本横幅是本地化消息——中文 Windows 下 svn 回来的是 GBK 字节
            // （"svn，版本 1.14.2-SlikSvn"），按 UTF-8 解就成 "svn���汾"。这里只显示不解析路径，
            // 走探测（UTF-8 → GB18030）安全
            const r = await run(cmd, ['--version'], { timeoutMs: 10_000, decode: 'auto' });
            return { installed: r.code === 0, version: r.stdout.split('\n')[0]?.trim() ?? '' };
          } catch {
            // 命令不存在(如未安装 svn)→ 视为未安装,而非接口 500
            return { installed: false, version: '' };
          }
        };
        // svn 走路径解析（resolveSvnBin）：PATH 没刷新时回退常见安装路径（见 vcs/svn.ts）
        const [svn, git] = await Promise.all([check(await resolveSvnBin()), check('git')]);
        sendJson(res, 200, { svn, git });
        return true;
      }

      if (p === '/api/apps-for') {
        // 系统可用打开方式（办公/图片/文本/压缩文档）：按 MimeType 匹配 .desktop 程序
        const ext = (url.searchParams.get('ext') ?? '').toLowerCase();
        const mime = EXT_MIME[ext];
        // 文本族父类回退：md/log/rst 等子类型（text/markdown 等）几乎无程序声明,
        // 回退用 text/plain 匹配——任意文本编辑器皆可打开
        const mimes = new Set<string>();
        if (mime) {
          mimes.add(mime);
          if (mime.startsWith('text/') && mime !== 'text/plain') mimes.add('text/plain');
        } else if (!BINARY_EXTS.has(ext)) {
          // 代码/配置等未映射扩展（json/sh/yaml/html…）:文本编辑器兜底
          mimes.add('text/plain');
        }
        // Linux 按 MimeType 匹配 .desktop 程序;Windows 无 .desktop 清单,按注册表枚举该扩展名已关联程序
        const apps = platform.listOpenWithApps(ext, mimes);
        sendJson(res, 200, {
          apps,
          // Windows 额外提供「选择其他应用…」：经 shell32,OpenAs_RunDLL 调系统「打开方式」选择器
          chooseOpen: platform.chooseOpenCmd,
        });
        return true;
      }

      if (p === '/api/icon') {
        // 图标：Windows = 从 .exe/.ico 提取嵌入图标；Linux = 按 .desktop Icon 名在系统图标目录找图片
        const key = (url.searchParams.get('k') ?? '').trim();
        if (!key) {
          res.writeHead(404);
          res.end();
          return true;
        }
        const icon = platform.resolveAppIcon(key);
        if (icon) {
          res.writeHead(200, { 'Content-Type': icon.contentType, 'Cache-Control': 'public, max-age=3600' });
          res.end(icon.data);
          return true;
        }
        res.writeHead(404);
        res.end();
        return true;
      }

      if (p === '/api/open-with' && req.method === 'POST') {
        // 用指定系统程序打开仓库内文件（win 注册表 / linux .desktop Exec 模板解析；平台逻辑下沉到 src/platform）
        const { repo } = vcsOf();
        const body = await readBody(req);
        const rel = String(body.path ?? '');
        const exec = String(body.exec ?? '');
        const abs = path.resolve(repo.root, rel);
        if (!inRepoRoot(repo.root, abs)) {
          sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
          return true;
        }
        if (!fs.existsSync(abs)) {
          // 文件不存在
          sendJson(res, 404, { error: t('srv.fileNotFound') });
          return true;
        }
        const r = await platform.openWithApp(abs, exec, rel);
        sendJson(res, r.ok ? 200 : 500, r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message });
        return true;
      }

      if (p === '/api/open-in-browser' && req.method === 'POST') {
        // 用系统默认浏览器打开仓库内文件（html/svg/txt 等；平台差异下沉到 src/platform）
        const { repo } = vcsOf();
        const body = await readBody(req);
        const rel = String(body.path ?? '');
        const abs = path.resolve(repo.root, rel);
        if (!inRepoRoot(repo.root, abs)) {
          sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
          return true;
        }
        if (!fs.existsSync(abs)) {
          // 文件不存在
          sendJson(res, 404, { error: t('srv.fileNotFound') });
          return true;
        }
        const r = await platform.openInBrowser(abs, rel);
        sendJson(res, r.ok ? 200 : 500, r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message });
        return true;
      }

      if (p === '/api/run-script' && req.method === 'POST') {
        // 在系统外部终端窗口里运行仓库内脚本（.bat/.cmd/.sh；平台差异下沉到 src/platform）
        const { repo } = vcsOf();
        const body = await readBody(req);
        const rel = String(body.path ?? '');
        const abs = path.resolve(repo.root, rel);
        if (!inRepoRoot(repo.root, abs)) {
          sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
          return true;
        }
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          // 文件不存在
          sendJson(res, 404, { error: t('srv.fileNotFound') });
          return true;
        }
        const r = await platform.runScript(abs, rel);
        sendJson(res, r.ok ? 200 : 500, r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message });
        return true;
      }

      if (p === '/api/run-executable' && req.method === 'POST') {
        // 直接运行仓库内可执行文件（Linux：.AppImage，双击/右键「运行」；平台差异下沉到 src/platform）
        const { repo } = vcsOf();
        const body = await readBody(req);
        const rel = String(body.path ?? '');
        const abs = path.resolve(repo.root, rel);
        if (!inRepoRoot(repo.root, abs)) {
          sendJson(res, 400, { error: MSG_PATH_OUT_OF_BOUNDS() });
          return true;
        }
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          // 文件不存在
          sendJson(res, 404, { error: t('srv.fileNotFound') });
          return true;
        }
        const r = await platform.runExecutable(abs, rel);
        sendJson(res, r.ok ? 200 : 500, r.ok ? { ok: true, message: r.message } : { ok: false, error: r.message });
        return true;
      }

      if (p === '/api/app-menu') {
        // 系统应用菜单集成（AppImage 运行方式）：GET 查状态；POST 安装；DELETE 卸载
        if (req.method === 'GET') {
          const desktopPath = path.join(os.homedir(), '.local', 'share', 'applications', 'svngit.desktop');
          sendJson(res, 200, {
            appImage: Boolean(process.env.APPIMAGE),
            installed: process.platform === 'linux' && fs.existsSync(desktopPath),
          });
          return true;
        }
        if (req.method === 'POST') {
          const appImagePath = process.env.APPIMAGE;
          if (!appImagePath) {
            // 仅 AppImage 运行方式支持；源码运行请用 scripts/install-appimage.sh
            sendJson(res, 400, { error: t('srv.appImageOnly') });
            return true;
          }
          sendJson(res, 200, platform.installAppMenu(appImagePath));
          return true;
        }
        if (req.method === 'DELETE') {
          sendJson(res, 200, platform.uninstallAppMenu());
          return true;
        }
      }

      if (p === '/api/net-check') {
        // 远程连通性检测（网络灯）：只握手不取数据(git ls-remote / svn ls),8s 超时。
        // 区分"网络断"与"认证失败"：认证失败=网络通的（前端显示绿,tooltip 说明认证问题）
        const { repo, vcs } = vcsOf();
        let ok = false;
        // 未知错误
        let reason = t('srv.unknownError');
        try {
          if (repo.type === 'git') {
            const u = await run('git', ['remote', 'get-url', 'origin'], { cwd: repo.root, timeoutMs: 8_000 });
            if (u.code !== 0 || !u.stdout.trim()) {
              ok = true; // 未配置远程：无远程可检,不视为离线
              // 未配置远程
              reason = t('srv.noRemote');
            } else {
              // 与 GitVcs.exec 走同一套私钥解析（git-ssh.ts）：裸跑 ls-remote 不带 -i，
              // 配了项目私钥的用户会把"认证失败"误显示成红灯「连不上」
              const keyArg = githubSshKeyArgument(repo.root, u.stdout.trim());
              // 项目专用凭据：远程检查也按项目取，否则专用账号的私有库会被误判成"认证失败"
              const auth = gitAuthFor(repo.root);
              const ask = auth ? createAskPass(auth) : null;
              const r = await run('git', ['ls-remote', 'origin'], {
                cwd: repo.root,
                timeoutMs: 8_000,
                env: { ...buildGitSshEnvironment(keyArg), ...(ask ? { GIT_ASKPASS: ask.path } : {}) },
              });
              ask?.cleanup();
              const errText = (r.stderr + '\n' + r.stdout).trim();
              if (r.code === 0) {
                ok = true; reason = ''; // 一切正常：不返回文本（前端按空串判断"无可说"；返回固定文案会因语言切换导致比较失效）
              } else if (isGitAuthenticationError(errText)) {
                // 已连通（认证失败，需检查令牌）
                ok = true; reason = t('srv.netAuthFailToken');
              } else {
                // 连接失败
                ok = false; reason = errText.split('\n')[0] || t('srv.connectFailed');
              }
            }
          } else {
            // svn: 访问仓库 URL（工作副本 svn info 无网络请求,必须直接打 URL）。
            // repo.url 恒空（detectRepo 不含 url），改用 vcs.info() 与 /api/info 同源获取
            const info = await vcs.info?.();
            const url = info?.url ?? repo.url;
            if (!url) {
              // 未配置仓库 URL
              ok = true; reason = t('srv.noRepoUrl');
            } else {
              const r = await run('svn', ['ls', url], { timeoutMs: 8_000 });
              const errText = r.stderr.trim();
              if (r.code === 0) {
                ok = true; reason = ''; // 一切正常：不返回文本（前端按空串判断"无可说"；返回固定文案会因语言切换导致比较失效）
              } else if (isAuthLike(errText)) {
                // 已连通（认证失败，请检查账号）
                ok = true; reason = t('srv.netAuthFailAccount');
              } else {
                // 连接失败
                ok = false; reason = errText.split('\n')[0] || t('srv.connectFailed');
              }
            }
          }
        } catch (e) {
          ok = false;
          reason = (e as Error).message;
        }
        sendJson(res, 200, { ok, reason });
        return true;
      }

      if (p === '/api/env-install/stream') {
        // SSE：流式执行系统安装，前端显示实时日志/进度（平台差异下沉到 src/platform：win=winget 引导，linux=免密 sudo 自动装）
        const tool = (url.searchParams.get('tool') ?? 'both') as 'svn' | 'git' | 'both';
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        });
        const send = (data: Record<string, unknown>) => res.write(`data: ${JSON.stringify(data)}\n\n`);
        // 用户点「取消安装」/ 关弹窗会关闭 SSE：中断下载与安装子进程，别在后台继续跑
        const ac = new AbortController();
        res.on('close', () => ac.abort());
        await platform.envInstall(tool, send, () => res.end(), ac.signal);
        return true;
      }

  return false;
}
