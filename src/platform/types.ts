/** 平台接口与公共类型（系统集成：打开方式/图标/文件管理/浏览器/环境安装） */

/** 一个“可用来打开文件”的程序 */
export interface OpenWithApp {
  name: string;
  exec: string;
  icon: string;
  /** 是系统默认浏览器（前端已有「用默认浏览器打开」固定项，列表里过滤它避免重复） */
  isDefaultBrowser?: boolean;
}

export type InstallTool = 'svn' | 'git' | 'both';

/** 图标查询结果：图片字节 + 对应的 Content-Type */
export interface IconData {
  data: Buffer;
  contentType: string;
}

/** 启动结果：ok=true 时 message 为成功文案；失败时 message 为错误说明 */
export interface LaunchResult {
  ok: boolean;
  message: string;
}

/**
 * 平台抽象：调用方只依赖此接口，由 src/platform/index.ts 按 process.platform 组装
 * win32(Windows) 与 linux(Linux) 两套实现；不接触任何 process.platform 判断。
 */
export interface Platform {
  /** 当前是否 Windows（App 外壳一些平台专属开关也用它） */
  readonly isWindows: boolean;
  /** PATH 里找不到 svn 时的常见安装路径兜底（Windows: SlikSVN / TortoiseSVN 的 bin；Linux: 空）。
   *  装完 svn 后系统 PATH 不会刷新到已运行的进程，靠这个让「装完刷新页面即用」成立 */
  readonly svnFallbacks: string[];
  /** Windows 的「选择其他应用…」哨兵命令；非 Windows 为 null */
  readonly chooseOpenCmd: string | null;
  /** 按扩展名 + 可用 MIME 枚举该平台的可选打开方式程序 */
  listOpenWithApps(ext: string, mimes: Set<string>): OpenWithApp[];
  /** 用系统默认程序打开文件；rel 仅用于生成成功文案 */
  openDefault(abs: string, rel: string): Promise<LaunchResult>;
  /** 用指定程序打开文件：exec 为空=默认，'__CHOOSE__'=系统「打开方式」选择器(仅 Windows) */
  openWithApp(abs: string, exec: string, rel: string): Promise<LaunchResult>;
  /** 用系统默认浏览器打开本地文件（html/svg/txt 等）；rel 仅用于生成成功文案 */
  openInBrowser(abs: string, rel: string): Promise<LaunchResult>;
  /** 在系统终端窗口里运行脚本（.bat/.cmd → cmd 窗口；.sh → Git Bash / 终端模拟器）；rel 仅用于成功文案 */
  runScript(abs: string, rel: string): Promise<LaunchResult>;
  /** 直接运行可执行文件（Linux：.AppImage，缺执行位自动补上；Windows：.exe/.msi/.bat/.cmd）；rel 仅用于成功文案 */
  runExecutable(abs: string, rel: string): Promise<LaunchResult>;
  /** 按图标 key 返回图标图片（win 提取 .exe 嵌入图标；linux 查主题图标目录），无则 null */
  resolveAppIcon(key: string): IconData | null;
  /** 在系统文件管理器中定位文件 / 打开其所在文件夹 */
  revealPath(abs: string): Promise<void>;
  /** 在系统终端窗口中打开指定目录（Windows: Windows Terminal，缺失时回退 cmd；Linux: 终端模拟器） */
  openTerminal(abs: string): Promise<LaunchResult>;
  /** 移到系统回收站（可从回收站恢复）。失败时 throw——调用方回退直接删除。
   *  Linux: gio trash → trash-put；Windows: PowerShell 的 SendToRecycleBin */
  trashPath(abs: string): Promise<void>;
  /** 用系统默认浏览器打开 URL */
  openUrl(url: string): void;
  /** 列出系统可用字体 family（Linux: fc-list；Windows: 注册表 Fonts 键），供字体设置"不存在不给选" */
  listFontFamilies(): string[];
  /** 安装/卸载到系统应用菜单（Linux 专属：生成 .desktop + 图标；win32 用安装包快捷方式，返回不支持） */
  installAppMenu(exePath: string): LaunchResult;
  uninstallAppMenu(): LaunchResult;
  /** 环境安装引导/自动安装（流式 SSE；调用方已设好 SSE 头，send 写事件、done 结束响应） */
  /** 环境安装：流式把日志/进度发回前端（Windows：自下载+镜像测速；Linux：发行版包管理器）。
   *  signal 在用户取消/关闭弹窗时触发（中断下载与安装进程）。 */
  envInstall(
    tool: InstallTool,
    send: (data: Record<string, unknown>) => void,
    done: () => void,
    signal?: AbortSignal,
  ): Promise<void>;
  /** 占住本机某端口的进程号（只认 LISTENING；查不到返回空数组）。**只读**，不动任何东西 */
  portOwnerPids(port: number): Promise<number[]>;
  /** 关掉这些进程（Windows 连子进程）。
   *  ⚠ 调用方**必须先确认**它们确实是本工具的旧实例（端口探测），绝不能拿着端口就杀 */
  killProcesses(pids: number[]): Promise<void>;
}
