#!/usr/bin/env node
/** WSL 部署包预配置工具（无界面服务器部署用）：CLI + 可选本地网页表单（--ui）。
 *
 *  做什么：
 *   1. 选择一个 svn-git-<版本>-wsl(-node)?.tar.gz 部署包；
 *   2. 设置共享访问模式（局域网 / 自定义 IP / 密码访问）、访问密码、只读/可写、人数上限等；
 *   3. 输出两种产物（可只选其一）：
 *      - 预配置包：`<原名>-preconfig.tar.gz`，包根多一个 preconfig.json（只含 share 配置，
 *        密码只存 scrypt 哈希，不含明文）；目标机首次启动（~/.config/svngit/config.json 不存在）
 *        会自动写入该配置并生效（监听 0.0.0.0），解压后直接 ./run-wsl.sh 即可；
 *      - apply 脚本：`apply-share-config.sh`，用于已在运行的服务器：写入 config.json 的 share 段
 *        （保留其它字段），带 `--restart` 时还会关闭旧服务并重新 ./run-wsl.sh。
 *
 *  用法：
 *    node deploy/wsl-preconfig.mjs --ui
 *    node deploy/wsl-preconfig.mjs --pkg deploy/release/svn-git-3.4.0-wsl.tar.gz \
 *         --mode password --password-stdin --max 2 --read-only < 密码文件
 *    （无参数且连着终端运行会交互提问；密码输入不回显）
 *
 *  密码哈希算法与服务端 src/server/share/password.ts 保持一致（scrypt$salt$hash）。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import readline from 'node:readline';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const RELEASE_DIR = path.join(ROOT, 'deploy', 'release');
const MODES = ['lan', 'custom', 'password'];

function fail(msg) {
  throw new Error(msg);
}

/** 与服务端 isValidIpRule 相同：IPv4 或 IPv4 CIDR */
function isIpv4(v) {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(v) && v.split('.').every((n) => Number(n) <= 255);
}
function isValidIpRule(rule) {
  const r = rule.trim();
  if (!r) return false;
  if (!r.includes('/')) return isIpv4(r);
  const [base = '', bitsRaw = ''] = r.split('/');
  const bits = Number(bitsRaw);
  return Boolean(base && isIpv4(base) && /^\d+$/.test(bitsRaw) && Number.isInteger(bits) && bits >= 0 && bits <= 32);
}

/** 生成访问密码哈希（与服务端 password.ts 同算法：scrypt N=16384 r=8 p=1，16B 盐 / 32B 派生） */
function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function listPackages() {
  try {
    return fs
      .readdirSync(RELEASE_DIR)
      .filter((n) => /\.tar\.gz$/i.test(n) && !/-preconfig\.tar\.gz$/i.test(n))
      .map((n) => path.join(RELEASE_DIR, n))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  } catch {
    return [];
  }
}

/** 校验并整理输入（CLI / UI 共用）。opts.pkgOnly=true 时只校验部署包（upgrade 模式不改共享配置） */
function validate(input, opts = {}) {
  const pkgInput = String(input.pkg ?? '').trim();
  if (!pkgInput) fail('缺少部署包路径');
  const pkgAbs = path.resolve(pkgInput);
  if (!fs.existsSync(pkgAbs) || !fs.statSync(pkgAbs).isFile()) fail(`找不到部署包：${pkgAbs}`);
  if (!/\.tar\.gz$/i.test(pkgAbs)) fail('部署包需要是 .tar.gz');
  if (opts.pkgOnly) return { pkgAbs, share: null, outDir: path.dirname(pkgAbs), makePackage: false, makeScript: false };

  const mode = String(input.mode ?? '').trim();
  if (!MODES.includes(mode)) fail('访问模式必须是 lan / custom / password');

  const password = typeof input.password === 'string' ? input.password : '';
  if (mode === 'password' && !password) fail('「密码访问」模式必须设置访问密码');

  const readOnly = input.readOnly !== false;
  const maxRaw = Number(input.maxViewers ?? 2);
  const maxViewers = Number.isFinite(maxRaw) ? Math.max(0, Math.min(100, Math.floor(maxRaw))) : 2;

  const allowRaw = Array.isArray(input.allow)
    ? input.allow
    : String(input.allowText ?? input.allow ?? '').split(/[\n,，;；\s]+/);
  const allow = [...new Set(allowRaw.map((s) => String(s).trim()).filter(Boolean))];
  const bad = allow.find((r) => !isValidIpRule(r));
  if (bad) fail(`无效的 IP / 网段：${bad}`);
  if (mode === 'custom' && allow.length === 0) fail('「自定义 IP」模式至少填写一个允许的 IP / 网段');

  const allowRemoteTerminal = !readOnly && input.allowRemoteTerminal === true;
  const share = {
    mode,
    allow: mode === 'custom' ? allow : [],
    blocked: [],
    ...(password ? { passwordHash: hashPassword(password) } : {}),
    maxViewers,
    readOnly,
    allowRemoteTerminal,
  };

  const outDirRaw = String(input.outDir ?? '').trim();
  const outDir = outDirRaw ? path.resolve(outDirRaw) : path.dirname(pkgAbs);
  const makePackage = input.noPackage !== true && input.makePackage !== false;
  const makeScript = input.noScript !== true && input.makeScript !== false;
  if (!makePackage && !makeScript) fail('至少选择一种输出：预配置包或 apply 脚本');
  return { pkgAbs, share, outDir, makePackage, makeScript };
}

function findPackageRoot(tmp) {
  const entries = fs.readdirSync(tmp, { withFileTypes: true }).filter((e) => e.isDirectory());
  for (const e of entries) {
    const dir = path.join(tmp, e.name);
    if (fs.existsSync(path.join(dir, 'dist', 'main', 'index.js'))) return { name: e.name, dir };
  }
  fail('包结构异常：找不到 dist/main/index.js');
}

/** apply-share-config.sh 内容：写入 ~/.config/svngit/config.json 的 share 段（保留其它字段、0600） */
function buildApplyScript(share) {
  const b64 = Buffer.from(JSON.stringify(share), 'utf8').toString('base64');
  return `#!/usr/bin/env bash
# svn-git 共享配置注入脚本（由 deploy/wsl-preconfig.mjs 生成；含密码哈希，不含明文）
# 用法：在目标机执行 bash apply-share-config.sh [--restart]
#   - 写入 ~/.config/svngit/config.json 的 share 段（保留其它字段；权限 0600）
#   - --restart：关闭旧服务并通过同目录 run-wsl.sh 后台重启
set -euo pipefail
SHARE_B64='${b64}'
SELF_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
NODE_BIN=""
for cand in "$PWD/node/bin/node" "$SELF_DIR/node/bin/node" "$(command -v node 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then NODE_BIN="$cand"; break; fi
done
if [ -z "$NODE_BIN" ]; then
  echo "找不到 node：请在部署包目录执行（内置 Node 包）或安装 Node 20.11+" >&2
  exit 1
fi
"$NODE_BIN" - "$SHARE_B64" <<'SVNGIT_APPLY_SHARE'
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const share = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
const dir = path.join(os.homedir(), '.config', 'svngit');
const file = path.join(dir, 'config.json');
let cfg = {};
try {
  if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
} catch {}
cfg.share = share;
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
fs.chmodSync(file, 0o600);
console.log('已写入共享配置: ' + file + ' (mode=' + share.mode + ')');
SVNGIT_APPLY_SHARE
if [ "\${1:-}" = "--restart" ]; then
  PKG_DIR=""
  for d in "$SELF_DIR" "$PWD"; do
    if [ -f "$d/run-wsl.sh" ]; then PKG_DIR="$d"; break; fi
  done
  if [ -z "$PKG_DIR" ]; then
    echo "未找到 run-wsl.sh：请手动重启 svn-git 服务" >&2
    exit 0
  fi
  curl -s -X POST http://127.0.0.1:23456/api/shutdown >/dev/null 2>&1 || true
  sleep 1
  cd "$PKG_DIR"
  unset WSL_DISTRO_NAME
  SVNGIT_NO_BROWSER=1 ./run-wsl.sh --no-browser
  echo "已通过 $PKG_DIR/run-wsl.sh 重启服务"
else
  echo "配置已写入；如服务正在运行，请重启生效（或执行 bash apply-share-config.sh --restart）"
fi
`;
}

/** 生成预配置包 / apply 脚本（CLI 与网页表单共用；返回 { outputs, share }） */
function generate(input) {
  const opts = validate(input);
  fs.mkdirSync(opts.outDir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'svngit-preconfig-'));
  const outputs = [];
  try {
    execFileSync('tar', ['-xzf', opts.pkgAbs, '-C', tmp], { stdio: 'pipe' });
    const root = findPackageRoot(tmp);
    fs.writeFileSync(path.join(root.dir, 'preconfig.json'), JSON.stringify({ share: opts.share }, null, 2) + '\n');
    const base = path
      .basename(opts.pkgAbs)
      .replace(/\.tar\.gz$/i, '')
      .replace(/-preconfig$/i, '');
    if (opts.makePackage) {
      const outPath = path.join(opts.outDir, `${base}-preconfig.tar.gz`);
      execFileSync('tar', ['-czf', outPath, '-C', tmp, root.name], { stdio: 'pipe' });
      outputs.push({ type: 'package', path: outPath });
    }
    if (opts.makeScript) {
      const outPath = path.join(opts.outDir, 'apply-share-config.sh');
      fs.writeFileSync(outPath, buildApplyScript(opts.share), { mode: 0o755 });
      fs.chmodSync(outPath, 0o755);
      outputs.push({ type: 'script', path: outPath });
    }
    return { outputs, share: opts.share };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------- SSH 直接部署 ----------------
/** shell 单引号转义 */
function shq(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** 通用子进程执行（收集 stdout/stderr，超时杀掉） */
function runProc(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    const finish = (code, signal) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ code: code ?? -1, signal, stdout, stderr });
    };
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      finish(-1, 'timeout');
    }, opts.timeoutMs ?? 120000);
    child.stdout.on('data', (d) => {
      stdout += d.toString();
    });
    child.stderr.on('data', (d) => {
      stderr += d.toString();
    });
    child.on('error', (e) => {
      stderr += String(e.message || e);
      finish(-1, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/** 内部：真正构造 ssh/scp 执行器 */
function buildConnector(o, cleanup) {
  const env = o.env;
  const baseOpts = [
    '-o', 'ConnectTimeout=15',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=15',
    '-o', 'NumberOfPasswordPrompts=1',
  ];
  const authArgs =
    o.auth === 'password'
      ? ['-o', 'PubkeyAuthentication=no', '-o', 'PreferredAuthentications=password,keyboard-interactive']
      : ['-i', o.keyPath, '-o', 'IdentitiesOnly=yes', '-o', 'PreferredAuthentications=publickey'];
  const target = `${o.user}@${o.host}`;
  const joinErr = (r) =>
    String(r.stderr || r.stdout || '')
      .trim()
      .split('\n')
      .filter(Boolean)
      .slice(-2)
      .join(' | ') || `exit ${r.code}`;
  const runSsh = (cmd, timeoutMs = 120000) =>
    runProc('ssh', [...baseOpts, ...authArgs, '-p', String(o.port), target, cmd], { env, timeoutMs });
  const upload = (local, remotePath, timeoutMs = 300000) =>
    runProc('scp', [...baseOpts, ...authArgs, '-P', String(o.port), local, `${target}:${remotePath}`], {
      env,
      timeoutMs,
    });
  const test = async () => {
    const r = await runSsh('printf %s "$HOME"', 30000);
    if (r.code !== 0) fail(`SSH 连接失败：${joinErr(r)}`);
    const home = r.stdout.trim();
    if (!home.startsWith('/')) fail(`SSH 连接异常：远程 HOME 无效（${home || '空'}）`);
    return home;
  };
  return { runSsh, upload, test, target, host: o.host, port: o.port, user: o.user, joinErr };
}

/** SSH 连接测试（返回远程 HOME） */
async function sshTest(sshInput) {
  const cleanup = [];
  try {
    const askpass = prepareAuth(sshInput, cleanup);
    const conn = buildConnector({ ...askpass.cfg, env: askpass.env, cleanup }, cleanup);
    const home = await conn.test();
    return { host: conn.host, port: conn.port, user: conn.user, target: conn.target, home, keyPath: askpass.cfg.keyPath || '' };
  } finally {
    runCleanup(cleanup);
  }
}

function runCleanup(cleanup) {
  for (const fn of cleanup) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

/** 确认本机有 ssh / scp（Windows 10+ 自带 OpenSSH 客户端；Linux/macOS/WSL 一般自带） */
function ensureSshTools() {
  for (const bin of ['ssh', 'scp']) {
    const r = spawnSync(bin, ['-V'], { encoding: 'utf8' });
    if (r.error && r.error.code === 'ENOENT') {
      fail(`本机找不到 ${bin} 命令（Windows 可在「设置 → 应用 → 可选功能」安装 OpenSSH 客户端）`);
    }
  }
}

/** 探测本机默认 SSH 私钥：先按 ssh 实际配置（ssh -G，含 ~/.ssh/config）的 IdentityFile 顺序，再回退 ~/.ssh 默认文件名 */
function defaultIdentityFile(host, port, user) {
  const expand = (p) => String(p).replace(/^~(?=$|[/\\])/, os.homedir());
  const isFile = (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  };
  const candidates = [];
  if (host) {
    try {
      const args = ['-G'];
      if (port) args.push('-p', String(port));
      if (user) args.push('-l', user);
      args.push('--', host);
      const r = spawnSync('ssh', args, { encoding: 'utf8' });
      if (r.status === 0) {
        for (const line of String(r.stdout || '').split('\n')) {
          const m = /^identityfile\s+(.+)$/i.exec(line.trim());
          if (m) candidates.push(expand(m[1].trim().replace(/^"(.*)"$/, '$1')));
        }
      }
    } catch {
      /* 忽略，回退默认候选 */
    }
  }
  const sshDir = path.join(os.homedir(), '.ssh');
  for (const n of ['id_ed25519', 'id_ecdsa', 'id_rsa', 'id_dsa']) candidates.push(path.join(sshDir, n));
  for (const p of candidates) {
    if (isFile(p)) return p;
  }
  return '';
}

/** 把 ssh 输入校验并准备认证（askpass 临时文件放入 cleanup） */
function prepareAuth(sshInput, cleanup) {
  ensureSshTools();
  const host = String(sshInput.host ?? '').trim();
  const user = String(sshInput.user ?? '').trim();
  const port = Number(sshInput.port) > 0 ? Math.floor(Number(sshInput.port)) : 22;
  if (!host) fail('缺少 SSH 主机地址');
  if (!user) fail('缺少 SSH 用户名');
  const auth = sshInput.auth === 'password' ? 'password' : 'key';
  const secret = auth === 'password' ? String(sshInput.password ?? '') : String(sshInput.keyPassphrase ?? '');
  if (auth === 'password' && !secret) fail('请输入 SSH 密码');
  let keyPath = '';
  if (auth === 'key') {
    const raw = String(sshInput.keyPath ?? '').trim();
    if (raw) {
      keyPath = path.resolve(raw.replace(/^~(?=$|[/\\])/, os.homedir()));
      if (!fs.existsSync(keyPath)) fail(`找不到 SSH 私钥：${keyPath}`);
    } else {
      keyPath = defaultIdentityFile(host, port, user);
      if (!keyPath) fail('缺少 SSH 私钥路径，且本机未找到默认私钥（~/.ssh/id_ed25519、id_rsa 等）；请填写私钥路径');
    }
  }
  const env = { ...process.env };
  if (secret) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svngit-askpass-'));
    const file = path.join(dir, 'ap.sh');
    fs.writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' ${shq(secret)}\n`, { mode: 0o700 });
    fs.chmodSync(file, 0o700);
    cleanup.push(() => fs.rmSync(dir, { recursive: true, force: true }));
    env.SSH_ASKPASS = file;
    env.SSH_ASKPASS_REQUIRE = 'force';
    env.DISPLAY = env.DISPLAY || ':0';
  }
  return { cfg: { host, user, port, auth, keyPath, secret }, env };
}

function resolveRemoteDir(dir, home) {
  let d = String(dir ?? '').trim() || '~/svn-git-wsl';
  if (d === '~') d = home;
  else if (d.startsWith('~/')) d = path.posix.join(home, d.slice(2));
  else if (!d.startsWith('/')) d = path.posix.join(home, d);
  d = path.posix.normalize(d).replace(/\/+$/, '');
  return d || '/';
}

function between(s, a, b) {
  const i = s.indexOf(a);
  if (i < 0) return '';
  const j = s.indexOf(b, i + a.length);
  return s.slice(i + a.length, j < 0 ? undefined : j);
}

function tailLines(s, n = 12) {
  return String(s || '')
    .split('\n')
    .map((x) => x.trimEnd())
    .filter(Boolean)
    .slice(-n);
}

/** 远程 Node 版本是否满足要求（>= 20.11：代码用了 import.meta.dirname） */
function nodeVersionOk(v) {
  const m = /^v?(\d+)\.(\d+)/.exec(String(v ?? '').trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  return major > 20 || (major === 20 && minor >= 11);
}

/** 规范化部署方式：package=上传预配置包并启动；upgrade=仅更新包并重启（保留现有配置）；apply=仅写入共享配置并重启 */
function resolveDeployMode(v) {
  if (v === 'apply') return 'apply';
  if (v === 'upgrade') return 'upgrade';
  return 'package';
}

/** SSH 部署（package = 上传预配置包并启动；upgrade = 仅更新包并重启；apply = 已有部署注入共享配置） */
async function sshDeploy(input, logs) {
  const deployMode = resolveDeployMode(input.deployMode);
  validate({ ...input }, { pkgOnly: deployMode === 'upgrade' }); // 先校验本地配置（部署包/模式/密码等），避免连上后才发现参数错误
  const ssh = input.ssh ?? {};
  const cleanup = [];
  try {
    const { cfg, env } = prepareAuth(ssh, cleanup);
    const conn = buildConnector({ ...cfg, env }, cleanup);
    const rSsh = (cmd, ms) => conn.runSsh(cmd, ms);
    const rScp = (local, remotePath, ms) => conn.upload(local, remotePath, ms);
    const errText = (r) => conn.joinErr(r);

    logs.push(`连接 ${conn.target}:${conn.port} …`);
    const homeR = await rSsh('printf %s "$HOME"', 30000);
    if (homeR.code !== 0) fail(`SSH 连接失败：${errText(homeR)}`);
    const home = homeR.stdout.trim();
    if (!home.startsWith('/')) fail(`SSH 连接异常：远程 HOME 无效（${home || '空'}）`);
    logs.push(`✓ SSH 连接成功（远程用户：${cfg.user}，HOME：${home}）`);

    const remoteDir = resolveRemoteDir(input.remoteDir, home);
    logs.push(`远程目录：${remoteDir}`);
    const mk = await rSsh(`mkdir -p ${shq(remoteDir)}/packages ${shq(remoteDir)}/backups && echo ok`, 30000);
    if (mk.code !== 0) fail(`创建远程目录失败：${errText(mk)}`);

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'svngit-deploy-'));
    cleanup.push(() => fs.rmSync(tmpOut, { recursive: true, force: true }));
    const genInput = { ...input, outDir: tmpOut };

    if (deployMode === 'package' || deployMode === 'upgrade') {
      let artifactPath;
      if (deployMode === 'package') {
        const gen = generate({ ...genInput, makePackage: true, makeScript: false });
        const artifact = gen.outputs.find((o) => o.type === 'package');
        if (!artifact) fail('生成预配置包失败');
        artifactPath = artifact.path;
      } else {
        const opts = validate({ ...input }, { pkgOnly: true });
        artifactPath = opts.pkgAbs;
        logs.push('部署方式：仅更新包并重启（保留服务器现有配置，不改写 config.json；不注入 preconfig.json）');
      }
      const pkgName = path.basename(artifactPath);
      const remotePkg = `${remoteDir}/packages/${pkgName}.new`;
      const sizeMb = (fs.statSync(artifactPath).size / 1024 / 1024).toFixed(1);
      logs.push(`上传部署包 ${pkgName}（${sizeMb} MB）…`);
      const up = await rScp(artifactPath, remotePkg, 600000);
      if (up.code !== 0) fail(`上传失败：${errText(up)}`);
      logs.push('上传完成，远程解压并启动…');
      const cmd = `set -e
RD=${shq(remoteDir)}
PKG=${shq(remotePkg)}
ROOT_NAME=$(tar -tzf "$PKG" | head -1 | cut -d/ -f1)
[ -n "$ROOT_NAME" ] || { echo "包结构异常"; exit 1; }
DEST="$RD/$ROOT_NAME"
OLD=""
if [ -d "$DEST" ]; then
  mkdir -p "$RD/backups"
  OLD="$RD/backups/$ROOT_NAME.bak-$(date +%Y%m%d-%H%M%S)"
  mv "$DEST" "$OLD"
fi
tar -xzf "$PKG" -C "$RD"
rm -f "$PKG"
# 新包不带内置 Node 时复用旧目录/历史备份里的 node/（与旧 deploy.sh 一致，目标机可无系统 Node）
if [ ! -x "$DEST/node/bin/node" ]; then
  for cand in "$OLD/node" "$RD"/*/node "$RD"/backups/*/node; do
    if [ -x "$cand/bin/node" ]; then
      cp -a "$cand" "$DEST/node"
      echo "已复用 node：$cand"
      break
    fi
  done
fi
curl -s -X POST http://127.0.0.1:23456/api/shutdown >/dev/null 2>&1 || true
sleep 1
cd "$DEST"
chmod +x ./run-wsl.sh 2>/dev/null || true
unset WSL_DISTRO_NAME
SVNGIT_NO_BROWSER=1 ./run-wsl.sh --no-browser
`;
      const run = await rSsh(cmd, 240000);
      logs.push(...tailLines(run.stdout, 8));
      if (run.code !== 0) fail(`远程部署失败：${errText(run)}`);
    } else {
      const check = await rSsh(`[ -f ${shq(remoteDir)}/run-wsl.sh ] && echo ok`, 30000);
      if (check.code !== 0) {
        fail(`远程目录 ${remoteDir} 下没有 run-wsl.sh（apply 模式请在已部署的包目录执行，或改用「上传预配置包并启动」）`);
      }
      const gen = generate({ ...genInput, makePackage: false, makeScript: true });
      const artifact = gen.outputs.find((o) => o.type === 'script');
      if (!artifact) fail('生成 apply 脚本失败');
      const remoteScript = `${remoteDir}/apply-share-config.sh`;
      logs.push('上传 apply-share-config.sh …');
      const up = await rScp(artifact.path, remoteScript, 120000);
      if (up.code !== 0) fail(`上传失败：${errText(up)}`);
      logs.push('远程写入共享配置并重启…');
      const run = await rSsh(`cd ${shq(remoteDir)} && bash ./apply-share-config.sh --restart`, 240000);
      logs.push(...tailLines(run.stdout, 8));
      if (run.code !== 0) fail(`远程应用配置失败：${errText(run)}`);
    }

    logs.push('等待服务就绪并验证（http://127.0.0.1:23456）…');
    const verifyCmd = `for i in $(seq 1 30); do curl -sf http://127.0.0.1:23456/api/info >/dev/null 2>&1 && break; sleep 0.5; done
echo __INFO__
curl -s http://127.0.0.1:23456/api/info
echo
echo __SHARE__
curl -s http://127.0.0.1:23456/api/share
echo
echo __END__`;
    const ver = await rSsh(verifyCmd, 60000);
    const raw = ver.stdout || '';
    let info = null;
    let share = null;
    try {
      info = JSON.parse(between(raw, '__INFO__', '__SHARE__').trim());
    } catch {
      /* 解析失败 */
    }
    try {
      share = JSON.parse(between(raw, '__SHARE__', '__END__').trim());
    } catch {
      /* 解析失败 */
    }
    if (!info || info.error) {
      logs.push('⚠ 未能通过 http://127.0.0.1:23456 验证服务（可能端口被其它程序占用而换了随机端口，或启动失败）。');
      logs.push('请到服务器查看启动输出/日志。');
      return { ok: true, logs, summary: null, warning: 'verifyFailed' };
    }
    logs.push(`✓ 验证成功：svn-git ${info.version}（commit ${info.commit}${info.dirty ? '*' : ''}），项目根 ${info.root}`);
    if (share) {
      const ro = share.remoteReadOnly ?? share.config?.readOnly ?? share.readOnly;
      logs.push(
        `✓ 共享状态：模式=${share.mode}，远程权限=${ro ? '只读' : '可读写'}，已设访问密码：${share.hasPassword ? '是' : '否'}`,
      );
    }
    return { ok: true, logs, summary: { info, share } };
  } finally {
    runCleanup(cleanup);
  }
}

/** 远程目录浏览：返回当前目录、上级路径、子目录列表、是否含 run-wsl.sh */
async function sshBrowse(sshInput, dirInput) {
  const cleanup = [];
  try {
    const { cfg, env } = prepareAuth(sshInput, cleanup);
    const conn = buildConnector({ ...cfg, env }, cleanup);
    const home = await conn.test();
    const target = String(dirInput ?? '').trim() ? resolveRemoteDir(dirInput, home) : home;
    const cmd = `D=${shq(target)}
if [ ! -d "$D" ]; then echo '__ERR__=notfound'; exit 1; fi
cd "$D" || exit 1
echo "__PWD__=$PWD"
if [ -f ./run-wsl.sh ]; then echo "__RUN__=1"; else echo "__RUN__=0"; fi
for d in ./*/; do
  if [ -d "$d" ]; then basename "$d"; fi
done | head -200`;
    const r = await conn.runSsh(cmd, 30000);
    if (r.code !== 0) fail(`无法进入远程目录 ${target}（可能不存在或无权限）`);
    let pwd = target;
    let hasRunWsl = false;
    const dirs = [];
    for (const line of String(r.stdout || '').split('\n')) {
      if (line.startsWith('__PWD__=')) pwd = line.slice(8);
      else if (line.startsWith('__RUN__=')) hasRunWsl = line.endsWith('=1');
      else if (line && !line.startsWith('__')) dirs.push(line.trim());
    }
    dirs.sort((a, b) => a.localeCompare(b));
    return { path: pwd, parent: pwd === '/' ? null : path.posix.dirname(pwd), home, hasRunWsl, dirs };
  } finally {
    runCleanup(cleanup);
  }
}

/** 部署预览（只读探测，不改远程）：路径/现有版本/运行中服务/将执行步骤/访问设置/警告 */
async function sshPreview(input) {
  const deployMode = resolveDeployMode(input.deployMode);
  const opts = validate({ ...input }, { pkgOnly: deployMode === 'upgrade' });
  const ssh = input.ssh ?? {};
  const cleanup = [];
  try {
    const { cfg, env } = prepareAuth(ssh, cleanup);
    const conn = buildConnector({ ...cfg, env }, cleanup);
    const home = await conn.test();
    const remoteDir = resolveRemoteDir(input.remoteDir, home);
    // 本地部署包根目录名（tar 第一层目录），用于预览解压目标 / 是否需备份；顺带检测包内是否内置 Node
    let packageRoot = '';
    let packageHasNode = false;
    try {
      const list = execFileSync('tar', ['-tzf', opts.pkgAbs], { encoding: 'utf8' }).split('\n').filter(Boolean);
      packageRoot = list.length ? list[0].split('/')[0] : '';
      packageHasNode = list.some((l) => /\/node\/bin\/node$/.test(l.trim()));
    } catch {
      /* 忽略：后续部署会报错 */
    }
    const targetDir = packageRoot ? `${remoteDir}/${packageRoot}` : '';
    const cmd = `RD=${shq(remoteDir)}
if [ -d "$RD" ]; then echo "__EXISTS__=1"; else echo "__EXISTS__=0"; fi
if [ -f "$RD/run-wsl.sh" ]; then echo "__RUN__=1"; else echo "__RUN__=0"; fi
echo "__NODESYS__"
node -v 2>/dev/null || true
echo "__REUSENODE__"
for cand in "$RD"/*/node/bin/node "$RD"/backups/*/node/bin/node; do [ -x "$cand" ] && echo "$cand" || true; done
echo "__DIRS__"
if [ -d "$RD" ]; then for d in "$RD"/svn-git-*; do [ -d "$d" ] && basename "$d"; done; fi
echo "__INFO__"
curl -s --max-time 2 http://127.0.0.1:23456/api/info || true
echo
echo "__END__"`;
    const r = await conn.runSsh(cmd, 30000);
    if (r.code !== 0) fail(`获取部署预览失败：${conn.joinErr(r)}`);
    const out = r.stdout || '';
    const dirs = between(out, '__DIRS__', '__INFO__')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)
      .sort();
    let runningService = null;
    try {
      const info = JSON.parse(between(out, '__INFO__', '__END__').trim());
      if (info && typeof info.version === 'string') {
        runningService = {
          version: info.version,
          commit: info.commit || '',
          dirty: Boolean(info.dirty),
          root: info.root || '',
        };
      }
    } catch {
      /* 没有在跑的服务 / 端口不是 svn-git */
    }
    const remoteDirExists = /__EXISTS__=1/.test(out);
    const hasRunWsl = /__RUN__=1/.test(out);
    const nodeSysRaw = between(out, '__NODESYS__', '__REUSENODE__').trim();
    const nodeSysVer = nodeVersionOk(nodeSysRaw) ? nodeSysRaw.split(/\s+/)[0] || '' : '';
    const reuseNode = between(out, '__REUSENODE__', '__DIRS__')
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean)[0] ?? '';
    const warnings = [];
    if (!remoteDirExists) warnings.push(`远程目录 ${remoteDir} 不存在，部署时会自动创建`);
    if (deployMode === 'apply' && !hasRunWsl) {
      warnings.push(`apply 模式需要 ${remoteDir}/run-wsl.sh（当前目录不是部署包根）；请改用「上传预配置包并启动」或「仅更新包并重启」，或把路径选到具体版本目录`);
    }
    if (deployMode !== 'apply' && packageRoot && dirs.includes(packageRoot)) {
      warnings.push(`目标目录 ${targetDir} 已存在，部署时会先备份到 backups/`);
    }
    if (deployMode !== 'apply' && hasRunWsl) {
      warnings.push(
        `当前目录 ${remoteDir} 本身是部署包根（含 run-wsl.sh）：上传部署包会解压到其下的 ${packageRoot || '子目录'}/（嵌套）；建议把远程部署目录选到上一级部署根（如 ~/svn-git-wsl）`,
      );
    }
    if (deployMode !== 'apply' && !packageHasNode && !nodeSysVer && !reuseNode) {
      const verMatch = /^svn-git-(.+?)-wsl(?:-node)?\.tar\.gz$/i.exec(path.basename(opts.pkgAbs));
      const nodePkg = `svn-git-${verMatch ? verMatch[1] : '<版本>'}-wsl-node.tar.gz`;
      warnings.push(
        `目标机缺少可用的 Node 20.11+（部署包未内置 Node、服务器系统未安装 Node、也没有可复用的旧 node/）。可先二选一：① 在服务器执行 curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs；② 改用内置 Node 的包 ${nodePkg}（本地执行 bash deploy/build-wsl-node.sh 生成）后再部署`,
      );
    }
    if (runningService) {
      warnings.push(
        `远程当前有 svn-git 服务在运行（v${runningService.version}${runningService.dirty ? '*' : ''}，根目录 ${runningService.root}），部署会重启服务，在线访问者将断开`,
      );
    } else {
      warnings.push('未检测到 23456 端口上的 svn-git 服务（若该端口被其它程序占用，新服务可能改用随机端口）');
    }
    const s = opts.share;
    return {
      target: conn.target,
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      home,
      remoteDir,
      remoteDirExists,
      hasRunWsl,
      existingDirs: dirs,
      deployMode,
      packageName: path.basename(opts.pkgAbs),
      packageRoot,
      targetDir,
      targetExists: Boolean(packageRoot && dirs.includes(packageRoot)),
      runningService,
      nodeInfo: { system: nodeSysVer, packageBuiltin: packageHasNode, reusable: reuseNode },
      access: s
        ? {
            mode: s.mode,
            readOnly: s.readOnly,
            maxViewers: s.maxViewers,
            allow: s.allow,
            allowRemoteTerminal: s.allowRemoteTerminal,
            passwordSet: Boolean(s.passwordHash),
          }
        : null,
      warnings,
    };
  } finally {
    runCleanup(cleanup);
  }
}

// ---------------- CLI 辅助 ----------------
function parseArgs(argv) {
  const args = { ui: false, open: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) fail(`缺少参数值：${a}`);
      return argv[++i];
    };
    if (a === '--ui') args.ui = true;
    else if (a === '--no-open') args.open = false;
    else if (a === '--port') args.port = Number(next());
    else if (a === '--pkg') args.pkg = next();
    else if (a === '--mode') args.mode = next();
    else if (a === '--password-stdin') args.passwordStdin = true;
    else if (a === '--read-only') args.readOnly = true;
    else if (a === '--read-write') args.readOnly = false;
    else if (a === '--max') args.maxViewers = Number(next());
    else if (a === '--allow') args.allow = next();
    else if (a === '--allow-terminal') args.allowRemoteTerminal = true;
    else if (a === '--out-dir') args.outDir = next();
    else if (a === '--no-package') args.noPackage = true;
    else if (a === '--no-apply-script') args.noScript = true;
    else if (a === '--ssh-host') args.sshHost = next();
    else if (a === '--ssh-port') args.sshPort = Number(next());
    else if (a === '--ssh-user') args.sshUser = next();
    else if (a === '--ssh-key') args.sshKey = next();
    else if (a === '--ssh-password-stdin') args.sshPasswordStdin = true;
    else if (a === '--ssh-key-passphrase-stdin') args.sshKeyPassphraseStdin = true;
    else if (a === '--remote-dir') args.remoteDir = next();
    else if (a === '--deploy-mode') args.deployMode = next();
    else if (a === '--ssh-test') args.sshTest = true;
    else if (a === '-h' || a === '--help') args.help = true;
    else fail(`未知参数：${a}`);
  }
  return args;
}

function printHelp() {
  console.log(`用法:
  node deploy/wsl-preconfig.mjs --ui
      启动本地网页表单（127.0.0.1 随机端口）选择部署包、访问模式、密码等

  node deploy/wsl-preconfig.mjs --pkg <包.tar.gz> --mode lan|custom|password [选项]
      命令行直接生成（非交互脚本配合 --password-stdin 传密码，避免进入命令行历史）

选项:
  --pkg <路径>            部署包（deploy/release/svn-git-<版本>-wsl(-node)?.tar.gz）
  --mode <lan|custom|password>  访问模式
  --password-stdin        从标准输入读取访问密码（去掉末尾换行）；密码访问模式必填
  --read-only / --read-write    远程权限（默认只读）
  --max <n>               同时访问人数上限（默认 2；0 = 不限）
  --allow <list>          自定义 IP 模式的白名单（逗号或空格分隔 IP / CIDR）
  --allow-terminal        允许远程执行终端命令（仅可写模式有效，高风险）
  --out-dir <目录>        输出目录（默认与部署包同目录）
  --no-package            不生成预配置包
  --no-apply-script       不生成 apply-share-config.sh
  --help                  显示本帮助

SSH 直接部署（可选，给了 --ssh-host 就从本机直接上传部署）:
  --ssh-host <host>       服务器地址
  --ssh-port <port>       SSH 端口（默认 22）
  --ssh-user <user>       登录用户名
  --ssh-key <path>        私钥文件（如 ~/.ssh/id_ed25519；省略时自动使用 ssh 默认私钥）
  --ssh-password-stdin    从 stdin 读 SSH 密码（与 --password-stdin 互斥，二选一）
  --ssh-key-passphrase-stdin  从 stdin 读私钥口令（可选）
  --remote-dir <dir>      远程部署目录（默认 ~/svn-git-wsl）
  --deploy-mode <package|upgrade|apply>
                          package=上传预配置包并启动（默认）；upgrade=仅更新包并重启（保留现有配置，不上传 preconfig.json）；
                          apply=仅写入共享配置并重启（已有部署，不换包）
  --ssh-test              只测试 SSH 连接（打印远程 HOME 后退出）

产物:
  1) <原名>-preconfig.tar.gz：包根多 preconfig.json（只含 share 配置，密码仅 scrypt 哈希）；
     目标机首次启动（~/.config/svngit/config.json 不存在）自动写入并生效，解压后直接 ./run-wsl.sh。
  2) apply-share-config.sh：已有部署用；写入 config.json 的 share 段并保留其它字段，
     带 --restart 时会关闭旧服务并 ./run-wsl.sh 重启。`);
}

async function readPasswordStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (a) => {
      rl.close();
      resolve(a.trim());
    });
  });
}

/** 隐藏输入（终端下不回显）；非 TTY 退回按行读取 */
function askHidden(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    if (!process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
      rl.question('', (a) => {
        rl.close();
        resolve(a);
      });
      return;
    }
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let val = '';
    const done = (v) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
      resolve(v);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') return done(val);
        if (ch === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (ch === '\u007f' || ch === '\b') {
          if (val) {
            val = val.slice(0, -1);
            process.stdout.write('\b \b');
          }
        } else {
          val += ch;
          process.stdout.write('*');
        }
      }
    };
    stdin.on('data', onData);
  });
}

function printResult(res) {
  console.log('\n完成：');
  for (const o of res.outputs) {
    console.log(`  ${o.type === 'package' ? '预配置包' : 'apply 脚本'}: ${o.path}`);
  }
  console.log(
    `  模式=${res.share.mode} 远程权限=${res.share.readOnly ? '只读' : '可读写'} 人数上限=${res.share.maxViewers} 密码=${res.share.passwordHash ? '已设置' : '未设置'}`,
  );
  if (res.outputs.some((o) => o.type === 'package')) {
    console.log('\n目标机（预配置包）：上传 → tar -xzf → cd 解压目录 → ./run-wsl.sh');
    console.log('  （首次启动且 ~/.config/svngit/config.json 不存在时自动写入 preconfig.json 的共享配置；已有配置不覆盖）');
  }
  if (res.outputs.some((o) => o.type === 'script')) {
    console.log('\n目标机（已有部署）：把 apply-share-config.sh 放到部署包目录执行 bash apply-share-config.sh --restart');
  }
}

function escHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/** 交互补齐（仅 TTY） */
async function resolveCliInput(args, preset = {}) {
  const input = {
    pkg: args.pkg,
    mode: args.mode,
    password: preset.password,
    readOnly: args.readOnly,
    maxViewers: args.maxViewers,
    allow: args.allow,
    allowRemoteTerminal: args.allowRemoteTerminal,
    outDir: args.outDir,
    noPackage: args.noPackage,
    noScript: args.noScript,
  };
  const tty = Boolean(process.stdin.isTTY);

  if (!input.pkg) {
    if (!tty) fail('缺少部署包路径（--pkg）');
    const pkgs = listPackages();
    if (pkgs.length) {
      console.log('可用部署包：');
      pkgs.forEach((p, i) => console.log(`  ${i + 1}) ${path.relative(ROOT, p)}`));
      const a = await ask(`选择部署包 [1-${pkgs.length}] 或输入路径（默认 1）: `);
      if (!a) input.pkg = pkgs[0];
      else if (/^\d+$/.test(a) && pkgs[Number(a) - 1]) input.pkg = pkgs[Number(a) - 1];
      else input.pkg = a;
    } else {
      input.pkg = await ask('部署包路径（svn-git-<版本>-wsl(-node)?.tar.gz）: ');
    }
    if (!input.pkg) fail('未选择部署包');
  }
  if (!input.mode) {
    if (!tty) fail('缺少访问模式（--mode lan|custom|password）');
    const a = await ask('访问模式 (1 局域网 / 2 自定义 IP / 3 密码访问[推荐]) [3]: ');
    input.mode = a === '1' ? 'lan' : a === '2' ? 'custom' : 'password';
  }
  if (input.password === undefined) {
    if (tty) {
      if (input.mode === 'password') {
        input.password = await askHidden('访问密码（必填，输入不回显）: ');
        if (!input.password) fail('「密码访问」模式必须设置访问密码');
      } else {
        const p = await askHidden('访问密码（可选，留空不设置，输入不回显）: ');
        input.password = p || '';
      }
    } else if (input.mode === 'password') {
      fail('「密码访问」模式必须通过 --password-stdin 提供访问密码');
    } else {
      input.password = '';
    }
  }
  if (input.readOnly === undefined) {
    if (tty) {
      const a = await ask('远程权限 (1 只读[推荐] / 2 可读写) [1]: ');
      input.readOnly = a !== '2';
    } else {
      input.readOnly = true;
    }
  }
  if (input.maxViewers === undefined) {
    if (tty) {
      const a = await ask('同时访问人数上限 [2]: ');
      input.maxViewers = a ? Number(a) : 2;
    } else {
      input.maxViewers = 2;
    }
  }
  if (input.mode === 'custom' && !input.allow) {
    if (!tty) fail('「自定义 IP」模式需要通过 --allow 提供允许的 IP / 网段');
    input.allow = await ask('允许的 IP / 网段（逗号或空格分隔）: ');
  }
  if (!input.readOnly && input.allowRemoteTerminal === undefined) {
    if (tty) {
      const a = await ask('是否允许远程执行终端命令？(y/N): ');
      input.allowRemoteTerminal = /^y/i.test(a);
    } else {
      input.allowRemoteTerminal = false;
    }
  }
  return input;
}

// ---------------- 本地网页表单（--ui） ----------------
function uiHtml(packages) {
  const opts = packages.length
    ? packages.map((p) => `<option value="${escHtml(p)}">${escHtml(path.basename(p))}</option>`).join('')
    : `<option value="">（deploy/release 下没有 .tar.gz 包，请填下方路径）</option>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>svn-git 部署助手</title>
<style>
  :root {
    --bg: #f3f6fa; --panel: #ffffff; --panel2: #f6f8fa;
    --border: #d0d7de; --border2: #e6ebf1;
    --text: #1f2328; --dim: #656d76; --accent: #0969da; --accent-bg: #ddf4ff;
    --ok: #1a7f37; --ok-bg: #dafbe1; --err: #cf222e; --err-bg: #ffebe9; --warn: #9a6700; --warn-bg: #fff8c5;
    --mono: ui-monospace, "SFMono-Regular", "JetBrains Mono", Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 13.5px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }
  .topbar { position: sticky; top: 0; z-index: 20; background: var(--panel); border-bottom: 1px solid var(--border); padding: 14px 24px; display: flex; align-items: center; gap: 12px; }
  .logo { width: 34px; height: 34px; border-radius: 9px; background: linear-gradient(135deg, #1f6feb, #2da44e); color: #fff; font-weight: 800; font-size: 15px; display: flex; align-items: center; justify-content: center; letter-spacing: .5px; box-shadow: 0 2px 8px rgba(31,111,235,.3); }
  .brand-title { font-size: 16px; font-weight: 700; }
  .brand-sub { color: var(--dim); font-size: 12px; }
  .top-tag { margin-left: auto; font-size: 11.5px; color: var(--accent); background: var(--accent-bg); border: 1px solid rgba(9,105,218,.25); border-radius: 999px; padding: 3px 10px; white-space: nowrap; }
  .wrap { max-width: 920px; margin: 20px auto 40px; padding: 0 16px; display: flex; flex-direction: column; gap: 16px; }
  .card { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 1px 3px rgba(31,35,40,.05); overflow: hidden; }
  .card-head { padding: 12px 18px; border-bottom: 1px solid var(--border2); display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
  .card-title { font-weight: 700; font-size: 14px; }
  .card-title .num { display: inline-flex; width: 20px; height: 20px; border-radius: 50%; background: var(--accent-bg); color: var(--accent); font-size: 11px; align-items: center; justify-content: center; margin-right: 6px; font-weight: 700; }
  .card-sub { color: var(--dim); font-size: 12px; }
  .card-body { padding: 14px 18px 16px; display: flex; flex-direction: column; gap: 14px; }
  .field { display: flex; flex-direction: column; gap: 4px; }
  .field > span.label { font-size: 12.5px; font-weight: 600; color: var(--text); }
  .hint { color: var(--dim); font-size: 11.5px; font-weight: 400; line-height: 1.5; }
  input[type=text], input[type=password], input[type=number], select, textarea { padding: 6px 9px; border: 1px solid var(--border); border-radius: 7px; font: inherit; color: var(--text); background: var(--panel); outline: none; transition: border-color .12s, box-shadow .12s; }
  input:focus, select:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(9,105,218,.14); }
  input:disabled, select:disabled, textarea:disabled { background: var(--panel2); color: var(--dim); }
  textarea { resize: vertical; font-family: var(--mono); font-size: 12px; }
  .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .grid3 { display: grid; grid-template-columns: 1fr 120px 1fr; gap: 12px; }
  .mode-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .mode-card { position: relative; display: flex; gap: 8px; align-items: flex-start; border: 1px solid var(--border); border-radius: 9px; padding: 9px 10px; cursor: pointer; background: var(--panel); transition: border-color .12s, background .12s; }
  .mode-card:hover { border-color: #9bc4f5; }
  .mode-card.active { border-color: var(--accent); background: var(--accent-bg); }
  .mode-card input { margin-top: 3px; accent-color: var(--accent); }
  .mode-card b { display: block; font-size: 13px; }
  .mode-card small { display: block; color: var(--dim); font-size: 11.5px; line-height: 1.45; }
  .auth-seg { display: inline-flex; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; width: fit-content; }
  .auth-seg label { padding: 5px 14px; font-size: 12.5px; cursor: pointer; display: flex; align-items: center; gap: 5px; background: var(--panel); }
  .auth-seg label + label { border-left: 1px solid var(--border); }
  .auth-seg label.active { background: var(--accent-bg); color: var(--accent); font-weight: 600; }
  .auth-seg input { accent-color: var(--accent); }
  .check-row { display: flex; align-items: center; gap: 7px; font-size: 12.5px; cursor: pointer; }
  .check-row input { accent-color: var(--accent); }
  .row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .btn { display: inline-flex; align-items: center; gap: 6px; padding: 7px 16px; border-radius: 8px; border: 1px solid var(--border); background: var(--panel); color: var(--text); font: inherit; font-weight: 600; font-size: 13px; cursor: pointer; transition: background .12s, border-color .12s, box-shadow .12s; }
  .btn:hover:not(:disabled) { background: var(--panel2); }
  .btn.primary { background: var(--accent); border-color: var(--accent); color: #fff; box-shadow: 0 1px 2px rgba(9,105,218,.25); }
  .btn.primary:hover:not(:disabled) { background: #0860ca; }
  .btn:disabled { opacity: .55; cursor: not-allowed; }
  .status { font-size: 12.5px; padding: 6px 10px; border-radius: 8px; display: none; }
  .status.show { display: block; }
  .status.ok { background: var(--ok-bg); color: var(--ok); border: 1px solid rgba(26,127,55,.25); }
  .status.err { background: var(--err-bg); color: var(--err); border: 1px solid rgba(207,34,46,.25); }
  .status.info { background: var(--accent-bg); color: var(--accent); border: 1px solid rgba(9,105,218,.2); }
  .log { display: none; margin: 0; padding: 10px 12px; background: #0d1117; color: #e6edf3; border-radius: 8px; font-family: var(--mono); font-size: 12px; line-height: 1.65; white-space: pre-wrap; word-break: break-all; max-height: 300px; overflow: auto; }
  .log.show { display: block; }
  .ssh-mode-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
  .foot-hint { color: var(--dim); font-size: 11.5px; text-align: center; padding: 0 8px 8px; }
  .overlay { position: fixed; inset: 0; background: rgba(31,35,40,.45); display: none; align-items: center; justify-content: center; z-index: 50; }
  .overlay.show { display: flex; }
  .dialog { background: var(--panel); border: 1px solid var(--border); border-radius: 12px; width: 580px; max-width: calc(100vw - 32px); box-shadow: 0 18px 48px rgba(0,0,0,.28); overflow: hidden; }
  .dialog-head { padding: 13px 18px; font-weight: 700; font-size: 14px; border-bottom: 1px solid var(--border2); display: flex; align-items: center; gap: 8px; }
  .dialog-body { padding: 14px 18px; font-size: 13px; line-height: 1.8; max-height: 72vh; overflow-y: auto; }
  .dialog-body .warn { color: var(--warn); background: var(--warn-bg); border: 1px solid rgba(154,103,0,.25); border-radius: 7px; padding: 7px 9px; font-size: 12px; margin-top: 8px; line-height: 1.6; }
  .dialog-foot { padding: 10px 18px; border-top: 1px solid var(--border2); display: flex; justify-content: flex-end; gap: 8px; background: var(--panel2); }
  .tag { display: inline-block; font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--border); color: var(--dim); background: var(--panel2); margin-left: 4px; vertical-align: 1px; }
  .tag.warn { color: var(--warn); background: var(--warn-bg); border-color: rgba(154,103,0,.25); }
  .tag.ok { color: var(--ok); background: var(--ok-bg); border-color: rgba(26,127,55,.25); }
  .browse-path { font-family: var(--mono); font-size: 12px; background: var(--panel); border: 1px solid var(--border2); border-radius: 6px; padding: 2px 7px; word-break: break-all; }
  .pv-section { border: 1px solid var(--border2); border-radius: 9px; padding: 9px 12px; margin-bottom: 10px; background: var(--panel); }
  .pv-title { font-size: 12px; font-weight: 700; color: var(--dim); margin-bottom: 5px; }
  .pv-row { display: flex; gap: 8px; align-items: baseline; padding: 2px 0; font-size: 12.5px; line-height: 1.6; }
  .pv-row > span:first-child { color: var(--dim); flex: 0 0 86px; }
  .pv-row b { word-break: break-all; }
  .pv-row code { font-family: var(--mono); font-size: 12px; background: var(--panel2); border: 1px solid var(--border2); border-radius: 4px; padding: 0 4px; }
  .pv-warnings { display: flex; flex-direction: column; gap: 6px; margin-bottom: 4px; }
  .pv-warn-item { color: var(--warn); background: var(--warn-bg); border: 1px solid rgba(154,103,0,.25); border-radius: 7px; padding: 5px 9px; font-size: 12px; line-height: 1.55; }
  .pick-path-row { display: flex; gap: 6px; align-items: center; margin-bottom: 8px; }
  .pick-path-row input { flex: 1; min-width: 0; font-family: var(--mono); font-size: 12px; }
  .pick-status { color: var(--err); font-size: 12px; }
  .pick-status:not(:empty) { margin-bottom: 6px; }
  .pick-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(100px, 1fr)); gap: 4px; max-height: 320px; overflow: auto; padding: 4px 2px; }
  .pick-item { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 9px 6px; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--accent); font: inherit; font-size: 12px; cursor: pointer; word-break: break-all; }
  .pick-item:hover { background: var(--accent-bg); border-color: rgba(9,105,218,.3); }
  .pick-item .ico { width: 38px; height: 38px; display: inline-flex; align-items: center; justify-content: center; }
  .rp-dialog { width: 680px; }
  .dialog-x { margin-left: auto; border: none; background: none; font-size: 20px; line-height: 1; color: var(--dim); cursor: pointer; padding: 0 2px; }
  .dialog-x:hover { color: var(--text); }
  .rp-current { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
  .rp-label { font-size: 12px; color: var(--dim); flex: 0 0 auto; }
  .rp-current .browse-path { flex: 1; min-width: 0; }
  .rp-banner { border-radius: 9px; padding: 8px 11px; font-size: 12.5px; line-height: 1.6; margin-bottom: 8px; }
  .rp-banner.ok { background: var(--ok-bg); color: var(--ok); border: 1px solid rgba(26,127,55,.3); }
  .rp-banner.info { background: var(--accent-bg); color: var(--accent); border: 1px solid rgba(9,105,218,.25); }
  .rp-foot-hint { margin-right: auto; }
  @media (max-width: 720px) { .grid2, .grid3, .mode-grid, .ssh-mode-grid { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="topbar">
  <div class="logo">SG</div>
  <div>
    <div class="brand-title">svn-git 部署助手</div>
    <div class="brand-sub">WSL 部署包预配置 · SSH 远程部署</div>
  </div>
  <span class="top-tag">服务地址 127.0.0.1 · 数据仅本机处理</span>
</div>
<div class="wrap">
  <section class="card">
    <div class="card-head"><span class="card-title"><span class="num">1</span>部署包与访问设置</span><span class="card-sub">统一设置；本机生成文件与 SSH 部署共用</span></div>
    <div class="card-body">
      <div class="grid2">
        <label class="field"><span class="label">部署包（deploy/release）</span><select id="pkgSel">${opts}</select></label>
        <label class="field"><span class="label">或填写部署包路径 <span class="hint">（优先）</span></span><input id="pkgPath" type="text" placeholder="例如 /path/to/svn-git-3.4.0-wsl.tar.gz"></label>
      </div>
      <div class="field">
        <span class="label">访问模式</span>
        <div class="mode-grid" id="modeGrid">
          <label class="mode-card"><input type="radio" name="mode" value="lan"><span><b>局域网</b><small>同一局域网内的设备可访问</small></span></label>
          <label class="mode-card"><input type="radio" name="mode" value="custom"><span><b>自定义 IP</b><small>仅白名单中的 IP / 网段可访问</small></span></label>
          <label class="mode-card active"><input type="radio" name="mode" value="password" checked><span><b>密码访问</b><small>任意 IP 可访问但须输入访问密码（推荐）</small></span></label>
        </div>
      </div>
      <div class="grid2">
        <label class="field"><span class="label">访问密码 <span class="hint">（密码访问必填；局域网/自定义 IP 可选；只提示强度不强制）</span></span><input id="password" type="password" autocomplete="new-password" placeholder="建议 8 位以上字母数字组合"></label>
        <label class="field" id="allowWrap" style="display:none"><span class="label">允许的 IP / 网段 <span class="hint">（自定义 IP 必填）</span></span><textarea id="allowText" rows="2" placeholder="192.168.1.20&#10;10.0.0.0/24"></textarea></label>
      </div>
      <div class="row" style="gap:18px">
        <label class="check-row"><input id="readOnly" type="checkbox" checked> 远程只读（推荐）</label>
        <label class="row" style="gap:6px"><span style="font-size:12.5px;font-weight:600">人数上限</span><input id="maxViewers" type="number" min="0" max="100" value="2" style="width:74px"></label>
        <label class="check-row" id="termWrap"><input id="allowTerminal" type="checkbox" disabled> 允许远程终端 <span class="hint">（高风险，仅可写模式可开）</span></label>
      </div>
    </div>
  </section>

  <section class="card">
    <div class="card-head"><span class="card-title"><span class="num">2</span>本机生成部署文件</span><span class="card-sub">生成后自行上传；或直接用下方 SSH 一键部署</span></div>
    <div class="card-body">
      <div class="row" style="gap:18px">
        <label class="check-row"><input id="makePackage" type="checkbox" checked> 预配置包（*-preconfig.tar.gz）</label>
        <label class="check-row"><input id="makeScript" type="checkbox" checked> apply-share-config.sh（已有部署注入配置）</label>
      </div>
      <div class="grid2">
        <label class="field"><span class="label">输出目录 <span class="hint">（留空默认与部署包同目录）</span></span><input id="outDir" type="text" placeholder="默认为部署包所在目录"></label>
        <div class="field" style="justify-content:flex-end"><button type="button" class="btn" id="genBtn">生成本地文件</button></div>
      </div>
      <div id="localStatus" class="status"></div>
      <pre id="localResult" class="log"></pre>
    </div>
  </section>

  <section class="card">
    <div class="card-head"><span class="card-title"><span class="num">3</span>SSH 直接部署到服务器</span><span class="card-sub">可选：填好信息后一键上传、解压/写配置、重启并验证</span></div>
    <div class="card-body">
      <div class="grid3">
        <label class="field"><span class="label">服务器地址</span><input id="sshHost" type="text" placeholder="例如 192.168.0.20"></label>
        <label class="field"><span class="label">端口</span><input id="sshPort" type="number" min="1" max="65535" value="22"></label>
        <label class="field"><span class="label">用户名</span><input id="sshUser" type="text" placeholder="例如 valwell"></label>
      </div>
      <div class="field">
        <span class="label">认证方式</span>
        <div class="auth-seg" id="authSeg">
          <label><input type="radio" name="sshAuth" value="key"> 私钥</label>
          <label class="active"><input type="radio" name="sshAuth" value="password" checked> 密码</label>
        </div>
      </div>
      <div id="authKeyFields" class="grid2" style="display:none">
        <label class="field"><span class="label">私钥路径 <span class="hint">（留空自动使用 ssh 默认私钥；~ 会展开为本机用户目录）</span></span><input id="sshKey" type="text" value="${escHtml(defaultIdentityFile('', 0, ''))}" placeholder="留空自动探测（~/.ssh/id_ed25519 等）"></label>
        <label class="field"><span class="label">私钥口令 <span class="hint">（没有则留空）</span></span><input id="sshKeyPass" type="password" autocomplete="new-password"></label>
      </div>
      <label class="field" id="authPassFields"><span class="label">SSH 密码 <span class="hint">（仅本次部署使用，不保存、不写入日志）</span></span><input id="sshPassword" type="password" autocomplete="new-password"></label>
      <div class="field">
        <span class="label">部署方式</span>
        <div class="ssh-mode-grid">
          <label class="mode-card active"><input type="radio" name="deployMode" value="package" checked><span><b>上传预配置包并启动</b><small>新部署/换版本：上传 → 解压 → 重启 → 验证（首次启动自动应用配置）</small></span></label>
          <label class="mode-card"><input type="radio" name="deployMode" value="upgrade"><span><b>仅更新包并重启 <span class="tag ok">推荐升级</span></b><small>已有部署换版本：上传原包 → 备份旧目录 → 解压 → 重启 → 验证，不改现有配置</small></span></label>
          <label class="mode-card"><input type="radio" name="deployMode" value="apply"><span><b>仅写入共享配置并重启</b><small>已有部署：上传 apply-share-config.sh → --restart（不换包）</small></span></label>
        </div>
        <div class="hint" id="deployModeHint" style="display:none">「仅更新包并重启」不改写服务器上现有访问配置（~/.config/svngit/config.json），区块 1 的访问设置与密码在此模式下不会生效。</div>
      </div>
      <div class="grid2">
        <div class="field">
          <span class="label">远程部署目录 <span class="hint">（默认 ~/svn-git-wsl；可点击右侧选择远程路径）</span></span>
          <div class="row" style="gap:6px; flex-wrap:nowrap">
            <input id="remoteDir" type="text" placeholder="~/svn-git-wsl" style="flex:1; min-width:0">
            <button type="button" class="btn" id="browseBtn" style="white-space:nowrap">选择路径</button>
          </div>
        </div>
        <div class="field" style="justify-content:flex-end">
          <div class="row" style="gap:8px">
            <button type="button" class="btn" id="testBtn">测试连接</button>
            <button type="button" class="btn primary" id="deployBtn">部署到服务器</button>
          </div>
        </div>
      </div>
      <div id="sshStatus" class="status"></div>
      <pre id="deployLog" class="log"></pre>
    </div>
  </section>

  <div class="foot-hint">生成的配置密码只存 scrypt 哈希；SSH 密码仅在本次操作内存中使用。公网使用建议只读 + VPN/HTTPS。</div>
</div>

<div class="overlay" id="confirmOverlay">
  <div class="dialog" role="dialog" aria-modal="true">
    <div class="dialog-head">确认部署到服务器</div>
    <div class="dialog-body" id="confirmBody"></div>
    <div class="dialog-foot">
      <button type="button" class="btn" id="confirmCancel">取消</button>
      <button type="button" class="btn primary" id="confirmGo">确认部署</button>
    </div>
  </div>
</div>

<div class="overlay" id="remotePickOverlay">
  <div class="dialog rp-dialog" role="dialog" aria-modal="true">
    <div class="dialog-head">
      <span>选择远程部署目录</span>
      <button type="button" class="dialog-x" id="rpClose" title="关闭">×</button>
    </div>
    <div class="dialog-body">
      <div class="pick-path-row">
        <button type="button" class="btn" id="rpUp">上级</button>
        <input id="rpPathInput" type="text" placeholder="输入远程路径后回车，例如 /home/valwell/svn-git-wsl">
        <button type="button" class="btn" id="rpGo">打开</button>
      </div>
      <div class="rp-current"><span class="rp-label">当前目录</span><span class="browse-path" id="rpCurrent"></span></div>
      <div class="rp-banner" id="rpBanner" style="display:none"></div>
      <div class="pick-status" id="rpStatus"></div>
      <div class="pick-grid" id="rpGrid"></div>
    </div>
    <div class="dialog-foot">
      <span class="hint rp-foot-hint">点击文件夹进入；选到含 run-wsl.sh 的部署包根或版本目录即可</span>
      <button type="button" class="btn" id="rpCancel">取消</button>
      <button type="button" class="btn primary" id="rpSelect">选择此目录</button>
    </div>
  </div>
</div>

<script>
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var MODE_LABELS = { lan: '局域网', custom: '自定义 IP', password: '密码访问' };
  var syncMode = function () {
    var mode = document.querySelector('input[name=mode]:checked').value;
    document.querySelectorAll('#modeGrid .mode-card').forEach(function (el) {
      el.classList.toggle('active', el.querySelector('input').value === mode);
    });
    $('allowWrap').style.display = mode === 'custom' ? '' : 'none';
  };
  var syncReadOnly = function () {
    var ro = $('readOnly').checked;
    $('allowTerminal').disabled = ro;
    if (ro) $('allowTerminal').checked = false;
  };
  var syncAuth = function () {
    var auth = document.querySelector('input[name=sshAuth]:checked').value;
    document.querySelectorAll('#authSeg label').forEach(function (el) {
      el.classList.toggle('active', el.querySelector('input').value === auth);
    });
    $('authKeyFields').style.display = auth === 'key' ? '' : 'none';
    $('authPassFields').style.display = auth === 'password' ? '' : 'none';
  };
  var syncDeployMode = function () {
    var m = document.querySelector('input[name=deployMode]:checked').value;
    document.querySelectorAll('.ssh-mode-grid .mode-card').forEach(function (el) {
      el.classList.toggle('active', el.querySelector('input').value === m);
    });
    $('deployModeHint').style.display = m === 'upgrade' ? '' : 'none';
  };
  document.querySelectorAll('input[name=mode]').forEach(function (r) { r.addEventListener('change', syncMode); });
  $('readOnly').addEventListener('change', syncReadOnly);
  document.querySelectorAll('input[name=sshAuth]').forEach(function (r) { r.addEventListener('change', syncAuth); });
  document.querySelectorAll('input[name=deployMode]').forEach(function (r) { r.addEventListener('change', syncDeployMode); });
  syncMode(); syncReadOnly(); syncAuth(); syncDeployMode();

  var setStatus = function (el, kind, text) {
    el.className = 'status show ' + kind;
    el.textContent = text;
  };
  var basePayload = function () {
    return {
      pkg: $('pkgPath').value.trim() || $('pkgSel').value,
      mode: document.querySelector('input[name=mode]:checked').value,
      password: $('password').value,
      readOnly: $('readOnly').checked,
      maxViewers: Number($('maxViewers').value),
      allowText: $('allowText').value,
      allowRemoteTerminal: $('allowTerminal').checked,
      outDir: $('outDir').value.trim() || undefined
    };
  };
  var sshPayload = function () {
    var auth = document.querySelector('input[name=sshAuth]:checked').value;
    return {
      host: $('sshHost').value.trim(),
      port: Number($('sshPort').value) || 22,
      user: $('sshUser').value.trim(),
      auth: auth,
      keyPath: $('sshKey').value.trim(),
      keyPassphrase: $('sshKeyPass').value,
      password: $('sshPassword').value
    };
  };

  $('genBtn').addEventListener('click', async function () {
    var st = $('localStatus');
    var log = $('localResult');
    var p = basePayload();
    p.makePackage = $('makePackage').checked;
    p.makeScript = $('makeScript').checked;
    $('genBtn').disabled = true;
    setStatus(st, 'info', '正在生成…');
    log.className = 'log';
    try {
      var r = await fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
      var j = await r.json();
      if (!j.ok) { setStatus(st, 'err', '失败：' + (j.error || '未知错误')); return; }
      var s = j.summary;
      log.textContent =
        j.outputs.map(function (o) { return (o.type === 'package' ? '[预配置包] ' : '[apply 脚本] ') + o.path + ' (' + o.size + ' 字节)'; }).join('\\n') +
        '\\n\\n模式：' + s.mode + '；远程权限：' + (s.readOnly ? '只读' : '可读写') + '；上限：' + s.maxViewers + '；密码：' + (s.passwordSet ? '已设置' : '未设置');
      log.className = 'log show';
      setStatus(st, 'ok', '生成完成');
    } catch (err) {
      setStatus(st, 'err', '失败：' + err.message);
    } finally {
      $('genBtn').disabled = false;
    }
  });

  $('testBtn').addEventListener('click', async function () {
    var st = $('sshStatus');
    $('testBtn').disabled = true;
    setStatus(st, 'info', '正在连接 SSH…');
    try {
      var r = await fetch('/api/ssh-test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ssh: sshPayload() }) });
      var j = await r.json();
      if (!j.ok) { setStatus(st, 'err', j.error || '连接失败'); return; }
      if (!$('sshKey').value.trim() && j.keyPath) $('sshKey').value = j.keyPath;
      setStatus(st, 'ok', '连接成功：' + j.target + ':' + j.port + '（远程 HOME：' + j.home + '）；可点击「选择路径」浏览远程目录');
    } catch (err) {
      setStatus(st, 'err', '连接失败：' + err.message);
    } finally {
      $('testBtn').disabled = false;
    }
  });

  // 远程目录选择弹窗（界面仿主程序「打开项目」目录浏览器）
  var rpState = { path: '', parent: null, dirs: [], hasRunWsl: false };
  var rpReqSeq = 0;
  var RP_DIR_ICO =
    '<svg viewBox="0 0 24 24" width="38" height="38" aria-hidden="true"><path d="M2.5 6a2 2 0 0 1 2-2h4.9l2.1 2.2h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="#e8a52e"/><path d="M2.5 9.8h19V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="#ffd166"/></svg>';
  var RP_UP_ICO =
    '<svg viewBox="0 0 24 24" width="38" height="38" aria-hidden="true"><path d="M2.5 6a2 2 0 0 1 2-2h4.9l2.1 2.2h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="#cfd6de"/><path d="M2.5 9.8h19V18a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2z" fill="#eef1f5"/><path d="M12 17v-5m0 0-2.2 2.2M12 12l2.2 2.2" stroke="#57606a" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var rpJoin = function (base, name) {
    return String(base).replace(/\\/+$/, '') + '/' + name;
  };
  var rpClose = function () { $('remotePickOverlay').classList.remove('show'); };
  var rpSetBanner = function () {
    var banner = $('rpBanner');
    if (!rpState.path) {
      banner.style.display = 'none';
      return;
    }
    banner.style.display = '';
    banner.className = 'rp-banner ' + (rpState.hasRunWsl ? 'ok' : 'info');
    banner.textContent = rpState.hasRunWsl
      ? '已检测到 run-wsl.sh：此目录可直接作为部署目录（apply 模式会写入共享配置并重启）'
      : '此目录未检测到 run-wsl.sh：package 模式会在该目录下解压新包；apply 模式请进入具体版本目录（含 run-wsl.sh）';
  };
  var rpRender = function () {
    $('rpPathInput').value = rpState.path;
    $('rpCurrent').textContent = rpState.path;
    $('rpUp').disabled = !rpState.parent;
    rpSetBanner();
    var grid = $('rpGrid');
    grid.innerHTML = '';
    var addItem = function (icoHtml, name, title, onClick) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'pick-item';
      b.title = title;
      var i = document.createElement('span');
      i.className = 'ico';
      i.innerHTML = icoHtml;
      b.appendChild(i);
      b.appendChild(document.createTextNode(name));
      b.addEventListener('click', onClick);
      grid.appendChild(b);
    };
    if (rpState.parent) {
      addItem(RP_UP_ICO, '../', '返回上级目录', function () { rpLoad(rpState.parent); });
    }
    (rpState.dirs || []).forEach(function (name) {
      addItem(RP_DIR_ICO, name + '/', '进入文件夹 ' + name, function () { rpLoad(rpJoin(rpState.path, name)); });
    });
    if (!grid.children.length) {
      var empty = document.createElement('div');
      empty.className = 'hint';
      empty.textContent = '（没有子目录）';
      grid.appendChild(empty);
    }
  };
  var rpLoad = async function (dir) {
    var seq = ++rpReqSeq;
    $('rpStatus').textContent = '';
    $('rpBanner').style.display = 'none';
    $('rpGrid').innerHTML = '<div class="hint">正在读取远程目录…</div>';
    try {
      var r = await fetch('/api/ssh-browse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ssh: sshPayload(), dir: dir }) });
      var j = await r.json();
      if (seq !== rpReqSeq) return true; // 已有更新的请求，忽略过期响应
      if (!j.ok) {
        $('rpGrid').innerHTML = '';
        $('rpStatus').textContent = j.error || '读取远程目录失败';
        return false;
      }
      rpState = { path: j.path, parent: j.parent, dirs: j.dirs || [], hasRunWsl: Boolean(j.hasRunWsl) };
      rpRender();
      return true;
    } catch (err) {
      if (seq !== rpReqSeq) return true;
      $('rpGrid').innerHTML = '';
      $('rpStatus').textContent = '读取远程目录失败：' + err.message;
      return false;
    }
  };
  var openRemotePick = function () {
    var start = $('remoteDir').value.trim();
    rpState = { path: '', parent: null, dirs: [], hasRunWsl: false };
    $('remotePickOverlay').classList.add('show');
    $('rpPathInput').value = start;
    $('rpCurrent').textContent = '';
    $('rpBanner').style.display = 'none';
    $('rpStatus').textContent = '';
    $('rpGrid').innerHTML = '<div class="hint">正在读取远程目录…</div>';
    rpLoad(start).then(function (ok) {
      // 起始目录不可用（如默认 ~/svn-git-wsl 尚未创建）：回退到远程用户 HOME
      if (!ok && start) {
        $('rpStatus').textContent = '';
        rpLoad('');
      }
    });
  };
  $('browseBtn').addEventListener('click', openRemotePick);
  $('rpUp').addEventListener('click', function () { if (rpState.parent) rpLoad(rpState.parent); });
  $('rpGo').addEventListener('click', function () { rpLoad($('rpPathInput').value.trim()); });
  $('rpPathInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') {
      e.preventDefault();
      rpLoad($('rpPathInput').value.trim());
    }
  });
  // 用户手工编辑路径时作废在途请求，避免旧目录响应覆盖刚输入的路径
  $('rpPathInput').addEventListener('input', function () { rpReqSeq++; });
  $('rpSelect').addEventListener('click', function () {
    if (!rpState.path) return;
    $('remoteDir').value = rpState.path;
    rpClose();
    setStatus($('sshStatus'), 'ok', '已选择远程目录：' + rpState.path);
  });
  $('rpCancel').addEventListener('click', rpClose);
  $('rpClose').addEventListener('click', rpClose);
  $('remotePickOverlay').addEventListener('click', function (e) { if (e.target === $('remotePickOverlay')) rpClose(); });

  // 部署前预览（只读探测）→ 确认后部署
  var showPreview = async function () {
    var overlay = $('confirmOverlay');
    var body = $('confirmBody');
    var go = $('confirmGo');
    body.innerHTML = '<div class="hint">正在连接服务器获取部署预览…</div>';
    go.disabled = true;
    overlay.classList.add('show');
    var p = basePayload();
    p.ssh = sshPayload();
    p.remoteDir = $('remoteDir').value.trim();
    p.deployMode = document.querySelector('input[name=deployMode]:checked').value;
    window.__deployPayload = p;
    try {
      var r = await fetch('/api/deploy-preview', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
      var j = await r.json();
      if (!j.ok) {
        body.innerHTML = '<div class="status show err">获取预览失败：' + esc(j.error || '未知错误') + '</div>';
        return;
      }
      var v = j.preview;
      var s = v.access;
      var h = '';
      h += '<div class="pv-section"><div class="pv-title">目标与路径</div>' +
        '<div class="pv-row"><span>服务器</span><b>' + esc(v.user + '@' + v.host + ':' + v.port) + '</b></div>' +
        '<div class="pv-row"><span>远程 HOME</span><b class="mono">' + esc(v.home) + '</b></div>' +
        '<div class="pv-row"><span>部署目录</span><b class="mono">' + esc(v.remoteDir) + '</b>' + (v.remoteDirExists ? '' : '<span class="tag warn">不存在，将新建</span>') + '</div></div>';
      h += '<div class="pv-section"><div class="pv-title">部署预览（' + (v.deployMode === 'package' ? '上传预配置包并启动' : v.deployMode === 'upgrade' ? '仅更新包并重启（保留现有配置）' : '仅写入共享配置并重启') + '）</div>';
      if (v.deployMode === 'package' || v.deployMode === 'upgrade') {
        h += '<div class="pv-row"><span>' + (v.deployMode === 'upgrade' ? '部署包' : '预配置包') + '</span><b class="mono">' + esc(v.packageName) + '</b>' + (v.deployMode === 'upgrade' ? '<span class="tag ok">原包上传，不注入 preconfig.json</span>' : '') + '</div>' +
          '<div class="pv-row"><span>解压目标</span><b class="mono">' + esc(v.targetDir || v.remoteDir) + '</b>' + (v.targetExists ? '<span class="tag warn">已存在，先备份到 backups/</span>' : '') + '</div>' +
          '<div class="pv-row"><span>执行步骤</span><span>' + (v.deployMode === 'upgrade' ? '上传 → 备份旧目录（如有）→ 解压 → 停止旧服务 → <code>./run-wsl.sh</code> 启动 → 验证接口' : '上传 → 解压 → 停止旧服务 → <code>./run-wsl.sh</code> 启动 → 验证接口') + '</span></div>';
      } else {
        h += '<div class="pv-row"><span>部署包根</span><b class="mono">' + esc(v.remoteDir) + '</b>' + (v.hasRunWsl ? '<span class="tag ok">检测到 run-wsl.sh</span>' : '<span class="tag warn">未检测到 run-wsl.sh</span>') + '</div>' +
          '<div class="pv-row"><span>执行步骤</span><span>上传 apply-share-config.sh → <code>bash ./apply-share-config.sh --restart</code> → 验证接口</span></div>';
      }
      h += '<div class="pv-row"><span>当前服务</span>' + (v.runningService ? '<b>svn-git ' + esc(v.runningService.version) + (v.runningService.dirty ? '*' : '') + '（' + esc(v.runningService.commit || '') + '）</b><span class="hint mono">' + esc(v.runningService.root || '') + '</span>' : '<span class="hint">未检测到 23456 端口的 svn-git 服务</span>') + '</div>';
      if (v.existingDirs && v.existingDirs.length) {
        h += '<div class="pv-row"><span>现有目录</span><span class="mono">' + esc(v.existingDirs.join(', ')) + '</span></div>';
      }
      h += '</div>';
      if (s) {
        h += '<div class="pv-section"><div class="pv-title">访问设置</div>' +
          '<div class="pv-row"><span>访问模式</span><b>' + esc(MODE_LABELS[s.mode] || s.mode) + '</b></div>' +
          '<div class="pv-row"><span>远程权限</span><b>' + (s.readOnly ? '只读' : '可读写') + '</b></div>' +
          '<div class="pv-row"><span>访问密码</span><b>' + (s.passwordSet ? '已设置（只存 scrypt 哈希）' : '未设置') + '</b></div>' +
          '<div class="pv-row"><span>人数上限</span><b>' + esc(String(s.maxViewers)) + '</b></div>' +
          (s.mode === 'custom' ? '<div class="pv-row"><span>白名单</span><span class="mono">' + esc(s.allow.join(', ')) + '</span></div>' : '') +
          (s.allowRemoteTerminal ? '<div class="pv-row"><span>远程终端</span><b style="color:var(--err)">允许（高风险）</b></div>' : '') +
          '</div>';
      } else {
        h += '<div class="pv-section"><div class="pv-title">访问设置</div>' +
          '<div class="pv-row"><span>配置</span><b>保留服务器现有配置</b><span class="hint">不改写 ~/.config/svngit/config.json</span></div>' +
          '</div>';
      }
      if (v.warnings && v.warnings.length) {
        h += '<div class="pv-warnings">' + v.warnings.map(function (w) { return '<div class="pv-warn-item">⚠ ' + esc(w) + '</div>'; }).join('') + '</div>';
      }
      body.innerHTML = h;
      go.disabled = false;
    } catch (err) {
      body.innerHTML = '<div class="status show err">获取预览失败：' + esc(err.message) + '</div>';
    }
  };
  $('deployBtn').addEventListener('click', showPreview);
  $('confirmCancel').addEventListener('click', function () { $('confirmOverlay').classList.remove('show'); });
  $('confirmOverlay').addEventListener('click', function (e) { if (e.target === $('confirmOverlay')) $('confirmOverlay').classList.remove('show'); });
  $('confirmGo').addEventListener('click', async function () {
    var p = window.__deployPayload;
    if (!p) return;
    $('confirmOverlay').classList.remove('show');
    var st = $('sshStatus');
    var log = $('deployLog');
    $('deployBtn').disabled = true;
    $('testBtn').disabled = true;
    setStatus(st, 'info', '正在部署…（上传/解压/重启可能需要十几秒，请勿关闭页面）');
    log.textContent = '';
    log.className = 'log';
    try {
      var r = await fetch('/api/deploy', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) });
      var j = await r.json();
      if (j.logs && j.logs.length) {
        log.textContent = j.logs.join('\\n');
        log.className = 'log show';
      }
      if (!j.ok) { setStatus(st, 'err', '部署失败：' + (j.error || '未知错误')); return; }
      setStatus(st, 'ok', j.warning ? '部署完成（自动验证未通过，请检查远程日志）' : '部署成功');
    } catch (err) {
      setStatus(st, 'err', '部署失败：' + err.message);
    } finally {
      $('deployBtn').disabled = false;
      $('testBtn').disabled = false;
    }
  });
})();
</script>
</body>
</html>`;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1024 * 1024) {
        reject(new Error('请求过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        reject(new Error('无效的 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function startUi(args) {
  const server = http.createServer(async (req, res) => {
    const send = (code, body, type = 'application/json; charset=utf-8') => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    try {
      if (req.method === 'GET' && (req.url === '/' || req.url?.startsWith('/?'))) {
        send(200, uiHtml(listPackages()), 'text/html; charset=utf-8');
        return;
      }
      if (req.method === 'POST' && req.url === '/api/generate') {
        const body = await readJsonBody(req);
        const result = generate(body);
        const s = result.share;
        send(200, {
          ok: true,
          outputs: result.outputs.map((o) => ({ ...o, size: fs.statSync(o.path).size })),
          summary: {
            mode: s.mode,
            readOnly: s.readOnly,
            maxViewers: s.maxViewers,
            passwordSet: Boolean(s.passwordHash),
            allow: s.allow,
            allowRemoteTerminal: s.allowRemoteTerminal,
          },
        });
        return;
      }
      if (req.method === 'POST' && req.url === '/api/ssh-test') {
        const body = await readJsonBody(req);
        try {
          const r = await sshTest(body.ssh || {});
          send(200, { ok: true, ...r });
        } catch (e) {
          send(200, { ok: false, error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
      if (req.method === 'POST' && req.url === '/api/ssh-browse') {
        const body = await readJsonBody(req);
        try {
          const r = await sshBrowse(body.ssh || {}, body.dir);
          send(200, { ok: true, ...r });
        } catch (e) {
          send(200, { ok: false, error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
      if (req.method === 'POST' && req.url === '/api/deploy-preview') {
        const body = await readJsonBody(req);
        try {
          const preview = await sshPreview(body);
          send(200, { ok: true, preview });
        } catch (e) {
          send(200, { ok: false, error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
      if (req.method === 'POST' && req.url === '/api/deploy') {
        const body = await readJsonBody(req);
        const logs = [];
        try {
          const result = await sshDeploy({ ...body, makePackage: true, makeScript: true }, logs);
          send(200, { ok: true, logs: result.logs, summary: result.summary, warning: result.warning });
        } catch (e) {
          send(200, { ok: false, error: e instanceof Error ? e.message : String(e), logs });
        }
        return;
      }
      send(404, { ok: false, error: 'not found' });
    } catch (e) {
      send(400, { ok: false, error: e instanceof Error ? e.message : String(e) });
    }
  });
  server.listen(Number.isFinite(args.port) ? args.port : 0, '127.0.0.1', () => {
    const port = server.address().port;
    const url = `http://127.0.0.1:${port}/`;
    console.log(`预配置界面已启动：${url}`);
    console.log('（Ctrl+C 退出；提交后在本地生成文件，不上传任何数据）');
    if (args.open) {
      try {
        const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
        const cmdArgs = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
        spawn(cmd, cmdArgs, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      } catch {
        /* 打不开浏览器就手动复制地址 */
      }
    }
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printHelp();
    return;
  }
  if (args.ui) {
    startUi(args);
    return;
  }
  // 从 stdin 读密码类敏感参数（一次只允许一个，避免争抢 stdin）
  const stdinCount = [args.passwordStdin, args.sshPasswordStdin, args.sshKeyPassphraseStdin].filter(Boolean).length;
  if (stdinCount > 1) {
    fail('--password-stdin / --ssh-password-stdin / --ssh-key-passphrase-stdin 一次只能用其中一个；SSH 认证建议用 --ssh-key 私钥');
  }
  let accessPassword;
  let sshPassword;
  let sshKeyPassphrase;
  if (args.passwordStdin) accessPassword = await readPasswordStdin();
  if (args.sshPasswordStdin) sshPassword = await readPasswordStdin();
  if (args.sshKeyPassphraseStdin) sshKeyPassphrase = await readPasswordStdin();

  const sshInput = {
    host: args.sshHost,
    port: args.sshPort,
    user: args.sshUser,
    keyPath: args.sshKey,
    auth: args.sshKey ? 'key' : 'password',
    password: sshPassword,
    keyPassphrase: sshKeyPassphrase,
  };
  const needSshPassword = Boolean(args.sshHost) && !args.sshKey && sshInput.password === undefined;
  if (needSshPassword) {
    if (process.stdin.isTTY) {
      sshInput.password = await askHidden('SSH 密码（输入不回显）: ');
    } else {
      fail('缺少 SSH 密码：请使用 --ssh-password-stdin，或改用 --ssh-key 私钥认证');
    }
  }

  if (args.sshTest) {
    const r = await sshTest(sshInput);
    console.log(`SSH 连接成功：${r.target}:${r.port}（远程 HOME：${r.home}）`);
    return;
  }

  const isUpgrade = Boolean(args.sshHost) && args.deployMode === 'upgrade';
  const input = isUpgrade ? { pkg: args.pkg } : await resolveCliInput(args, { password: accessPassword });

  if (args.sshHost) {
    if (args.deployMode && args.deployMode !== 'package' && args.deployMode !== 'upgrade' && args.deployMode !== 'apply') {
      fail('--deploy-mode 只能是 package、upgrade 或 apply');
    }
    const deployMode = resolveDeployMode(args.deployMode);
    const logs = [];
    try {
      const res = await sshDeploy({ ...input, ssh: sshInput, remoteDir: args.remoteDir, deployMode }, logs);
      for (const l of logs) console.log(l);
      if (res.summary) {
        const info = res.summary.info;
        console.log(`\n部署完成：svn-git ${info.version}（commit ${info.commit}）`);
      }
    } catch (e) {
      for (const l of logs) console.log(l);
      fail(e instanceof Error ? e.message : String(e));
    }
    return;
  }

  const res = generate(input);
  printResult(res);
}

// 直接运行本脚本才执行 CLI；被主程序 import（发布弹窗「远程部署」tab 复用核心函数）时不自动执行
const isDirectRun = (() => {
  try {
    const argv1 = process.argv[1];
    return Boolean(argv1) && path.resolve(argv1) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isDirectRun) {
  main().catch((e) => {
    console.error(`错误：${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
}

export {
  validate,
  generate,
  sshTest,
  sshBrowse,
  sshPreview,
  sshDeploy,
  sshBrowse as browseRemote,
  defaultIdentityFile,
  resolveDeployMode,
  hashPassword,
};
