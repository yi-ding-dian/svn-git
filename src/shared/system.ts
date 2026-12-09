/** 系统资源快照（GET /api/system/stats，远程访问顶栏用）。
 *
 *  口径是**应用所在环境**（Linux / WSL 虚拟机），不是宿主机：
 *  WSL2 的 CPU/内存上限由 Windows 侧 .wslconfig 决定，`os.totalmem()` 拿到的就是上限。
 *  内存优先用 /proc/meminfo 的 MemAvailable（含可回收缓存），与 `free -h` 的 available 一致；
 *  其他平台回退 os.freemem()。
 */
export interface SystemStats {
  /** CPU 使用率（0-100，保留一位小数） */
  cpu: number;
  /** 逻辑核心数 */
  cores: number;
  /** CPU 型号（os.cpus()[0].model，如 "Intel(R) Core(TM) i7-10700 CPU @ 2.90GHz"） */
  cpuModel: string;
  /** 内存字节数：total=当前环境分配上限，used=已用（total - available） */
  memory: { total: number; used: number; percent: number };
  /** 1/5/15 分钟平均负载；Windows 恒为 0，看 loadSupported */
  load: number[];
  /** 当前平台是否提供负载数据（Windows 不提供） */
  loadSupported: boolean;
  /** 系统运行秒数 */
  uptime: number;
  /** 是否运行在 WSL 里（顶栏提示口径用） */
  wsl: boolean;
}
