/** 系统资源快照（GET /api/system/stats，远程访问顶栏用）。
 *
 *  口径是**应用所在环境**（Linux / WSL 虚拟机），不是宿主机：
 *  WSL2 的 CPU/内存上限由 Windows 侧 .wslconfig 决定，`os.totalmem()` 拿到的就是上限。
 *  内存优先用 /proc/meminfo 的 MemAvailable（含可回收缓存），与 `free -h` 的 available 一致；
 *  其他平台回退 os.freemem()。
 */
/** 网络速率（应用所在环境） */
export interface NetworkStats {
  /** 下载速率（接收，字节/秒） */
  rx: number;
  /** 上传速率（发送，字节/秒） */
  tx: number;
  /** 累计接收字节 */
  rxTotal: number;
  /** 累计发送字节 */
  txTotal: number;
  /** 各真实网卡的实时速率（悬停明细用） */
  interfaces: { name: string; rx: number; tx: number }[];
}

export interface SystemStats {
  /** CPU 使用率（0-100，保留一位小数） */
  cpu: number;
  /** 逻辑核心数 */
  cores: number;
  /** CPU 型号（os.cpus()[0].model，如 "Intel(R) Core(TM) i7-10700 CPU @ 2.90GHz"） */
  cpuModel: string;
  /** 内存字节数：total=当前环境分配上限，used=已用（total - available） */
  memory: { total: number; used: number; percent: number };
  /** Swap 字节数（total = 0 表示未启用 swap） */
  swap: { total: number; used: number; percent: number };
  /** 1/5/15 分钟平均负载；Windows 恒为 0，看 loadSupported */
  load: number[];
  /** 当前平台是否提供负载数据（Windows 不提供） */
  loadSupported: boolean;
  /** 系统运行秒数 */
  uptime: number;
  /** 本服务进程：运行秒数 + 常驻内存字节（排查长期运行/内存占用） */
  service: { uptime: number; rss: number };
  /** 磁盘使用（应用环境根分区/当前盘符）；平台不支持时为 null */
  disk: { path: string; total: number; used: number; available: number; percent: number } | null;
  /** 是否运行在 WSL 里（顶栏提示口径用） */
  wsl: boolean;
  /** CPU ≥ 80% 时 CPU 最高的进程（高负载横幅点名用）；正常水平或平台不支持时为 null */
  topProcess: { pid: number; name: string } | null;
  /** 网络速率；平台不支持（非 Linux）时为 null，前端不显示 */
  network: NetworkStats | null;
}
