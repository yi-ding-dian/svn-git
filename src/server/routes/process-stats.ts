/** 进程排行 API：顶栏资源浮层轮询用。
 *
 *  与应用 stats 同口径（应用所在环境，Linux / WSL），**只读**：不提供结束进程能力。
 *  采样逻辑见 server/processes/sampler.ts（按需、节流，无人请求时不运行）。
 */
import { sendJson, type Ctx } from '../http/response.js';
import { sampleProcesses } from '../processes/sampler.js';

export async function handle(ctx: Ctx): Promise<boolean> {
  const { req, res, p } = ctx;
  if (p !== '/api/system/processes') return false;
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'method not allowed' });
    return true;
  }
  sendJson(res, 200, sampleProcesses());
  return true;
}
