/** 文件搬运：把文件/目录弄进当前仓库（拖入上传 + 剪贴板复制剪切粘贴）。
 *
 *  两件事共用同一套「冲突预检 → 问策略 → 逐个执行」流程（覆盖 / 改名 / 跳过），
 *  所以放在一个模块里：策略语义天然一致，弹窗也只有一个（UploadConflictModal）。
 *  拆成两个文件会让「冲突怎么处理」有两份实现，早晚走样。
 *
 *  - 拖入上传：浏览器拖入只给 File 对象，拿不到原始绝对路径（Chrome 早已移除 File.path；
 *    Electron 的 webUtils.getPathForFile 只在打包版可用）→ 读取内容走 /api/upload 流式落盘。
 *    打包版能拿到路径时走 /api/copy-into 快路径（零拷贝、整树、保留权限位）。
 *  - 剪贴板：仓库内搬运。**移动一律走 svn move / git mv** —— 让用户去系统文件管理器拖，
 *    工作副本会变成「原路径 missing + 新路径 unversioned」的脏状态，还得手动收拾，重命名历史也断了。
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { post, uploadFile } from '../shared/api.js';
import { mergeSameNamePaths } from './drop-paths.js';
import { absPath } from '../shared/utils.js';

// ============================ 拖入上传 ============================

export interface DropItem {
  file: File;
  /** 相对目标目录的路径（含子目录），直接作为 path 传给上传/复制接口 */
  path: string;
  /** 源文件在磁盘上的绝对路径（仅 Electron 打包版有）：有它就走复制快路径，不经 HTTP 传内容 */
  srcPath?: string;
}

export type ConflictMode = 'overwrite' | 'rename' | 'skip';

/** 冲突弹窗的选择：整批策略 + **逐个指定的新名字**（用户在弹窗里直接改的那种）。
 *  改名不用后端支持——上传/复制的目标名字本来就是请求参数里的相对路径。 */
export interface ConflictChoice {
  mode: ConflictMode;
  /** 原名 → 用户改后的新名（只含被改过的项）；mode='rename' 时生效 */
  renames?: Record<string, string>;
}

/** readEntries 一次最多返回 100 条：必须循环读到空，否则大目录会漏文件 */
function readAllEntries(reader: FileSystemDirectoryReader): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => {
    const acc: FileSystemEntry[] = [];
    const step = () =>
      reader.readEntries((batch) => {
        if (batch.length === 0) resolve(acc);
        else {
          acc.push(...batch);
          step();
        }
      }, reject);
    step();
  });
}

async function walk(entry: FileSystemEntry, prefix: string, out: DropItem[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
    out.push({ file, path: prefix + entry.name });
    return;
  }
  if (entry.isDirectory) {
    const entries = await readAllEntries((entry as FileSystemDirectoryEntry).createReader());
    for (const e of entries) await walk(e, `${prefix}${entry.name}/`, out);
  }
}

/** 收集拖入的条目。
 *  打包版：顶层条目都能拿到绝对路径 → 只收顶层、目录不展开，交给后端整树复制
 *  （几百个文件也只有一个请求）；浏览器版拿不到路径，必须递归读出每个文件内容走上传。 */
async function collectItems(dt: DataTransfer): Promise<DropItem[]> {
  const getPath = pathGetter();
  if (getPath) {
    const tops: DropItem[] = [];
    for (const f of Array.from(dt.files)) {
      const p = getPath(f);
      if (p) tops.push({ file: f, path: f.name, srcPath: p });
    }
    if (tops.length > 0 && tops.length === dt.files.length) return tops; // 全都拿到路径才走快路径
  }
  const entries: FileSystemEntry[] = [];
  for (const it of dt.items ? Array.from(dt.items) : []) {
    if (it.kind !== 'file') continue;
    const e = it.webkitGetAsEntry?.();
    if (e) entries.push(e);
  }
  const out: DropItem[] = [];
  if (entries.length > 0) {
    for (const e of entries) await walk(e, '', out);
    return out;
  }
  for (const f of Array.from(dt.files)) out.push({ file: f, path: f.name }); // Firefox 等：拿不到目录，只能传扁平文件
  return out;
}

const hasFiles = (dt: DataTransfer | null): boolean => !!dt && Array.from(dt.types).includes('Files');

/** Electron 打包版的「按 File 取绝对路径」能力（preload 注入）；浏览器版没有 → undefined */
function pathGetter(): ((f: File) => string | null) | undefined {
  const el = window as unknown as { svngit?: { getPathForFile: (f: File) => string | null } };
  return el.svngit?.getPathForFile;
}

export function useDropUpload(opts: {
  /** 当前浏览的相对目录（'' = 仓库根）：拖到文件区的落点 */
  dir: string;
  /** 有冲突时问用户选策略（可顺带逐个改名）；返回 null = 取消整批 */
  askConflict: (conflicts: string[]) => Promise<ConflictChoice | null>;
  /** 一批传完回调：成功数 + 失败清单 + 成功落盘的「相对仓库根路径」（调用方据此刷新列表、选中并定位）。
   *  canceled = 用户点了取消（已完成的保留，后续未传）。 */
  onDone: (okCount: number, failed: string[], saved: string[], canceled?: boolean) => void;
  /** 远程共享只读：外部文件拖入直接拒绝（后端也会 403，这里提前给明确提示，别让人拖进来看一堆失败） */
  readOnly?: boolean;
  /** 只读时松手提示（由调用方给 toast 文案） */
  onBlocked?: () => void;
  /** 项目内拖拽落到目录上时调用（`null` = 没落在任何目录上，松开等于取消）。
   *  拖的是哪些条目由调用方自己记着——拖拽期间浏览器的安全限制读不到 dataTransfer 的内容。 */
  onMoveDrop?: (destDir: string | null) => void;
  /** 打包版原生拖出（Electron startDrag）正在拖回本窗口：dataTransfer 是 Files 类型、
   *  没有 MOVE_MIME，但语义仍是项目内移动（不是外部文件复制） */
  isNativeDragActive?: () => boolean;
}) {
  const { dir, askConflict, onDone, readOnly, onBlocked, onMoveDrop, isNativeDragActive } = opts;
  const [dragging, setDragging] = useState(false); // 外部文件悬停中（显示"松开即复制到…"横幅）
  const [hoverDir, setHoverDir] = useState<string | null>(null);
  /** 上传进度：done/total 是文件个数；name/size 是当前文件；pct 是**当前文件**的字节百分比
   *  （仅浏览器上传有，copy-into 快路径没有） */
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
    /** 当前文件相对目标目录的路径 */
    name: string;
    /** 当前文件字节数（目录拖入时可能拿不到，为 0 → 不显示大小） */
    size: number;
    /** 当前文件百分比（仅浏览器上传有） */
    pct?: number;
    /** 当前上传速度（字节/秒，平滑后；仅浏览器上传有） */
    speed?: number;
  } | null>(null);
  const busy = useRef(false);
  /** 当前批次的上传取消句柄（进度横幅的「取消」按钮触发） */
  const cancelRef = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    cancelRef.current?.abort();
  }, []);

  // 拦住浏览器默认的「拖入即用文件替换当前页面」——拖到文件区以外也不该把界面冲掉。
  // 这里只阻止默认行为、不接管投放，真正接受文件的仍只有文件区。
  useEffect(() => {
    const stop = (e: DragEvent) => e.preventDefault();
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => {
      window.removeEventListener('dragover', stop);
      window.removeEventListener('drop', stop);
    };
  }, []);

  const run = useCallback(
    async (items: DropItem[], targetDir: string) => {
      if (items.length === 0) return;
      if (busy.current) return; // 上一批还在传：忽略重复拖放
      busy.current = true;
      const ac = new AbortController();
      cancelRef.current = ac;
      try {
        // 同名文件夹合并：拖入的文件夹和当前目录同名时，内容直接落进当前目录（不再套 X/X）
        const effective = mergeSameNamePaths(items, targetDir);
        // 先探路：把冲突挑出来问用户，避免内容白传一遍
        const { conflicts } = await post.uploadCheck(targetDir, effective.map((i) => i.path));
        let choice: ConflictChoice = { mode: 'overwrite' }; // 无冲突时 mode 不生效（目标不存在，走不到冲突分支）
        if (conflicts.length > 0) {
          const chosen = await askConflict(conflicts);
          if (!chosen) return; // 用户取消整批
          choice = chosen;
        }
        const failed: string[] = [];
        const saved: string[] = []; // 成功落盘的相对仓库根路径（savedAs），供调用方选中定位
        let okCount = 0;
        let canceled = false;
        setProgress({ done: 0, total: effective.length, name: '', size: 0 });
        // 逐个传：单个失败不中断整批，最后汇总（回滚已传文件反而更让人意外）。
        // 用户点「取消」：中断当前文件并停止后续，**已完成的保留**（与失败不中断同一语义）。
        for (let i = 0; i < effective.length; i++) {
          if (ac.signal.aborted) {
            canceled = true;
            break;
          }
          const it = effective[i]!;
          // 用户在弹窗里给这一项改了名字 → 按新名字落盘（改名即改请求里的相对路径）
          const rel = choice.renames?.[it.path] ?? it.path;
          // 进度横幅一进入这个文件就带上名字/大小（字节百分比由 XHR 回调补）；
          // 目录拖入时 File.size 可能为 0 → 界面不显示大小
          setProgress({ done: i, total: effective.length, name: rel, size: it.file.size });
          // 当前文件的字节进度（仅浏览器上传有；copy-into 快路径没有）。
          // **按时间节流（≥200ms），不按百分比**：大文件 1% 可能要好几秒，期间速度会僵住不动。
          // 速度取两次采样的差值（≥300ms 一次）再做 EMA 平滑——直接算瞬时值会抖得看不清。
          let lastLoaded = 0;
          let lastTime = 0;
          let emaSpeed = 0;
          let lastRender = 0;
          const onProg = (loaded: number, totalBytes: number) => {
            const now = performance.now();
            if (lastTime === 0) {
              lastTime = now;
              lastLoaded = loaded;
            }
            const dt = now - lastTime;
            if (dt >= 300 && loaded > lastLoaded) {
              const inst = ((loaded - lastLoaded) * 1000) / dt;
              emaSpeed = emaSpeed > 0 ? emaSpeed * 0.7 + inst * 0.3 : inst;
              lastTime = now;
              lastLoaded = loaded;
            }
            // 最后一帧（100%）总是渲染，其余按 200ms 节流
            if (now - lastRender < 200 && loaded < totalBytes) return;
            lastRender = now;
            const pct = totalBytes > 0 ? Math.min(100, Math.floor((loaded / totalBytes) * 100)) : 0;
            setProgress({
              done: i,
              total: effective.length,
              name: rel,
              size: totalBytes,
              pct,
              speed: emaSpeed > 0 ? Math.round(emaSpeed) : undefined,
            });
          };
          try {
            // 有源路径（打包版）就走复制：不传内容，顺带保留权限位与时间戳
            const r = it.srcPath
              ? await post.copyInto(targetDir, it.srcPath, rel, choice.mode, ac.signal)
              : await uploadFile(targetDir, rel, it.file, choice.mode, onProg, ac.signal);
            if (r.ok) {
              okCount++;
              if (r.savedAs) saved.push(r.savedAs); // rename/skip 模式下是最终落点，不是拖入时的名字
            } else failed.push(`${it.path}${r.error ? `：${r.error}` : ''}`);
          } catch (e) {
            if (ac.signal.aborted || (e as Error).name === 'AbortError') {
              canceled = true;
              break;
            }
            failed.push(`${it.path}：${(e as Error).message}`);
          }
          setProgress({ done: i + 1, total: effective.length, name: rel, size: it.file.size });
        }
        onDone(okCount, failed, saved, canceled);
      } catch (e) {
        // 预检失败：{msg}
        onDone(0, [t('fs.drop.precheckFailed', { msg: (e as Error).message })], []);
      } finally {
        cancelRef.current = null;
        setProgress(null);
        busy.current = false;
      }
    },
    [askConflict, onDone],
  );

  /** 从事件目标向上找最近的文件夹投放点：行/格子带 data-dir-rel。
   *  走事件委托而不是给每个行挂 handler——三种视图（网格/列表/树）共用一份拖放逻辑。 */
  const dirTargetOf = (e: React.DragEvent): string | null => {
    const el = (e.target as HTMLElement | null)?.closest?.('[data-dir-rel]') as HTMLElement | null;
    return el?.dataset.dirRel ?? null;
  };

  /** 文件区容器拖放属性：落在文件夹行/格子上 → 放进该文件夹；否则 → 当前浏览目录。
   *  同一套落点判定同时服务两种拖放：**外部文件拖入**（复制进来）与**项目内拖拽**（移动过去），
   *  用 MIME 标记区分——外部拖的是 'Files'，内部拖的是 MOVE_MIME。 */
  const fileAreaProps = {
    onDragOver: (e: React.DragEvent) => {
      const internal = isInternalDrag(e.dataTransfer) || Boolean(isNativeDragActive?.());
      if (!internal && !hasFiles(e.dataTransfer)) return;
      // 远程只读共享：外部文件不接。仍 preventDefault 让自己成为投放目标——
      // 松手时要能收到 drop、给一句明确原因；光标显示禁止，且**不弹**"松开即复制"横幅（那个横幅意味着可以复制）
      if (!internal && readOnly) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'none';
        setHoverDir(null);
        setDragging(false);
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = internal ? 'move' : 'copy';
      const target = dirTargetOf(e);
      setHoverDir(target);
      // 内部拖拽不弹"松开即复制到…"横幅：落点已由目标行高亮表达，再说一句反而吵
      if (!internal) setDragging(target === null); // 悬在文件夹上时由该行高亮，容器不再描边
    },
    onDragLeave: (e: React.DragEvent) => {
      // 在子元素之间移动也会触发 dragleave：仍停在容器内就不取消高亮
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      setDragging(false);
      setHoverDir(null);
    },
    onDrop: (e: React.DragEvent) => {
      const internal = isInternalDrag(e.dataTransfer) || Boolean(isNativeDragActive?.());
      if (!internal && !hasFiles(e.dataTransfer)) return;
      e.preventDefault();
      const target = dirTargetOf(e);
      setDragging(false);
      setHoverDir(null);
      // 共享只读：拖进来就明确告诉为什么不行，别静默吞掉（后端同样会 403，这里提前说清）
      if (!internal && readOnly) {
        onBlocked?.();
        return;
      }
      if (internal) {
        // 内部拖拽**只有落在目录上才生效**：落空白处/文件行上不猜意图，交给调用方给个说法
        onMoveDrop?.(target);
        return;
      }
      void collectItems(e.dataTransfer).then((items) => run(items, target ?? dir));
    },
  };

  return { dragging, hoverDir, progress, fileAreaProps, cancel };
}

// ======================= 剪贴板（复制 / 剪切 / 粘贴） =======================

export interface ClipItem {
  /** 相对仓库根 */
  rel: string;
  name: string;
  isDir: boolean;
  /** 状态码：? / I 是未版本化（移动走 fs-move），其余已纳入版本控制（走 move） */
  code: string;
}

export interface Clip {
  mode: 'copy' | 'cut';
  items: ClipItem[];
  /** 入剪贴板时的仓库根：跨项目粘贴时用它拼源文件绝对路径（和当前项目根不同即跨项目） */
  repoRoot: string;
}

/** 应用内文件剪贴板：放模块级而不是 FsView 组件 state ——
 *  切换项目时 FsView 会按 `repo.root` 重新挂载（app.tsx 的 key），组件内 state 会丢，
 *  导致在项目 A 复制后切到项目 B 就粘贴不了（跨项目粘贴依赖它跨重挂载保留）。
 *  仅当前页面生命周期内有效（刷新丢失）；「取消复制 / 剪切」或跨项目剪切粘贴完成后清空。 */
let sharedClip: Clip | null = null;

/** 未版本化条目（版本库不认识它，只能纯文件系统搬） */
const isUnversioned = (code: string): boolean => code === '?' || code === 'I';

/** 应用内拖拽移动的 MIME 标记：用来和「外部文件拖入」（types 里是 'Files'）区分开。
 *  值本身在 dragover 阶段读不到（浏览器安全限制），只用它的**存在**做类型判断。 */
export const MOVE_MIME = 'application/x-svngit-move';

/** 这次拖放是「项目内的条目移动」吗（与外部文件拖入二选一） */
export const isInternalDrag = (dt: DataTransfer | null): boolean => !!dt && Array.from(dt.types).includes(MOVE_MIME);

/** moveItemsTo 的结果：ok=搬完了；noop=条目本来就在目标目录；blocked=有冲突/失败，什么都没动 */
export type MoveOutcome = 'ok' | 'noop' | 'blocked';

/**
 * 把条目移动到目标目录 —— **剪贴板剪切粘贴与应用内拖拽共用这一套规则**：
 *  - 版本化条目走 svn move / git mv（**保留文件历史**，不是"删了再添"）
 *  - 未版本化（? / I）版本库本来就不认识它，只能纯磁盘移动
 *  - 目标已存在同名 → 一律拒绝并说明：svn move 到已存在的路径本就失败，也不该替用户覆盖
 */
export async function moveItemsTo(
  items: ClipItem[],
  dest: string,
  onToast: (m: string, err?: boolean) => void,
  /** 文件夹项目（无版本控制）：全部走纯磁盘移动（DIR 项目条目 code 为空串） */
  dirProject = false,
): Promise<MoveOutcome> {
  const toRel = (name: string): string => (dest ? `${dest}/${name}` : name);
  // 已经在目标目录里的（如全选后原地粘贴/拖回原处）：不算失败，但也无事可做
  const moving = items.filter((i) => toRel(i.name) !== i.rel);
  if (moving.length === 0) {
    // 这些条目已经在目标目录里了
    onToast(t('fs.move.alreadyThere'));
    return 'noop';
  }
  const { conflicts } = await post.uploadCheck(dest, moving.map((i) => i.name));
  if (conflicts.length > 0) {
    //  等
    const list = conflicts.slice(0, 3).join(t('common.listSep')) + (conflicts.length > 3 ? t('fs.andMore') : '');
    // 目标已存在同名：{list}，请先改名或删除后再移动
    onToast(t('fs.move.exists', { list }), true);
    return 'blocked';
  }
  const failed: string[] = [];
  let ok = 0;
  for (const it of moving) {
    try {
      // 未版本化条目版本库不认识，只能纯文件系统搬（与「重命名」的分流规则一致）；
      // 文件夹项目没有版本库，全部走磁盘移动
      const r = dirProject || isUnversioned(it.code)
        ? await post.fsMove(it.rel, toRel(it.name))
        : await post.move(it.rel, toRel(it.name));
      if (r.ok) ok++;
      else failed.push(`${it.name}${r.message ? `：${r.message}` : ''}`);
    } catch (e) {
      failed.push(`${it.name}：${(e as Error).message}`);
    }
  }
  onToast(
    failed.length === 0
      // 已移动 {n} 项到 {dest} / 仓库根目录
      ? t('fs.move.moved', { n: ok, dest: dest || t('fs.repoRootDir') })
      // 移动完成 {ok} 项，失败 {n} 项：{list}
      : t('fs.move.movedFailed', { ok, n: failed.length, list: failed.slice(0, 2).join(t('common.listSepSemi')) }),
    failed.length > 0,
  );
  return failed.length > 0 ? 'blocked' : 'ok';
}

export function useCopyPaste(opts: {
  /** 当前浏览的相对目录（'' = 仓库根）：Ctrl+V / 空白处「粘贴」的落点 */
  dir: string;
  /** 仓库根绝对路径（/api/copy-into 要源文件的绝对路径） */
  repoRoot: string;
  /** 仓库类型：文件夹项目（dir）剪贴板搬运全部走磁盘移动 */
  repoType: 'svn' | 'git' | 'dir';
  /** 有同名冲突时问用户选策略（可顺带逐个改名，与拖入上传共用同一个弹窗）；返回 null = 取消 */
  askConflict: (conflicts: string[]) => Promise<ConflictChoice | null>;
  /** 跨仓库「剪切」含版本化文件时弹窗（版本化不能跨仓库移动）：versioned=被跳过的项名；
   *  pasteCount=可粘贴的未版本化项数（0=全部被拒，仅告知）；返回 true=继续粘贴未版本化项 */
  askCrossCut: (versioned: string[], pasteCount: number) => Promise<boolean>;
  onToast: (m: string, err?: boolean) => void;
  /** 搬运完成后刷新当前目录 */
  onDone: () => void;
}) {
  /** 初值取模块级剪贴板（切项目 FsView 重挂载后仍保留）；写入同时更新模块级 */
  const [clip, setClipState] = useState<Clip | null>(sharedClip);
  const setClip = useCallback((c: Clip | null): void => {
    sharedClip = c;
    setClipState(c);
  }, []);
  const busy = useRef(false); // 粘贴进行中：忽略重复触发（连按 Ctrl+V）
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const clipRef = useRef(clip);
  clipRef.current = clip;

  /** 入剪贴板（复制 / 剪切）。只收条目，不做任何磁盘操作 —— 真正的动作在粘贴时发生。 */
  const take = (mode: 'copy' | 'cut', items: ClipItem[]) => {
    if (items.length === 0) {
      // 没有可搬运的条目：先在文件/目录上单击选中（Ctrl 可多选），再复制或剪切
      optsRef.current.onToast(t('fs.clip.none'), true);
      return;
    }
    setClip({ mode, items, repoRoot: optsRef.current.repoRoot });
    const n = items.length;
    optsRef.current.onToast(
      // 已复制 {n} 项，到目标目录按 Ctrl+V 粘贴 / 已剪切 {n} 项，到目标目录按 Ctrl+V 粘贴
      mode === 'copy' ? t('fs.clip.copied', { n }) : t('fs.clip.cut', { n }),
    );
  };

  /** 粘贴到 destDir（缺省 = 当前浏览目录） */
  const paste = useCallback(async (destDirArg?: string) => {
    const c = clipRef.current;
    if (!c || busy.current) return;
    const { dir, repoRoot, onToast, onDone, askConflict, askCrossCut } = optsRef.current;
    /** 剪贴板来自另一个项目：允许"复制"跨项目；"剪切"跨项目按复制处理（见下） */
    const crossRepo = c.repoRoot !== repoRoot;
    const dest = destDirArg ?? dir;
    // 源绝对路径用**剪贴板来源项目的根**拼——跨项目粘贴时，用当前项目的根拼会指到
    // 同名路径的另一个文件；后端只要求源路径存在，不限制在本仓库内
    const absOf = (rel: string): string => absPath(c.repoRoot, rel);

    busy.current = true;
    try {
      if (c.mode === 'cut' && !crossRepo) {
        // 同项目移动：规则见 moveItemsTo（与应用内拖拽共用同一套）
        const outcome = await moveItemsTo(c.items, dest, onToast, optsRef.current.repoType === 'dir');
        // 搬完/本就在原位都算这一轮结束；被冲突挡下则保留剪贴板，用户改完能直接再粘
        if (outcome !== 'blocked') setClip(null);
        if (outcome === 'ok') onDone();
        return;
      }
      // 跨仓库「剪切」：版本化文件不能跨仓库移动（弹窗告知后拒绝）；未版本化按复制处理
      // （源项目文件保留——后端只能操作当前仓库，不替用户在另一个项目里删源）
      /** 本次实际要粘贴的条目：复制 / 同仓库剪切 = 全部；跨仓库剪切被弹窗过滤后 = 未版本化的 */
      let pasteItems = c.items;
      if (c.mode === 'cut' && crossRepo) {
        const versionedItems = optsRef.current.repoType === 'dir' ? [] : c.items.filter((i) => !isUnversioned(i.code));
        if (versionedItems.length > 0) {
          const unversionedCount = c.items.length - versionedItems.length;
          const keep = await askCrossCut(versionedItems.map((i) => i.name), unversionedCount);
          if (!keep) return; // 用户取消（保留剪贴板）
          if (unversionedCount === 0) return; // 全版本化：仅告知；剪贴板保留，可回源仓库移动
          pasteItems = optsRef.current.repoType === 'dir' ? c.items : c.items.filter((i) => isUnversioned(i.code));
        }
      }

      // ---------- 复制（含跨项目剪切降级）----------
      const { conflicts } = await post.uploadCheck(dest, pasteItems.map((i) => i.name));
      let choice: ConflictChoice = { mode: 'rename' };
      if (conflicts.length > 0) {
        const chosen = await askConflict(conflicts);
        if (!chosen) return; // 用户取消整批（保留剪贴板）
        choice = chosen;
      }
      const failed: string[] = [];
      for (const it of pasteItems) {
        try {
          // 用户在弹窗里给这一项改了名字 → 按新名字放入
          const rel = choice.renames?.[it.name] ?? it.name;
          const r = await post.copyInto(dest, absOf(it.rel), rel, choice.mode);
          if (!r.ok) failed.push(`${it.name}${r.error ? `：${r.error}` : ''}`);
        } catch (e) {
          failed.push(`${it.name}：${(e as Error).message}`);
        }
      }
      // 复制进来的副本**保持未版本化**（不动"待提交"清单）——无论同/跨仓库、源是否版本化，
      // 何时"添加到版本库"由用户自己决定（用户定稿：复制粘贴没必要自动加入版本化）
      const okCount = pasteItems.length - failed.length;
      // 已复制 {n} 项到 {dest} / 仓库根目录
      let msg = t('fs.clip.pasted', { n: okCount, dest: dest || t('fs.repoRootDir') });
      // ，失败 {n} 项：{list}
      if (failed.length > 0) msg += t('fs.clip.failedSuffix', { n: failed.length, list: failed.slice(0, 2).join(t('common.listSepSemi')) });
      // （跨项目「剪切」按复制处理，源文件保留）——说明降级
      if (c.mode === 'cut' && crossRepo) msg += t('fs.clip.crossMoveAsCopy');
      onToast(msg, failed.length > 0);
      // 跨项目的「剪切」按复制执行：粘过一次即完（与移动的一次性语义一致，顺带清掉
      // 源项目行上残留的"待剪切"半透明标记）
      if (c.mode === 'cut') setClip(null);
      onDone();
    } catch (e) {
      // 粘贴失败：{msg}
      onToast(t('fs.clip.pasteFailed', { msg: (e as Error).message }), true);
    } finally {
      busy.current = false;
    }
  }, [setClip]);

  /** 清空剪贴板（右键菜单里的「取消复制 / 取消剪切」）：不粘贴任何内容，只是丢掉待粘贴状态。
   *  剪切态顺带清掉行上的半透明标记——cutRels 由 clip 派生，clip 一清标记就跟着没了。 */
  const clear = useCallback(() => {
    const c = clipRef.current;
    if (!c) return;
    setClip(null);
    // 已取消复制 / 已取消剪切
    optsRef.current.onToast(c.mode === 'cut' ? t('fs.clip.cutCanceled') : t('fs.clip.copyCanceled'));
  }, [setClip]);

  return { clip, take, paste, clear };
}
