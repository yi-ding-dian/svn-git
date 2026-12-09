/** 后台任务 store（模块级，业务无关）：让耗时操作**活过发起它的弹窗**——
 *  检出弹窗点「−」最小化（或关掉）后任务继续跑；顶栏指示器/任务面板订阅本 store
 *  显示进度与结果，发起方（弹窗）也按任务状态渲染自己的界面。
 *
 *  任务 = { title + run(signal) }：run 抛出（含用户取消的 ApiError cancelled）→ 任务失败/取消；
 *  正常返回 { ok, message, data } → done / error（ok=false——如检出认证失败，data 带回业务细节）。
 *  完成/失败由 App 统一通知（顶部横幅 3 秒 + 铃铛留档，见 shared/notices）；取消不通知（用户自己点的）。
 *  订阅用 useSyncExternalStore：快照是不可变数组，任何变更都换新数组引用。 */
import { useSyncExternalStore } from 'react';
import { get } from './api.js';
import type { TransferProgress } from '../../transfer-progress.js';

export interface BgTask {
  id: number;
  /** 任务类型（如 'push'）：同类型任务防重入等判断用 */
  kind?: string;
  /** 面板/指示器显示用（如「检出到本地 · ui-test1」） */
  title: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  /** 开始时间（面板按它算"已用 n 秒"） */
  startedAt: number;
  /** 结束时间（完成的任务排序靠后：新的在前） */
  endedAt?: number;
  /** 结果消息（完成横幅/铃铛通知、面板行内用；如「已检出到 /path」） */
  message?: string;
  /** run 的返回值（业务侧读——如检出响应里的 authError/repoDir） */
  data?: unknown;
  /** 实时进度（获取/检出/推拉这类会报进度的任务有：发起方每秒轮询 /api/transfer-progress
   *  塞进来，见 pollTransferProgress） */
  progress?: TaskProgress;
  /** 进度轮询的通道（= 目标目录 / 'push' / 'pull'；详情弹窗据此展示实时进度） */
  chan?: string;
}

/** 传输进度快照（字段含义见 src/transfer-progress.ts 的表头注释）。
 *  直接用服务端那份类型——两处各写一份早晚对不上 */
export type TaskProgress = TransferProgress;

export interface TaskRunResult {
  ok: boolean;
  message: string;
  data?: unknown;
}

let nextId = 1;
let tasks: BgTask[] = [];
const listeners = new Set<() => void>();
/** 取消句柄不进公开快照（快照只放可序列化状态） */
const aborts = new Map<number, AbortController>();
/** 失败后的「重试」回调（发起方给：用同一组参数再发起一次）。同样不进快照——
 *  快照要能序列化，这里放的是闭包。成功后就不再需要，失败留着直到被重试或通知被关掉。 */
const retries = new Map<number, () => void>();

function emit() {
  for (const l of listeners) l();
}

/** 启动一个后台任务，返回任务 id（发起方拿它订阅状态/取消） */
export function startTask(opts: {
  kind?: string;
  title: string;
  /** 进度通道（传了就进任务快照，详情弹窗显示实时进度；无进度的任务不传） */
  chan?: string;
  /** 失败后的重试动作：铃铛通知里的「重试」按钮调用它（通常是"用同一组参数再发起一次"）。
   *  只有能安全原样重跑的任务才传——重试由用户手动触发，不会自动重跑。 */
  retry?: () => void;
  run: (signal: AbortSignal) => Promise<TaskRunResult>;
}): number {
  const id = nextId++;
  const ac = new AbortController();
  aborts.set(id, ac);
  if (opts.retry) retries.set(id, opts.retry);
  tasks = [{ id, kind: opts.kind, title: opts.title, chan: opts.chan, status: 'running', startedAt: Date.now() }, ...tasks];
  emit();
  void opts
    .run(ac.signal)
    .then((r) => {
      if (!aborts.has(id)) return; // 已被取消收尾过（cancel 先落地）
      aborts.delete(id);
      if (r.ok) retries.delete(id); // 成功就没有"重试"可言了
      patch(id, { status: r.ok ? 'done' : 'error', message: r.message, data: r.data, endedAt: Date.now() });
    })
    .catch((e: unknown) => {
      if (!aborts.has(id)) return;
      aborts.delete(id);
      const err = e as Error & { cancelled?: boolean };
      if (err.cancelled) retries.delete(id); // 用户自己取消的，不提供重试
      // 已取消（用户点了取消——ApiError.cancelled）
      patch(id, { status: err.cancelled ? 'cancelled' : 'error', message: err.message, endedAt: Date.now() });
    });
  return id;
}

/** 由调用方控制收尾的后台任务句柄（终端命令这类流式任务用） */
export interface ExternalTaskHandle {
  id: number;
  /** 完成/失败收尾；任务已被取消时忽略（不覆盖 cancelled） */
  finish: (r: TaskRunResult) => void;
}

/** 启动一个**外部收尾**的后台任务：适合"已经开始、由调用方决定何时结束"的流式工作。
 *  - 任务立即以 running 出现在顶栏/面板；
 *  - 面板点「取消」→ signal abort → onCancel 回调（调用方据此中断实际工作）；
 *  - 调用方在结束时调 finish；取消后 finish 被忽略。 */
export function startExternalTask(opts: {
  kind?: string;
  title: string;
  /** 任务面板取消时执行（中断实际工作，如 abort 终端的 fetch） */
  onCancel?: () => void;
}): ExternalTaskHandle {
  const id = nextId++;
  const ac = new AbortController();
  aborts.set(id, ac);
  tasks = [{ id, kind: opts.kind, title: opts.title, status: 'running', startedAt: Date.now() }, ...tasks];
  emit();
  if (opts.onCancel) ac.signal.addEventListener('abort', opts.onCancel, { once: true });
  return {
    id,
    finish: (r) => {
      if (!aborts.has(id)) return; // 已取消收尾
      aborts.delete(id);
      patch(id, { status: r.ok ? 'done' : 'error', message: r.message, data: r.data, endedAt: Date.now() });
    },
  };
}

/** 这个任务能不能重试：发起方传了 retry，且同类型任务没在跑（防叠任务） */
export function canRetryTask(id: number): boolean {
  if (!retries.has(id)) return false;
  const tk = tasks.find((x) => x.id === id);
  return !(tk?.kind && hasRunningTask(tk.kind));
}

/** 重试一个失败的任务：执行发起方给的"同参数再跑一次"。返回是否真的发起了
 *  （任务太旧没有重试动作 / 同类任务在跑 → false）。发起后旧任务的重试动作即失效——
 *  新任务若再失败，会有它自己的通知和重试。 */
export function retryTask(id: number): boolean {
  if (!canRetryTask(id)) return false;
  const run = retries.get(id)!;
  retries.delete(id);
  run();
  return true;
}

/** 取消进行中的任务（abort 请求/子进程；任务状态由 run 的收尾落到 cancelled） */
export function cancelTask(id: number): void {
  const ac = aborts.get(id);
  if (!ac) return;
  aborts.delete(id);
  retries.delete(id);
  ac.abort();
  patch(id, { status: 'cancelled', message: undefined, endedAt: Date.now() });
}

/** 是否有同类型的进行中任务（发起前防重入）。
 *  **直接读模块级快照**——startTask 同步更新 store，这里立即可见；
 *  若改读组件里的 useTasks 快照（React 渲染时才更新），大目录（数万文件行）下
 *  重渲染可能滞后几百毫秒，快速连点会漏判、叠起两个任务。 */
export function hasRunningTask(kind: string): boolean {
  return tasks.some((t) => t.kind === kind && t.status === 'running');
}

/** 更新任务进度（轮询拿到就往这儿塞）。任务已结束的一律忽略——进度属于"进行中"的东西，
 *  结束后还挂着只会让面板显示一条对不上的进度条 */
export function setTaskProgress(id: number, p: TaskProgress | null): void {
  const t = tasks.find((x) => x.id === id);
  if (!t || t.status !== 'running') return;
  patch(id, { progress: p ?? undefined });
}

/** 给任务挂上"传输进度"轮询（每秒问一次 /api/transfer-progress；本地回环，代价可忽略）。
 *  返回停止函数——发起方在任务收尾时（run 的 finally）调它，否则任务完了还在轮。
 *  获取 / 检出 / 推送 / 拉取共用（SVN 检出的进度由后端周期扫盘上报，见 progressReport）。 */
export function pollTransferProgress(id: number, chan: string): () => void {
  const timer = setInterval(() => {
    void get
      .transferProgress(chan)
      .then((r) => {
        if (r.ok) {
          setTaskProgress(id, {
            phase: r.phase!,
            bytes: r.bytes ?? 0,
            speed: r.speed ?? 0,
            total: r.total ?? 0,
            files: r.files,
            steps: r.steps,
            currentStep: r.currentStep,
            objectsDone: r.objectsDone,
            objectsTotal: r.objectsTotal,
            manifest: r.manifest,
          });
          return;
        }
        // 服务端没有传输进度（SVN 检出未上报 / 已收尾）：**保留已设置的阶段文案**，
        // 否则预检阶段的「正在验证账号与权限」会被每秒清空，面板只剩「总耗时」（用户实报）
        const cur = tasks.find((x) => x.id === id)?.progress;
        if (!cur?.steps) setTaskProgress(id, null);
      })
      .catch(() => {
        /* 轮询失败不打扰：面板退化成只有标题与已用秒数 */
      });
  }, 1000);
  return () => clearInterval(timer);
}

/** 阶段进度定格为「全部完成」：任务收尾时轮询已停，否则详情里最后一步会一直显示进行中 */
export function completeTaskSteps(id: number): void {
  const task = tasks.find((x) => x.id === id);
  const p = task?.progress;
  if (!p?.steps) return;
  patch(id, { progress: { ...p, currentStep: p.steps.length } });
}

/** 从面板移除一条记录（进行中的不允许移除——需先取消） */
export function removeTask(id: number): void {
  const t = tasks.find((x) => x.id === id);
  if (!t || t.status === 'running') return;
  tasks = tasks.filter((x) => x.id !== id);
  emit();
}

function patch(id: number, p: Partial<BgTask>) {
  tasks = tasks.map((t) => (t.id === id ? { ...t, ...p } : t));
  emit();
}

/** 订阅全部任务（Header 指示器/面板、CheckoutDialog 等）：变更返回新数组 */
export function useTasks(): BgTask[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => tasks
  );
}
