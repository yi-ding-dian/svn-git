/** 本机 SSH 服务可用性：右键「SSH 终端（完整交互）」只在服务端探测到本机有 sshd 时才显示。
 *
 *  Windows 默认不装 SSH 服务端，那个入口点了必然 ECONNREFUSED —— 留着只是让人误点。
 *  探测在服务端做（TCP connect 127.0.0.1:SSH_PORT，缓存 30 秒，见 server/ssh/index.ts），
 *  这里只在挂载时、以及页面重新可见时取一次：不轮询，也不阻塞首屏。
 *  刚装好 sshd 的用户切回页面就能看到入口，不用刷新。 */
import { useEffect, useState } from 'react';
import { get } from '../shared/api.js';

export function useSshAvailable(): boolean {
  // 未探测完 / 请求失败时按"不可用"处理：入口晚出现可以接受，出现了点不开更糟
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    let alive = true;
    const fetchOnce = async (): Promise<void> => {
      try {
        const info = await get.sshInfo();
        if (alive) setAvailable(info.available === true);
      } catch {
        /* 服务重启 / 网络抖动：保持上次结果 */
      }
    };
    void fetchOnce();
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') void fetchOnce();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  return available;
}
