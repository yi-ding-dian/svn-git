/** 打开外部链接：本机由应用所在机器的默认浏览器打开；远程共享访问会被服务端
 *  以「仅本机」拒绝（/api/open-url 在 LOCAL_ONLY），此时回退到访客自己的浏览器
 *  新标签页——否则远程点了没有任何反应。 */
import { post } from './api.js';

export function openExternalUrl(url: string): void {
  void post.openUrl(url).catch(() => {
    window.open(url, '_blank', 'noopener');
  });
}
