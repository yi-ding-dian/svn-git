/** 在 worker 线程解析 svn status XML。每次创建一个 worker，解析完即退出；
 *  worker 启动开销几十毫秒，远小于大 XML 同步解析阻塞主线程的代价。 */
import { Worker } from 'node:worker_threads';
import type { FileStatus } from './types.js';

export function parseStatusInWorker(xmlText: string, root: string): Promise<FileStatus[]> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./status-parse-worker.js', import.meta.url));
    } catch (e) {
      reject(e as Error);
      return;
    }
    const cleanup = () => {
      worker.removeAllListeners();
      worker.terminate().catch(() => {});
    };
    worker.once('message', (msg: { ok: boolean; items?: FileStatus[]; error?: string }) => {
      cleanup();
      if (msg.ok && msg.items) resolve(msg.items);
      else reject(new Error(msg.error ?? 'status parse failed'));
    });
    worker.once('error', (e) => {
      cleanup();
      reject(e);
    });
    worker.postMessage({ xml: xmlText, root });
  });
}
