/** 进程级资源快照（GET /api/system/processes，顶栏资源浮层用）。
 *
 *  口径与应用 stats 一致：**应用所在环境**（Linux / WSL 虚拟机），不含 SSH 远程主机。
 *  CPU 为单核百分比（100 = 占满一个核心，200 = 两个核心），与 top / htop 一致。
 */
export interface ProcessStat {
  pid: number;
  ppid: number;
  /** 进程名（/proc/<pid>/stat 的 comm） */
  name: string;
  /** 完整命令行（参数以空格拼接，超长截断）；内核线程已被过滤，不会为空 */
  command: string;
  /** CPU 使用率：单核百分比（100 = 一个核心） */
  cpu: number;
  /** 常驻内存字节数（RSS） */
  memory: number;
  /** 已运行秒数 */
  elapsed: number;
  /** 所属用户名；解析不到时为空串 */
  user: string;
  /** 工作目录；无权限读取（他人进程）时为空串 */
  cwd: string;
  /** 是否由本应用的终端面板启动（含其子进程） */
  fromTerminal: boolean;
}

export interface ProcessSnapshot {
  /** 当前平台是否支持进程级采样（Linux / WSL 为 true） */
  supported: boolean;
  /** 逻辑核心数（CPU 百分比口径提示用） */
  cores: number;
  /** 按 CPU 降序的进程列表（最多 20 个） */
  processes: ProcessStat[];
}
