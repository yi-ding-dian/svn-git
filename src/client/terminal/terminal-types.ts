/** 终端记录与输出片段类型（client/terminal 内部使用）。 */

/** 输出片段（按到达顺序）；dim = 省略提示这类辅助行 */
export type Seg = { t: 'out' | 'err'; text: string; dim?: boolean };

/** 服务端在推送上限之外单独保留的摘要 */
export interface TerminalSummary {
  key: string[];
  tail: string[];
}

/** Tab 补全浮层的候选状态（命令/子命令/路径共用） */
export interface Completion {
  items: { text: string; isDir?: boolean }[];
  idx: number;
  /** 替换边界（输入框中的字符下标） */
  start: number;
  end: number;
}

/** 一条执行记录（命令 + 它的输出） */
export interface Entry {
  cmd: string;
  /** 这条命令在哪个目录跑的（相对仓库根；'' = 仓库根）。回显时当前缀，免得记录里分不清在哪跑的 */
  dir?: string;
  stdout: string;
  stderr: string;
  ok: boolean;
  /** 补充说明：被护栏拒绝的原因 / 已中断 / 超时 */
  note?: string;
  /** 被护栏拒绝（区别于"命令本身失败"）——回显时用提示色而不是错误色 */
  rejected?: boolean;
  /** 正在执行：输出还在实时追加（结束时置回 false） */
  running?: boolean;
  /** 本条命令的总耗时（毫秒）：结束时回填，记录里显示「执行完成，耗时 m:ss」 */
  elapsedMs?: number;
  /** 执行期间用户发送给命令 stdin 的内容（管道没有 TTY 回显，这里补一条 `→ 内容`） */
  inputs?: string[];
  /** 按到达顺序的输出片段（stdout/stderr 交错）；旧记录没有，回退到 stdout/stderr */
  segments?: Seg[];
  /** 执行摘要（服务端在推送上限之外单独保留）：关键行 + 最后一段输出 */
  summary?: TerminalSummary;
  /** 完整日志文件名（/api/terminal/log?name=...） */
  logName?: string;
}
