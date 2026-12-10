/** Web SSH 终端相关 API（连接信息）。 */
import { api } from './core.js';
import type { SshTargetInfo } from '../../../shared/ssh.js';

export const getSsh = {
  /** SSH 连接信息：主机（固定本机）、端口、默认用户名 */
  sshInfo: () => api<SshTargetInfo>('/api/ssh/info'),
};
