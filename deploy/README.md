# deploy — 打包与发版

把项目打成「目标机免装 Node」的分发产物，以及把产物正式发布出去。
两个打包脚本都会先回到项目根目录（脚本自己 `cd ..`，不用手动切目录），再执行 `npm run build` + `electron-builder`。

> **只想把应用跑起来看看**（不产出分发包）：用项目根的 `run.sh`（Windows 是 `run.bat`）—— 那是源码运行，属于另一件事，所以不在这个目录里。

| 脚本 | 平台 | 产物（落在 `deploy/release/`） |
|---|---|---|
| `build.bat` | Windows | `svn-git-<版本>-portable.exe` — 免安装单文件 exe，默认档约 85MB（压缩级别可选，见下文） |
| `build.sh` | Linux | `svn-git-<版本>.AppImage` — 免安装单文件，约 97MB（gzip；**勿换 xz**——冷启动会慢 20 倍，原因见 `electron-builder.yml` 注释） |
| `build-wsl.sh` | WSL / 纯 Node | `svn-git-<版本>-wsl.tar.gz` — 浏览器模式，目标机需 Node 20.11+、git、svn；约 4MB |
| `build-wsl-node.sh` | WSL / 内置 Node | `svn-git-<版本>-wsl-node.tar.gz` — 浏览器模式，目标机只需 git、svn；约 46MB |
| （安装包） | Windows | `svn-git-<版本>-setup.exe` — NSIS 安装包，约 70MB |

脚本名一律 ASCII 且两两成对：打包 `build.bat`（Windows 双击）/ `build.sh`（Linux），发版 `release.bat`（Windows 双击）/ `release.sh`（Linux）；流程逻辑统一在 `release.mjs`——两个入口都只是薄壳（cd 后转发给它）。

> **文件名一律 ASCII，界面名称保持中文**：`productName`（窗口标题、开始菜单、安装目录）是 `svn-git文件版本管理`，而产物文件名写死前缀 `svn-git-`（在 `electron-builder.yml` 的各 `artifactName` 里）。原因：中文文件名在下载 URL 里会被百分号编码、命令行和传输环节容易乱码。

> 产物目录由 `electron-builder.yml` 的 `directories.output` 统一指定（Windows 和 Linux 都落这里，已加进 `.gitignore`）。目录里除最终产物外还有 `win-unpacked/` 等中间文件；`latest.yml` / `latest-linux.yml` / `*.blockmap` 是**在线升级元数据**（electron-updater 用），CI 会随 Release 一起上传，不要手动删除。

## Windows：双击 `build.bat`

首次运行会自动 `npm install`，然后构建 + 打包，结束时打印产物名和所在目录。

命令行等价：

```bash
npm run dist:win-portable   # 免安装单文件 exe（portable）
npm run dist:win            # NSIS 安装包（装到 Program Files + 开始菜单快捷方式）
```

> **Windows 打包为什么比 Linux 慢**：electron-builder 给 Windows 的 7z 载荷默认用最慢档
> （`-mx=9`，单线程），243MB 的 Electron 运行时要压 3~4 分钟；Linux 的 AppImage 走
> mksquashfs 多线程 gzip，所以只要 ~20 秒。
> `build.bat` 启动时会列出压缩级别让你选（打包阶段实测：`1`≈21 秒/91MB、`3`≈26 秒/85MB、
> `5`≈1 分半/76MB、`9`≈3 分半/67MB），默认 `3`、20 秒不选自动继续。不想交互就
> `build.bat 5`，或先 `set ELECTRON_BUILDER_COMPRESSION_LEVEL=5` 再跑。手动执行上面的
> `npm run dist:win*` 不会带上这些默认值，同样先 `set` 再打包才走得快。

## Linux：`./build.sh`

```bash
./build.sh                  # 等价于 npm run dist:linux
```

打好后可用 `../scripts/install-appimage.sh <AppImage 路径>` 把它装进系统应用菜单。

**AppImage 只能在 Linux 上打**，Windows 打不出来；Windows 侧对应的免安装形态就是上面的 portable exe（首启会解压到临时目录，比 AppImage 挂载慢一两秒）。

## WSL / 纯浏览器模式：`build-wsl.sh` / `build-wsl-node.sh`

不需要 Electron / WSLg / FUSE，产物是纯 Node HTTP 服务，用 Windows 浏览器访问。

```bash
./deploy/build-wsl.sh        # 目标机需 Node 20.11+、git、svn；约 4MB
./deploy/build-wsl-node.sh   # 内置 Linux x64 Node v22.23.1，目标机只需 git、svn；约 46MB
```

解压后：

```bash
tar -xzf svn-git-<版本>-wsl.tar.gz
cd svn-git-<版本>-wsl
./run-wsl.sh          # 后台常驻（本终端可关闭；WSL 下自动打开 Windows 浏览器）
./run-wsl.sh fg       # 前台运行，日志直接打在终端
./run-wsl.sh --no-browser   # 后台常驻但不打开浏览器（或设 SVNGIT_NO_BROWSER=1）
```

Windows 浏览器打开 `http://localhost:23456`。WSL2 默认把 Windows 的 localhost 转发到 WSL；
工作副本放 WSL 文件系统（如 `~/projects`），不要放 `/mnt/c`。页面里的文件浏览/上传操作的是
WSL 文件系统，不是 Windows 盘。内置 Node 的版本可用 `WSL_NODE_VERSION=<版本>` 覆盖打包时下载的版本。

### 无界面服务器：预配置访问模式 / 访问密码（`deploy/wsl-preconfig.mjs`）

服务器没有图形界面时，可以选择：

1. **SSH 隧道用界面配置**（零额外工具）：本机执行 `ssh -N -L 23456:127.0.0.1:23456 用户@服务器`，
   浏览器打开 `http://127.0.0.1:23456`（服务端视为本机）→ 顶栏「⋯ → 迁移与共享 → 共享配置」设置访问模式/密码并保存。
2. **预配置打包（推荐，解压即用）**：在本机用 `deploy/wsl-preconfig.mjs` 选择部署包、访问模式、密码等，
   生成带 `preconfig.json` 的预配置包，上传服务器解压后直接 `./run-wsl.sh`：

```bash
# 本地网页表单（推荐，随机端口 127.0.0.1）
node deploy/wsl-preconfig.mjs --ui

# 或命令行（密码从 stdin 传入，避免进入命令行历史）
printf '你的访问密码\n' | node deploy/wsl-preconfig.mjs \
  --pkg deploy/release/svn-git-3.4.0-wsl.tar.gz \
  --mode password --password-stdin --max 2 --read-only
```

- 输出 `<原名>-preconfig.tar.gz`：包根多 `preconfig.json`（只含共享配置，密码只存 scrypt 哈希、不含明文）。
  目标机首次启动且 `~/.config/svngit/config.json` 不存在时自动写入并生效（`password/custom/lan` 模式会监听 `0.0.0.0`）；
  **已有配置不覆盖**（避免冲掉已有凭据/设置）。
- 同时输出 `apply-share-config.sh`：给已在运行的服务器用，写入 `config.json` 的 `share` 段（保留其它字段、权限 600），
  放到部署包目录执行 `bash apply-share-config.sh --restart` 会自动关闭旧服务并 `./run-wsl.sh` 重启。
- 访问模式：`lan` 局域网 / `custom` 自定义 IP（需 `--allow` 白名单）/ `password` 密码访问（任意 IP + 访问密码，本机免密）；
  密码在 `lan/custom` 模式也可叠加。共享为 HTTP 明文，公网使用建议配合 VPN/HTTPS，远程权限默认只读。
- **SSH 直接部署**（`--ui` 第 3 块或 CLI，需本机有 `ssh`/`scp`）：
  - 填服务器地址/端口/用户名，认证支持**私钥**（默认推荐，可填口令）或**密码**（仅本次内存使用、askpass 临时文件用后删，不回显不落日志）；
  - 「选择路径」会 SSH 连上后弹出**远程目录选择弹窗**（仿主程序「打开项目」目录浏览器：输入路径回车/上级/文件夹网格/「选择此目录」，横幅提示目录是否带 `run-wsl.sh`）；
  - 「部署到服务器」先调用只读探测给出**部署预览**（目标路径、现有版本目录是否会被备份、当前运行服务、将执行的步骤、访问设置、警告），确认后才真正部署：
    - `package`：上传预配置包 → 远程备份同名旧目录 → 解压 → 停旧服务 → `./run-wsl.sh` → 验证 `/api/info` 与 `/api/share`（已有 `config.json` 不覆盖，仅首次启动的新机器应用 preconfig）；
    - `upgrade`：仅更新包并重启——上传原始包（不注入 `preconfig.json`、不改 `config.json`）→ 远程备份同名旧目录 → 解压 → 停旧服务 → `./run-wsl.sh` → 验证；已有部署升级推荐用这个；
    - `apply`：上传 `apply-share-config.sh` → 远程 `--restart` → 验证（不换包）。
    - 三种方式远程重启都带 `SVNGIT_NO_BROWSER=1 ./run-wsl.sh --no-browser`（并 `unset WSL_DISTRO_NAME` 兼容旧包），**不会在服务器上弹出浏览器**。
  - CLI：`--ssh-host <host> [--ssh-port 22] --ssh-user <user> (--ssh-key <path> | --ssh-password-stdin) [--remote-dir ~/svn-git-wsl] [--deploy-mode package|upgrade|apply]`；`--ssh-test` 仅测试连接并打印远程 HOME。
  - 注意：部署会重启远程 svn-git 服务（在线访问者断开）；`--ssh-password-stdin` 与 `--password-stdin` 互斥（同时需要时用私钥或 `--ui`）；目标机需 `tar`、`curl`、`node`（或内置 Node 包）及 `git`/`svn`。

## 产物怎么用（自己拿到产物、或发给别人时看这节）

产物都是**免安装单文件**，双击即开应用窗口；在终端里运行则按下面三条规则走：

- **不带参数**（终端里）：先弹运行方式菜单 —— `1` 应用窗口 / `2` 浏览器 · 前台 / `3` 浏览器 · 后台（回车默认 `1`）
- **带 `--browser`**：跳过菜单，启动服务并打开系统浏览器（前台运行，终端被占用）
- **带 `-d`**（自动含 `--browser`）：**后台常驻** —— 命令立即返回，服务在后台运行、浏览器照常自动打开

```bash
./svn-git-1.7.2.AppImage --browser -d      # Linux：后台常驻
svn-git-1.7.2-portable.exe --browser -d    # Windows：同上（portable 包装器会原样转发参数）
```

> 双击图标没有终端，不弹菜单、直接开窗口。
> 停止方式：窗口模式关窗即退；浏览器 / 后台模式用页面右上角「退出应用」；前台浏览器模式 Ctrl+C 也行。
> 服务只监听 `127.0.0.1:23456`（被占用时自动换随机端口，以浏览器标签地址栏为准）；指定启动目录用环境变量 `SVNGIT_DIR`（Linux 直接前置，Windows CMD 里先 `set`）。

## 发版（升版本号 + 打 tag + 触发 CI）

双击 `release.bat`（Windows）/ `./deploy/release.sh`（Linux），或命令行 `node deploy/release.mjs`。交互式走完整个流程：

```
检测  工作区干净 / 当前在 main / 新版本的 tag 没被本地或远端占用
问    升哪一位（patch / minor / major，显示 1.0.0 → 1.0.1）
问    发布说明（默认取自上个 tag 以来最新一条提交的主题，进 commit 与 tag 信息）
自动  npm version → 提交 package.json / package-lock.json 并打 tag
自动  git push --follow-tags → 触发 CI
自动  轮询 GitHub API 报 CI 结果与产物清单（Ctrl+C 可退出，不影响构建）
```

非交互形态（给 GUI / CI 调用）：`node deploy/release.mjs --patch --yes`。
另有 `--minor` / `--major`、`--no-push`（只提交打 tag 不推）、`--no-watch`（不盯 CI）、`--branch <名>`（允许在非 main 分支发版）。

> **在线升级**：Release 里的 `latest.yml` / `latest-linux.yml` 是客户端「关于 → 检查更新」的依据。Windows 安装版（`-setup.exe`）和 Linux AppImage 支持全自动升级；WSL/纯 Node 包通过 `checksums.txt` 校验 tar.gz 后换目录重启，也支持在线升级（包目录及其父目录需可写）；免安装 `-portable.exe` 不能替换运行中的自身，只提供发布页入口。更新默认走 gh-proxy 加速，可在「关于」里关闭或改成自己的中转前缀。**第一个带更新代码的版本仍需用户手动装一次**，之后的版本才能在线升级。

> 脚本名是 ASCII 的 `release.mjs` 而不是 `发布.mjs`：双击入口里 `chcp 65001` 之后 cmd 按 UTF-8 解析后续行，中文文件名在 bat 里没法可靠表达。

## 前置条件

**打包机**（跑脚本这台）：

- 装了 Node（`npm` 在 PATH 里）
- 首次打包需联网装依赖；electron-builder 还会下载 nsis 等打包工具，之后走本地缓存

**目标机**（跑产物的那台）：

- **不需要装 Node / 浏览器** —— Electron 运行时已内置
- **但仍需要 `svn.exe` / `git.exe`** —— 工具本身只做图形界面，实际版本控制操作调的是系统命令行。SVN 命令行两条路：装纯命令行的 [SlikSVN](https://sliksvn.com/)（推荐，`winget install --id=Slik.Subversion -e`——工具本身就是图形界面，不需要再来个 GUI），或装 [TortoiseSVN](https://tortoisesvn.net/) 时**必须勾选 `command line client tools`**（默认不勾选）；Git 装 [Git for Windows](https://git-scm.com/)。工具内「环境检测 → 下载安装」可一键装上 SlikSVN。

**发版机**（跑 `release.bat` / `release.sh` 那台）额外需要：能 push 到 `origin`（Git 凭据已配好）。CI 是 tag 触发的，构建与上传都在 GitHub 侧完成，见 `../.github/workflows/release.yml`。

### 应用内「远程部署」（发布弹窗第 4 个 tab，仅开发机可见）
开发机运行应用（应用根有 `deploy/wsl-preconfig.mjs`）时，「发布」弹窗多一个「远程部署」tab：
选本地 `deploy/release` 的 wsl 包（或手填路径）→ 填服务器/认证/远程目录（带「选择路径」弹窗浏览远程目录）→
选部署方式（仅更新包并重启 / 上传预配置包并启动 / 仅写入共享配置并重启）→ 部署预览确认 → 实时日志。
后端 `/api/deploy/*` 动态 import 同一个 `deploy/wsl-preconfig.mjs`（与 `--ui`/CLI 共用逻辑，不另维护一套），
本机专属（远程共享访问被 403 拒绝）；普通用户的发布版不含 `deploy/` 目录，自动不显示该 tab。
