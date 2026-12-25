/** 文件夹视图的压缩 / 解压：
 *  - 弹窗状态 archiveAsk（右键菜单「压缩…」「解压到…」设置）
 *  - 后台任务调度（进度走 transfer-progress 任务面板；成功后失效目录缓存并刷新当前列表）
 *  - 弹窗组件由本 hook 渲染成 archiveDialog，调用方挂到自己的 JSX 即可 */
import React, { useState } from 'react';
import { t } from '../../shared/i18n/index.js';
import { post } from '../shared/api.js';
import { startTask, pollTransferProgress } from '../shared/tasks.js';
import { ArchiveCompressModal, ArchiveExtractModal, type RenderPickDir } from './archive-dialog.js';

type ArchiveAsk =
  | { kind: 'compress'; items: { rel: string; name: string; isDir: boolean }[] }
  | { kind: 'extract'; file: { rel: string; name: string; isDir: boolean } }
  | null;

export function useFsArchive(opts: {
  dir: string;
  dirRef: React.MutableRefObject<string>;
  repoRoot?: string;
  /** 仓库根绝对路径（data.root 优先） */
  root: string;
  renderPickDir?: RenderPickDir;
  /** 解压成功后定位解压结果：destDir 为解压目标目录（相对仓库根，'/' 分隔），items 为本次新建的顶层条目名 */
  locateExtracted?: (destDir: string, items: string[]) => void;
  invalidateCache: () => void;
  load: (dir: string, force: boolean, quiet?: boolean) => Promise<unknown>;
}) {
  const { dir, dirRef, repoRoot, root, renderPickDir, locateExtracted, invalidateCache, load } = opts;
  /** 压缩 / 解压弹窗（右键菜单回调设置） */
  const [archiveAsk, setArchiveAsk] = useState<ArchiveAsk>(null);

  /** 压缩/解压的后台任务：进度走 transfer-progress（任务面板显示），失败/取消由任务统一收口；
   *  成功后失效目录缓存并刷新当前列表（压缩包/解压出的文件要出现）。 */
  const runArchiveTask = (
    title: string,
    chan: string,
    fn: (signal: AbortSignal) => Promise<{ ok?: boolean; error?: string; path?: string; dir?: string; files?: number; items?: string[]; canceled?: boolean }>,
    okMsg: (r: { path?: string; dir?: string; files?: number }) => string,
    onSuccess?: (r: { path?: string; dir?: string; files?: number; items?: string[] }) => void,
  ) => {
    let stop: (() => void) | null = null;
    let taskId = 0;
    taskId = startTask({
      kind: 'archive',
      title,
      chan,
      run: async (signal) => {
        try {
          const r = await fn(signal);
          if (r.ok === false) return { ok: false, message: r.error ?? '' };
          invalidateCache();
          await load(dirRef.current, true, true);
          // 定位排在刷新之后：当前目录数据就绪，再切到解压目标/选中新建条目
          onSuccess?.(r);
          return { ok: true, message: okMsg(r) };
        } finally {
          stop?.();
        }
      },
    });
    stop = pollTransferProgress(taskId, chan);
  };
  /** 绝对路径拼接：分隔符跟随仓库根（Windows 反斜杠 / POSIX 斜杠），与后端 path.join 的进度通道对齐 */
  const joinAbs = (rootPath: string, rel: string): string => {
    const sep = rootPath.includes('\\') ? '\\' : '/';
    const r = rootPath.replace(/[\\/]+$/, '');
    return rel ? `${r}${sep}${rel.replace(/\//g, sep)}` : r;
  };
  const startArchiveCompress = (
    items: { rel: string; name: string; isDir: boolean }[],
    format: 'zip' | 'tar.gz',
    name: string,
  ) => {
    const base = root || repoRoot || '';
    const ext = format === 'zip' ? '.zip' : '.tar.gz';
    const fileName = name.toLowerCase().endsWith(ext) ? name : name + ext;
    const chan = `archive:${joinAbs(base, dir ? `${dir}/${fileName}` : fileName)}`;
    runArchiveTask(
      t('fs.archive.taskCompress', { name: fileName }),
      chan,
      (signal) => post.archiveCompress(dir, items.map((i) => i.rel), format, name, signal),
      (r) => t('fs.archive.doneCompress', { path: r.path ?? fileName }),
    );
  };
  const startArchiveExtract = (fileRel: string, name: string, destDir: string) => {
    const base = root || repoRoot || '';
    const chan = `archive:${joinAbs(base, destDir)}`;
    runArchiveTask(
      t('fs.archive.taskExtract', { name }),
      chan,
      (signal) => post.archiveExtract(fileRel, destDir, signal),
      (r) => t('fs.archive.doneExtract', { n: r.files ?? 0, dir: r.dir ?? destDir }),
      (r) => {
        // 定位到解压结果：服务端 dir 是 Windows 反斜杠，定位用的 rel 统一成 '/'
        const destRel = (r.dir ?? destDir).replace(/\\/g, '/');
        const items = r.items ?? [];
        if (items.length > 0) locateExtracted?.(destRel, items);
      },
    );
  };

  const archiveDialog = (
    <>
      {archiveAsk?.kind === 'compress' && (
        <ArchiveCompressModal
          dir={dir}
          items={archiveAsk.items}
          onClose={() => setArchiveAsk(null)}
          onConfirm={(format, name) => {
            const items = archiveAsk.items;
            setArchiveAsk(null);
            startArchiveCompress(items, format, name);
          }}
        />
      )}
      {archiveAsk?.kind === 'extract' && (
        <ArchiveExtractModal
          dir={dir}
          file={archiveAsk.file}
          root={root}
          renderPickDir={renderPickDir}
          onClose={() => setArchiveAsk(null)}
          onConfirm={(destDir) => {
            const f = archiveAsk.file;
            setArchiveAsk(null);
            startArchiveExtract(f.rel, f.name, destDir);
          }}
        />
      )}
    </>
  );

  return { setArchiveAsk, archiveDialog };
}
