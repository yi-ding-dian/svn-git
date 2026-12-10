/** svn status --xml 解析 worker：完整扫描的大输出在这里解析，服务端主线程保持可响应。 */
import { parentPort } from 'node:worker_threads';
import { parseStatusXml } from './status-parse.js';

parentPort?.on('message', (msg: { xml: string; root: string }) => {
  try {
    parentPort!.postMessage({ ok: true, items: parseStatusXml(msg.xml, msg.root) });
  } catch (e) {
    parentPort!.postMessage({ ok: false, error: (e as Error).message });
  }
});
