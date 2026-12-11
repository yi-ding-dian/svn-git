/** Web SSH 终端协议（前端 / 后端共用）。
 *
 *  连接目标固定为应用所在服务器的本机 SSH（127.0.0.1），避免变成任意主机的代理；
 *  用户名/密码由使用者在弹窗里输入，密码只在内存/本次 WebSocket 里使用，不落盘。
 *  终端数据走 base64，避免二进制/UTF-8 在 JSON 里被破坏。
 */

export interface SshTargetInfo {
  /** 固定 127.0.0.1（应用所在服务器） */
  host: string;
  port: number;
  /** 默认用户名（服务器当前系统用户） */
  username: string;
  /** 本机该端口上是否真的有 SSH 服务在听（服务端 TCP 探测）。
   *  前端据此决定要不要显示「SSH 终端」入口——Windows 默认不装 sshd，入口点了必然 ECONNREFUSED。 */
  available: boolean;
}

export type SshClientMessage =
  | {
      type: 'connect';
      username: string;
      password: string;
      cols: number;
      rows: number;
      /** 连接后自动 cd 到的绝对路径（右键所在目录） */
      dir?: string;
    }
  | { type: 'input'; data: string }
  | { type: 'resize'; cols: number; rows: number }
  | { type: 'close' };

export type SshServerMessage =
  | { type: 'ready' }
  | { type: 'data'; data: string }
  | { type: 'error'; message: string }
  | { type: 'closed' };
