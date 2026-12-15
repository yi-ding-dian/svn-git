/** 文件夹视图右键菜单构建（fs 拆分批次 1）：空菜单/多选菜单/行菜单 三项 builder，
 * 事件状态（选中/锁定/定位）由 index.tsx 处理，本模块只管「items 数组生成」。 */
import React from 'react';
import { t } from '../../shared/i18n/index.js';
import { get, post } from '../shared/api.js';
import { absPath } from '../shared/utils.js';
import { cmdOfRepo } from '../shared/cmd-preview.js';
import { IconDownload, IconUpload, IconHistory, IconCopy, IconCut, IconPaste, IconFolder, IconPlus, IconRevert, IconClean, IconTrash, IconDiff, IconFile, IconIgnore, IconEyeClosed, IconExternal, IconLock, IconUnlock, IconTerminal, IconErr, IconLater, IconArchive } from '../ui/icons.js';
import type { CtxMenuItem } from '../ui/context-menu.js';
import { AppIcon } from '../ui/ui.js';
import { addSession, loadListPos } from '../shared/file-sessions.js';
import { flyToSessionPill, findRowEl } from '../animations/index.js';
import type { Clip, ClipItem } from './use-file-transfer.js';
import { multiRevertName, removableFromRepo, renameableCode, renameItem, joinPaths, revertName, type Mode } from './utils.js';
import { copyText } from '../shared/clipboard.js';

/** 压缩包扩展名（与后端 archiveKindOf 对齐；首版只支持这几种） */
const ARCHIVE_RE = /\.(zip|tar|tar\.gz|tgz)$/i;

/** 压缩/解压入口：单选一个压缩包 → 「解压到…」；其余 → 「压缩…」 */
function archiveItems(
  list: { rel: string; name: string; isDir: boolean }[],
  s: MenuServices,
): CtxMenuItem[] {
  if (!s.onArchive || list.length === 0) return [];
  const onArchive = s.onArchive;
  if (list.length === 1 && !list[0]!.isDir && ARCHIVE_RE.test(list[0]!.name)) {
    return [
      { icon: <IconArchive />, label: t('fs.menu.extract'), action: () => onArchive('extract', list) },
    ];
  }
  return [
    { icon: <IconArchive />, label: t('fs.menu.compress'), action: () => onArchive('compress', list) },
  ];
}

/** 菜单需要的组件侧服务（index.tsx 组装传入；菜单项动作绕过 UI 状态直接回组件回调） */
export interface MenuServices {
  /** dir = 文件夹项目（无版本控制）：菜单只生成纯文件操作 */
  repoType: 'svn' | 'git' | 'dir';
  /** 远程访问且共享允许远程终端：显示「终端（在服务器上执行）」 */
  remoteTerminalAllowed?: boolean;
  /** 打开应用内终端面板（命令在服务器上执行，dir 相对仓库根；run = 打开后自动执行的命令） */
  openTerminalPanel?: (dir: string, run?: string) => void;
  /** 打开 Web SSH 终端（真正的 PTY，自动进入 dir；prefill = 预输入、不回车） */
  openSshTerminal?: (dir: string, prefill?: string) => void;
  /** 本机是否有 SSH 服务（服务端探测）：没有就不给「SSH 终端」入口 —— Windows 默认不装 sshd */
  sshAvailable?: boolean;
  /** 是否远程（局域网共享）访问：隐藏在本机启动外部程序的项，换成浏览器新标签打开 */
  remote: boolean;
  dir: string;
  /** 当前视图模式：树模式不提供新建（就地生成的条目没处安放，树视图本来也是看全貌用的） */
  mode: Mode;
  /** 在当前目录就地新建一个条目（kind 决定文件还是文件夹），名字就地编辑 */
  startCreate: (kind: 'dir' | 'file') => void;
  /** 就地重命名（只给未版本化条目用：纯磁盘改名，不值得弹窗） */
  startRename: (rel: string) => void;
  root?: string;
  setIgnoreTarget: (t: 'gitignore' | 'global' | 'exclude') => void;
  ignoreFile: (t: { code: string; rel: string; name: string }) => void;
  setIgnoreModal: (v: { dir: string }) => void;
  setUnignoreAsk: (v: { rel: string; name: string; isDir: boolean }) => void;
  setModuleIndexModal: (v: { md: string }) => void;
  viewHistory: (rel: string, isDir: boolean, ev: React.MouseEvent) => void;
  openFile: (name: string, code: string, rel: string) => unknown;
  svnLock: (rel: string, action: 'lock' | 'unlock') => void;
  onAction: (op: 'add' | 'revert' | 'delete' | 'commit' | 'fs-delete' | 'move' | 'fs-move', paths: string[], keep?: boolean) => void;
  onDiff: (p: string) => void;
  onLog: (p: string, isDir?: boolean) => void;
  onUpdateDir: (dir: string) => void;
  onCommitSelect: (dir: string, label: string) => void;
  onToast: (m: string, err?: boolean) => void;
  /** 在当前目录打开系统终端窗口 */
  openTerminal: (dir: string) => void;
  openInFm: (dir: string) => void;
  /** openWith 异步取到程序列表后替换菜单第 owIdx 项的子菜单 */
  menuPatchItems: (owIdx: number, subs: CtxMenuItem[]) => void;
  /** 文件剪贴板（复制/剪切/粘贴）：null = 空 */
  clip: Clip | null;
  /** 当前仓库根：判断剪贴板是否跨项目（跨项目「剪切」实际按复制处理，菜单标签跟着改为「粘贴」） */
  repoRoot: string;
  /** 放进剪贴板（不立刻动磁盘，粘贴时才执行） */
  copyItems: (items: ClipItem[]) => void;
  cutItems: (items: ClipItem[]) => void;
  /** 压缩 / 解压入口（弹窗由 index.tsx 渲染；items 是选中的条目，rel 相对仓库根） */
  onArchive?: (kind: 'compress' | 'extract', items: { rel: string; name: string; isDir: boolean }[]) => void;
  /** 粘贴到指定目录（缺省 = 当前浏览目录） */
  pasteInto: (destDir?: string) => void;
  /** 清空剪贴板（不粘贴任何内容）：菜单里的「取消复制 / 取消剪切」 */
  clearClip: () => void;
}

/** 剪贴板菜单项：复制 / 剪切（行菜单与多选菜单共用同一份文案与图标） */
function clipItems(tArr: { rel: string; name: string; isDir: boolean; code: string }[], s: MenuServices): CtxMenuItem[] {
  const items: ClipItem[] = tArr.map((x) => ({ rel: x.rel, name: x.name, isDir: x.isDir, code: x.code }));
  // （{n} 项）
  const n = items.length > 1 ? t('fs.countItems', { n: items.length }) : '';
  return [
    // 复制{n} / 放进剪贴板，到目标目录按 Ctrl+V 粘贴（可粘多次）
    { icon: <IconCopy />, label: t('fs.menu.copyN', { n }), title: t('fs.menu.copyTitle'), action: () => s.copyItems(items) },
    {
      icon: <IconCut />,
      // 剪切{n}
      label: t('fs.menu.cutN', { n }),
      // 放进剪贴板，粘贴后从原位置移走（版本化条目走 svn move / git mv，保留文件历史）
      title: t('fs.menu.cutTitle'),
      action: () => s.cutItems(items),
    },
  ];
}

/** 剪贴板非空时的「粘贴」项 + 「取消复制/剪切」项（空白区用缺省落点=当前目录，目录行传 destDir）；
 *  剪贴板为空返回 []。
 *  取消项是刻意加的：剪贴板是应用自己的状态（不是系统剪贴板），复制模式刻意**不清**（可反复粘到
 *  多个目录，与资源管理器一致），复制后又没有任何持续可见的标记——没有这个出口的话，「粘贴到
 *  这里」会永远挂在右键菜单第一项，用户想"算了不粘了"时无处可去（用户实报）。 */
function pasteItem(s: MenuServices, destDir?: string): CtxMenuItem[] {
  const c = s.clip;
  if (!c) return [];
  const names = c.items.map((i) => i.name);
  // 跨项目的「剪切」实际按复制执行（跨仓库移动没有语义）——标签/title 也跟着叫「粘贴」，
  // 不能挂"移动到这里"却做着复制的事（用户看到"移动"会以为源会消失）
  const isMove = c.mode === 'cut' && c.repoRoot === s.repoRoot;
  //  等 {n} 项
  const shown = names.slice(0, 3).join(t('common.listSep')) + (names.length > 3 ? t('fs.menu.andN', { n: names.length }) : '');
  return [{
    icon: <IconPaste />,
    // 移动到这里（{n} 项） / 粘贴到这里（{n} 项）
    label: isMove ? t('fs.menu.moveHere', { n: names.length }) : t('fs.menu.pasteHere', { n: names.length }),
    // 移动：{list} / 复制：{list}
    title: isMove ? t('fs.menu.moveToList', { list: shown }) : t('fs.menu.copyToList', { list: shown }),
    action: () => s.pasteInto(destDir),
  }, {
    // 线条叉（与错误提示同一几何；这里语义是"取消/清除"，跟随菜单文字色、不染红）
    icon: <IconErr />,
    // 取消复制 / 取消剪切
    label: c.mode === 'cut' ? t('fs.menu.cancelCut') : t('fs.menu.cancelCopy'),
    // 清空剪贴板：不粘贴任何内容，本菜单里的「粘贴到这里」随之消失
    title: t('fs.menu.cancelClipTitle'),
    action: () => s.clearClip(),
  }];
}

/** 可「终端运行」的脚本扩展名（大小写不敏感；与平台层 runScript 的判定保持一致——那边是服务端兜底） */
const isRunnableScript = (name: string): boolean => ['.bat', '.cmd', '.sh'].some((ext) => name.toLowerCase().endsWith(ext));

/** 「终端运行」菜单项：在系统外部终端窗口里跑脚本（不是应用内终端面板——那条通道无 TTY，pause/交互式脚本跑不了）。
 *  与「打开方式」同属系统集成动作，调用方把它排在同一分组里 */
function runScriptItem(row: { rel: string; name: string }, s: MenuServices): CtxMenuItem {
  return {
    icon: <IconTerminal />,
    // 终端运行
    label: t('fs.act.runInTerminal'),
    // 在系统终端窗口中运行该脚本
    title: t('fs.menu.runInTerminalTitle'),
    action: () => {
      void post
        .runScript(row.rel)
        // 已在系统终端中运行: {name}
        .then((x) => s.onToast(x.message ?? t('fs.menu.ranScript', { name: row.name }), !x.ok))
        // 运行失败: {msg}
        .catch((er: Error) => s.onToast(t('fs.menu.runFailed', { msg: er.message }), true));
    },
  };
}

/** 空白区右键菜单 */
/** 远程终端项：应用内终端面板，命令在**共享主机**上执行（浏览器开不了访客自己的终端）。
 *  只在远程 + 共享明确允许时出现；本机继续用「打开终端」（系统终端）。 */
function remoteTerminalItem(s: MenuServices, dir: string, run?: string): CtxMenuItem[] {
  if (!s.remote || !s.remoteTerminalAllowed || !s.openTerminalPanel) return [];
  return [{
    icon: <IconTerminal />,
    // 终端（在服务器上执行）
    label: t('fs.act.openTerminalRemote'),
    title: t('fs.act.openTerminalRemoteTitle'),
    action: () => s.openTerminalPanel!(dir, run),
  }];
}

/** SSH 终端项：真正的 PTY，支持 sudo / vim 等交互程序；**仅远程共享访客可见**
 *  （本机有自己的系统终端/「打开系统终端」，绕 SSH 登录本机没有意义）。
 *  prefill = 可执行脚本的预输入命令（不自动回车，用户确认后执行）。 */
function sshTerminalItem(s: MenuServices, dir: string, prefill?: string): CtxMenuItem[] {
  if (!s.openSshTerminal) return [];
  // 仅远程 + 共享明确允许远程终端时出现：访客没有本机终端，Web SSH 才是刚需
  if (!s.remote || !s.remoteTerminalAllowed) return [];
  // 服务端没探测到 SSH 服务也不给入口（点了必然 ECONNREFUSED）
  if (!s.sshAvailable) return [];
  return [{
    icon: <IconTerminal />,
    label: t('fs.ssh.entry'),
    title: prefill ? t('fs.ssh.entryTitleScript', { cmd: prefill }) : t('fs.ssh.entryTitle'),
    action: () => s.openSshTerminal!(dir, prefill),
  }];
}

/** 脚本文件的执行命令（右键「终端（在服务器上执行）」打开后自动执行，记录里显示命令行）。
 *  用解释器显式执行，不依赖可执行位（远程共享来的文件常常没有 +x）。 */
function scriptRunCommand(name: string): string | undefined {
  const lower = name.toLowerCase();
  const quoted = `"${name.replace(/"/g, '\\"')}"`;
  if (lower.endsWith('.sh') || lower.endsWith('.bash')) return `bash ${quoted}`;
  if (lower.endsWith('.bat') || lower.endsWith('.cmd')) return `cmd /c ${quoted}`;
  if (lower.endsWith('.mjs') || lower.endsWith('.js')) return `node ${quoted}`;
  if (lower.endsWith('.py')) return `python3 ${quoted}`;
  if (lower.endsWith('.ps1')) return `powershell -File ${quoted}`;
  return undefined;
}

/** 「复制当前路径」菜单项（空白区菜单；文件夹项目也用它） */
function copyCurPathItem(s: MenuServices): CtxMenuItem {
  return {
    icon: <IconCopy />,
    // 复制当前路径
    label: t('fs.act.copyCurPath'),
    action: () => {
      // 分隔符按 root 形态统一（Windows 上是 `D:\repo\src`，不能拼成 `D:\repo/src`）
      const abs = absPath(s.root, s.dir);
      // 当前路径已复制
      void copyText(abs).then((ok) => s.onToast(ok ? t('fs.menu.curPathCopied') : t('fs.menu.copyFailed'), !ok));
    },
  };
}

export function buildBlankItems(s: MenuServices): CtxMenuItem[] {
  // 文件夹项目（无版本控制）：只给纯文件操作——粘贴 / 复制路径 / 终端 / 文件管理器 / 新建
  if (s.repoType === 'dir') {
    const items: CtxMenuItem[] = [
      ...pasteItem(s),
      copyCurPathItem(s),
      // 打开终端（系统终端窗口，工作目录 = 当前浏览目录）
      // 远程访问不能在本机启动终端（/api/open-terminal 仅本机）
      ...(s.remote ? [] : [{ icon: <IconTerminal />, label: t('fs.act.openTerminal'), title: t('fs.act.openTerminalTitle'), action: () => s.openTerminal(s.dir) }]),
      ...remoteTerminalItem(s, s.dir),
      ...sshTerminalItem(s, s.dir),
      // 打开文件管理器：在应用所在机器上弹文件管理器，远程访客看不到（服务端也拒绝）
      ...(s.remote ? [] : [{ icon: <IconFolder />, label: t('fs.act.openFileManager'), action: () => s.openInFm(s.dir) }]),
    ];
    if (s.mode !== 'tree') {
      items.push({ sep: true });
      items.push({
        icon: <IconFolder />,
        label: t('fs.act.newFolder'),
        title: t('fs.act.newFolderTitle'),
        action: () => s.startCreate('dir'),
      });
      items.push({
        icon: <IconFile />,
        label: t('fs.act.newFile'),
        title: t('fs.act.newFileTitle'),
        action: () => s.startCreate('file'),
      });
    }
    return items;
  }
  const items: CtxMenuItem[] = [
    // 粘贴置顶：剪贴板里有东西时它就是用户最可能要做的事（顺带让"剪贴板非空"这件事可见）
    ...pasteItem(s),
    // 更新仓库 / 更新当前目录
    { icon: <IconDownload />, label: s.repoType === 'git' ? t('fs.act.updateRepo') : t('fs.act.updateDir'), cmd: cmdOfRepo(s.repoType, 'update', { path: s.dir }), action: () => s.onUpdateDir(s.dir) },
    // 提交修改的文件…
    { icon: <IconUpload />, label: t('fs.act.commitModified'), cmd: cmdOfRepo(s.repoType, 'commit', { msg: '…' }), action: () => s.onCommitSelect(s.dir, s.dir) },
    // 查看历史记录
    { icon: <IconHistory />, label: t('fs.act.viewHistoryLong'), cmd: cmdOfRepo(s.repoType, 'view_history', { path: s.dir || '.' }), action: () => s.onLog(s.dir, true) },
    copyCurPathItem(s),
    // 打开终端（系统终端窗口，工作目录 = 当前浏览目录）
    // 远程访问不能在本机启动终端（/api/open-terminal 仅本机）
    ...(s.remote ? [] : [{ icon: <IconTerminal />, label: t('fs.act.openTerminal'), title: t('fs.act.openTerminalTitle'), action: () => s.openTerminal(s.dir) }]),
    ...remoteTerminalItem(s, s.dir),
    ...sshTerminalItem(s, s.dir),
    // 打开文件管理器：远程访客看不到服务器桌面（服务端也拒绝）
    ...(s.remote ? [] : [{ icon: <IconFolder />, label: t('fs.act.openFileManager'), action: () => s.openInFm(s.dir) }]),
  ];
  // 新建：树模式不给（就地生成的条目在树里没处安放）
  if (s.mode !== 'tree') {
    items.push({ sep: true });
    items.push({
      icon: <IconFolder />,
      // 新建文件夹…
      label: t('fs.act.newFolder'),
      // 在当前目录新建一个文件夹，名字就地输入（回车或点空白处确认，Esc 取消）
      title: t('fs.act.newFolderTitle'),
      action: () => s.startCreate('dir'),
    });
    items.push({
      icon: <IconFile />,
      // 新建文件…
      label: t('fs.act.newFile'),
      // 在当前目录新建一个空文件，名字就地输入（回车或点空白处确认，Esc 取消）
      title: t('fs.act.newFileTitle'),
      action: () => s.startCreate('file'),
    });
  }
  return items;
}

/** 「复制完整路径（{n} 项）」菜单项（多选菜单；文件夹项目也用它） */
function copyPathsItem(tArr: { rel: string }[], s: MenuServices): CtxMenuItem {
  return {
    icon: <IconCopy />,
    // 复制完整路径（{n} 项）
    label: t('fs.menu.copyPathN', { n: tArr.length }),
    action: () => {
      const abs = tArr.map((x) => absPath(s.root, x.rel)).join('\n');
      // 已复制 {n} 个完整路径
      void copyText(abs).then((ok) => s.onToast(ok ? t('fs.menu.pathsCopied', { n: tArr.length }) : t('fs.menu.copyFailed'), !ok));
    },
  };
}

/** 多选菜单（tArr 由 index 按当前视图展开选中集合后传入） */
export function buildMultiItems(
  tArr: { rel: string; isDir: boolean; code: string; name: string; treeConflicted?: boolean; codes?: string[] }[],
  s: MenuServices,
): CtxMenuItem[] {
  // 文件夹项目（无版本控制）：回收站删除 / 复制剪切 / 复制完整路径
  if (s.repoType === 'dir') {
    const items: CtxMenuItem[] = [];
    items.push({
      icon: <IconTrash />,
      // 移到回收站（{n} 项）
      label: t('fs.menu.deleteDiskN', { n: tArr.length }),
      danger: true,
      // 把 {n} 项移到系统回收站，可从回收站恢复
      title: t('fs.menu.deleteDiskNTitle', { n: tArr.length }),
      action: () => s.onAction('fs-delete', tArr.map((x) => x.rel)),
    });
    items.push({ sep: true });
    items.push(...clipItems(tArr, s));
    items.push(copyPathsItem(tArr, s));
    items.push(...archiveItems(tArr.map((x) => ({ rel: x.rel, name: x.name, isDir: x.isDir })), s));
    return items;
  }
  const items: CtxMenuItem[] = [];
  // 树冲突项单独拎出来：它们**提交必被拒**，得先二选一（与单选菜单的置顶项同一套处理）。
  // 从 tMod 里剔除，否则"提交修改"会把它们带上——那是条点了只会报错的路。
  const tTc = s.repoType === 'svn' ? tArr.filter((x) => x.treeConflicted) : [];
  const tNew = tArr.filter((x) => x.code === '?');
  const tMod = tArr.filter((x) => ['M', 'A', 'D', 'R', 'C'].includes(x.code) && !x.treeConflicted);
  const tMiss = tArr.filter((x) => x.code === '!' && !x.treeConflicted);
  const tI = tArr.filter((x) => x.code === 'I');
  const tVer = tArr.filter((x) => removableFromRepo(x.code) && !x.treeConflicted);
  const tFsDel = s.repoType === 'git' ? [...tNew, ...tI] : tNew;
  // 全是"本地已添加"（含磁盘已缺失的 '!'，那类在 SVN 记录里同样是 added 调度）才说"放弃本地添加"
  const tcAllAdd = tTc.length > 0 && tTc.every((x) => x.code === '!' || x.codes?.includes('A') === true);
  if (tTc.length) {
    items.push({
      icon: <IconRevert />,
      // 接受服务器的删除（解决树冲突）（{n} 项） / 还原（解决树冲突）（{n} 项）
      label: tcAllAdd ? t('fs.tcFix.acceptN', { n: tTc.length }) : t('fs.tcFix.revertN', { n: tTc.length }),
      title: tcAllAdd
        // 服务器上这些路径已删除或移动。接受后本地文件会一并删除（与服务器保持一致，本地未提交的改动不可恢复），之后即可正常提交
        ? t('fs.tcFix.acceptTitle')
        // 服务器上这些路径已删除或移动。放弃本地改动＝回到版本库内容（svn revert -R，本地改动不可恢复），随后更新即可同步服务器的删除
        : t('fs.tcFix.revertTitle'),
      cmd: cmdOfRepo(s.repoType, 'revert', { paths: joinPaths(tTc.map((x) => x.rel)) }),
      action: () => s.onAction('revert', tTc.map((x) => x.rel)),
    });
    items.push({ sep: true });
  }
  if (tNew.length) {
    // 添加到版本库（{n} 项）
    items.push({ icon: <IconPlus />, label: t('fs.menu.addN', { n: tNew.length }), cmd: cmdOfRepo(s.repoType, 'add', { paths: joinPaths(tNew.map((x) => x.rel)) }), action: () => s.onAction('add', tNew.map((x) => x.rel)) });
  }
  if (tMiss.length) {
    // 缺失条目（磁盘已删）：与单选菜单对称——全部还原 或 从版本库删除（有意删除补录到版本库）
    items.push({
      icon: <IconRevert />,
      // 还原（{n} 项）
      label: t('fs.revert.revertN', { n: tMiss.length }),
      // {n} 项已在磁盘上缺失，全部还原从版本库恢复（{cmd}）
      title: t('fs.menu.restoreMissingNTitle', { n: tMiss.length, cmd: s.repoType === 'svn' ? 'svn revert' : 'git checkout' }),
      cmd: cmdOfRepo(s.repoType, 'revert', { paths: joinPaths(tMiss.map((x) => x.rel)) }),
      action: () => s.onAction('revert', tMiss.map((x) => x.rel)),
    });
    items.push({
      icon: <IconClean />,
      // 从版本库删除（{n} 项）
      label: t('fs.menu.deleteFromRepoN', { n: tMiss.length }),
      // {n} 项已在磁盘上缺失；从版本库移除记录（提交后生效，提交前可「还原」取消）
      title: t('fs.menu.removeRecordNTitle', { n: tMiss.length }),
      cmd: cmdOfRepo(s.repoType, 'remove_keep', { paths: joinPaths(tMiss.map((x) => x.rel)) }),
      action: () => s.onAction('delete', tMiss.map((x) => x.rel), true),
    });
  }
  if (tMod.length) {
    items.push({
      icon: <IconUpload />,
      // 提交修改（{n} 项，已排除 {tc} 项树冲突）… / 提交修改（{n} 项）…
      label: tTc.length ? t('fs.menu.commitNTc', { n: tMod.length, tc: tTc.length }) : t('fs.menu.commitN', { n: tMod.length }),
      // 已排除选中的 {tc} 项树冲突——它们提交会被服务器拒绝，先用上方「放弃本地添加」处理
      title: tTc.length ? t('fs.menu.excludedTcTitle', { tc: tTc.length }) : undefined,
      cmd: cmdOfRepo(s.repoType, 'commit', { msg: '…' }),
      action: () => s.onAction('commit', tMod.map((x) => x.rel)),
    });
    const rv = multiRevertName(tMod.map((x) => x.code), tMod.length);
    items.push({ icon: <IconRevert />, label: rv.label, title: rv.title, cmd: cmdOfRepo(s.repoType, 'revert', { paths: joinPaths(tMod.map((x) => x.rel)) }), action: () => s.onAction('revert', tMod.map((x) => x.rel)) });
  }
  if (tVer.length) {
    // 从版本库移除（{n} 项）
    items.push({ icon: <IconClean />, label: t('fs.menu.removeFromRepoN', { n: tVer.length }), cmd: cmdOfRepo(s.repoType, 'remove_keep', { paths: joinPaths(tVer.map((x) => x.rel)) }), action: () => s.onAction('delete', tVer.map((x) => x.rel), true) });
  }
  if (tFsDel.length) {
    items.push({
      icon: <IconTrash />,
      // 移到回收站（{n} 项）
      label: t('fs.menu.deleteDiskN', { n: tFsDel.length }),
      danger: true,
      // 把 {n} 项移到系统回收站（不在版本库中的文件），可从回收站恢复；不影响版本库
      title: t('fs.menu.deleteDiskNTitle', { n: tFsDel.length }),
      action: () => s.onAction('fs-delete', tFsDel.map((x) => x.rel)),
    });
  }
  if (tNew.length || tMiss.length || tMod.length || tVer.length || tFsDel.length) items.push({ sep: true });
  items.push(...clipItems(tArr, s));
  items.push(copyPathsItem(tArr, s));
  // 压缩/解压：磁盘上存在的条目才有意义（缺失 '!' 与树冲突项不参与）
  items.push(
    ...archiveItems(
      tArr.filter((x) => x.code !== '!' && !x.treeConflicted).map((x) => ({ rel: x.rel, name: x.name, isDir: x.isDir })),
      s,
    ),
  );
  return items;
}

/** 单选行右键菜单（ev 传入以便"查看历史"使用点击坐标提示无记录） */
export function buildRowItems(row: { isDir: boolean; code: string; rel: string; name: string; treeConflicted?: boolean; codes?: string[] }, ev: React.MouseEvent, s: MenuServices): CtxMenuItem[] {
  const items: CtxMenuItem[] = [];
  if (s.repoType === 'dir') {
    // 文件夹项目（无版本控制）：只给文件操作；随后的尾部公共项（打开方式/复制路径/粘贴落点）照常生效
    if (!row.isDir) {
      // 查看内容（文件行；目录行不给"新建"——新建是当前目录空白处的操作）
      items.push({ icon: <IconFile />, label: t('fs.act.viewContent'), action: () => void s.openFile(row.name, row.code, row.rel) });
    }
    items.push(renameItem(row.code, s.repoType, row.rel, row.isDir, s.onAction, s.startRename));
    // 移到回收站（磁盘操作，可从回收站恢复）
    items.push({
      icon: <IconTrash />,
      label: t('fs.act.deleteDisk'),
      danger: true,
      title: row.isDir ? t('fs.menu.deleteDirDiskTitle') : t('fs.menu.deleteFileDiskTitle'),
      action: () => s.onAction('fs-delete', [row.rel]),
    });
    // md 文件：目录项目同样支持「注入文件说明」（模块索引按仓库根存储，与版本库无关）
    if (!row.isDir && row.name.toLowerCase().endsWith('.md')) {
      items.push({ sep: true });
      items.push({
        icon: <IconFile />,
        label: t('fs.act.injectDesc'),
        title: t('fs.menu.injectDescTitle'),
        action: () => s.setModuleIndexModal({ md: row.rel }),
      });
    }
  }
  // 树冲突项走**精简菜单**：常规项对它们要么危险要么无效（提交必被拒/更新无效/移除语义重复），
  // 只留解决入口 + 查看历史，再落到尾部的公共工具项（打开方式 / 复制完整路径 / 复制文件名）。
  else if (row.treeConflicted && s.repoType === 'svn') {
    // 本地是 added（含磁盘已缺失的 '!' —— 那类在 SVN 记录里同样是 added 调度）→ 接受的是"服务器的删除"。
    // 目录的 code 会被子项状态聚合改写（gRPC_src 自身 A、因子项有 M 而显示成 M），
    // 所以要看 codes 集合里有没有 A，不能只看 code。
    const localAdd = row.code === '!' || row.codes?.includes('A') === true;
    items.push({
      icon: <IconRevert />,
      // 接受服务器的删除（解决树冲突） / 还原（解决树冲突）
      label: localAdd ? t('fs.tcFix.accept') : t('fs.tcFix.revert'),
      title: localAdd
        ? // **树冲突的"已添加"和普通"已添加"行为不同**（实测复现过）：普通 added 目录 revert 只是取消登记、
          // 文件留在磁盘；树冲突项还要把服务器那个"删除"落下来，**本地文件会一并被删**（与服务器保持一致）。
          // 标签叫"接受服务器的删除"而不是"放弃本地添加"——后者字面暗示文件还在，会误导
          // 服务器上该路径已删除或移动。接受后本地文件会一并删除（与服务器保持一致，本地未提交的改动不可恢复），之后即可正常提交
          t('fs.tcFix.acceptTitleOne')
        // 服务器上该路径已删除或移动。放弃本地修改＝文件回到版本库内容（svn revert -R，本地改动不可恢复），随后更新即可同步服务器的删除
        : t('fs.tcFix.revertTitleOne'),
      cmd: cmdOfRepo(s.repoType, 'revert', { paths: row.rel }),
      action: () => s.onAction('revert', [row.rel]),
    });
    items.push({ sep: true });
    // 查看历史：判断"服务器删得对不对"最直接的依据（谁删的、为什么删）
    // 查看历史
    items.push({ icon: <IconHistory />, label: t('fs.act.viewHistory'), cmd: cmdOfRepo(s.repoType, 'view_history', { path: row.rel }), action: () => s.viewHistory(row.rel, row.isDir, ev) });
    items.push({ sep: true });
  } else if (row.code === '!') {
  // 缺失条目（'!' = 磁盘已删除但版本库还在）：磁盘无文件——只提供还原/历史/复制路径等有效操作；
  // 查看内容/差异/提交/从版本库移除/打开方式对缺失文件无意义（还原复用现有 revert：svn revert / git checkout HEAD）
    items.push({
      icon: <IconRevert />,
      // 还原
      label: t('fs.revert.revert'),
      // {kind}已在磁盘上缺失，还原从版本库恢复（{cmd}） / 目录 / 文件
      title: t('fs.menu.restoreMissingKindTitle', { kind: row.isDir ? t('fs.kind.dir') : t('fs.kind.file'), cmd: s.repoType === 'svn' ? 'svn revert' : 'git checkout' }),
      cmd: cmdOfRepo(s.repoType, 'revert', { paths: row.rel }),
      action: () => s.onAction('revert', [row.rel]),
    });
    // 自己有意删除（没走"从版本库移除"）：把删除补录到版本库（提交后生效；提交前可「还原」改主意）
    items.push({
      icon: <IconClean />,
      // 从版本库删除
      label: t('fs.act.deleteFromRepo'),
      // {kind}已在磁盘上缺失；从版本库移除记录（提交后生效，提交前可「还原」取消） / 目录 / 文件
      title: t('fs.menu.removeRecordOneTitle', { kind: row.isDir ? t('fs.kind.dir') : t('fs.kind.file') }),
      cmd: cmdOfRepo(s.repoType, 'remove_keep', { paths: row.rel }),
      action: () => s.onAction('delete', [row.rel], true),
    });
    // 查看历史
    items.push({ icon: <IconHistory />, label: t('fs.act.viewHistory'), cmd: cmdOfRepo(s.repoType, 'view_history', { path: row.rel }), action: () => s.viewHistory(row.rel, row.isDir, ev) });
    items.push({ sep: true });
    items.push({
      icon: <IconCopy />,
      // 复制完整路径
      label: t('fs.act.copyPath'),
      action: () => {
        const abs = absPath(s.root, row.rel);
        // 完整路径已复制
        void copyText(abs).then((ok) => s.onToast(ok ? t('fs.menu.pathCopied') : t('fs.menu.copyFailed'), !ok));
      },
    });
    items.push({
      icon: <IconFile />,
      // 复制文件名
      label: t('fs.act.copyName'),
      action: () => {
        // 文件名已复制
        void copyText(row.name).then((ok) => s.onToast(ok ? t('fs.menu.nameCopied') : t('fs.menu.copyFailed'), !ok));
      },
    });
    return items;
  } else if (row.isDir) {
    if (row.code === 'I') {
      // 忽略目录：无版本操作（更新/提交/还原/历史均无意义），仅忽略设置/取消忽略/删除(git 可磁盘删)
      // 忽略设置…
      items.push({ icon: <IconIgnore />, label: t('fs.act.ignoreSettings'), action: () => s.setIgnoreModal({ dir: row.rel }) });
      // 取消忽略
      items.push({ icon: <IconEyeClosed />, label: t('fs.act.unignore'), action: () => s.setUnignoreAsk({ rel: row.rel, name: row.name, isDir: true }) });
      items.push(renameItem(row.code, s.repoType, row.rel, true, s.onAction, s.startRename));
      if (s.repoType === 'git') {
        items.push({ sep: true });
        // 移到回收站 / 把该目录移入系统回收站，可从回收站恢复（不影响版本库）
        items.push({ icon: <IconTrash />, label: t('fs.act.deleteDisk'), danger: true, title: t('fs.menu.deleteDirDiskTitle'), action: () => s.onAction('fs-delete', [row.rel]) });
      }
    } else if (row.code !== '?') {
      // 版本化目录：更新/提交/还原/历史/忽略设置/删除（无 diff）
      // 更新仓库 / 更新此目录
      items.push({ icon: <IconDownload />, label: s.repoType === 'git' ? t('fs.act.updateRepo') : t('fs.act.updateThisDir'), cmd: cmdOfRepo(s.repoType, 'update', { path: row.rel }), action: () => s.onUpdateDir(row.rel) });
      if (row.code) {
        // 提交此目录修改…
        items.push({ icon: <IconUpload />, label: t('fs.act.commitThisDir'), cmd: cmdOfRepo(s.repoType, 'commit', { msg: '…' }), action: () => s.onCommitSelect(row.rel, row.rel) });
        items.push({ sep: true });
        items.push({ icon: <IconRevert />, label: revertName(row.code, true).label, title: revertName(row.code).title || undefined, cmd: cmdOfRepo(s.repoType, 'revert', { paths: row.rel }), action: () => s.onAction('revert', [row.rel]) });
      }
      items.push({ sep: true });
      // 查看历史
      if (row.code !== 'A') items.push({ icon: <IconHistory />, label: t('fs.act.viewHistory'), cmd: cmdOfRepo(s.repoType, 'view_history', { path: row.rel }), action: () => s.viewHistory(row.rel, row.isDir, ev) });
      if (renameableCode(row.code)) items.push(renameItem(row.code, s.repoType, row.rel, true, s.onAction, s.startRename));
      // 忽略设置…
      items.push({ icon: <IconIgnore />, label: t('fs.act.ignoreSettings'), cmd: cmdOfRepo(s.repoType, 'ignore_add', { path: row.rel, pattern: '…' }), action: () => s.setIgnoreModal({ dir: row.rel }) });
      // 有版本库内容且非调度中（非 '!' 缺失；A 添加/D 删除调度不显示——各自有"取消添加/撤销删除"）
      if (removableFromRepo(row.code)) {
        items.push({ sep: true });
        // 从版本库移除
        items.push({ icon: <IconClean />, label: t('fs.act.removeFromRepo'), cmd: cmdOfRepo(s.repoType, 'remove_keep', { paths: row.rel }), action: () => s.onAction('delete', [row.rel], true) });
      }
    } else {
      // 未版本化目录：只能添加/忽略/磁盘删除（无历史/无 diff/无忽略设置——不在版本管理里）
      // 添加到版本库
      items.push({ icon: <IconPlus />, label: t('fs.act.addToRepo'), cmd: cmdOfRepo(s.repoType, 'add', { paths: row.rel }), action: () => s.onAction('add', [row.rel]) });
      items.push({
        icon: <IconIgnore />,
        // 加入忽略…
        label: t('fs.act.addIgnore'),
        cmd: cmdOfRepo(s.repoType, 'ignore_add', { path: row.rel, pattern: '…' }),
        // svn 的忽略是 svn:ignore 属性（设在目录上、提交后随仓库分发），没有 git 那三档去向；
        // 摆出来等于把 git 的机制硬塞给 svn（用户实报"svn 有这个功能吗"）——svn 直接进确认弹窗
        submenu: s.repoType === 'git' ? [
          // 写入仓库 .gitignore——随仓库分发，其他用户拉取后同样被忽略（适合项目通用内容）
          { icon: <IconIgnore />, label: '.gitignore', cmd: cmdOfRepo(s.repoType, 'ignore_add', { pattern: row.name }), title: t('fs.menu.ignoreGitignoreTitle'), action: () => { s.setIgnoreTarget('gitignore'); s.ignoreFile(row); } },
          // 写入全局忽略——仅本机生效、所有仓库统一，绝不随仓库分发（适合 record.md 等私人文件）
          { icon: <IconIgnore />, label: '~/.gitignore_global', cmd: cmdOfRepo(s.repoType, 'ignore_add_global', { pattern: row.name }), title: t('fs.menu.ignoreGlobalTitle'), action: () => { s.setIgnoreTarget('global'); s.ignoreFile(row); } },
          // 写入仓库本地 exclude——仅本机、仅本仓库，绝不随仓库分发（适合本地测试数据）
          { icon: <IconIgnore />, label: '.git/info/exclude', cmd: cmdOfRepo(s.repoType, 'ignore_add_exclude', { pattern: row.name }), title: t('fs.menu.ignoreExcludeTitle'), action: () => { s.setIgnoreTarget('exclude'); s.ignoreFile(row); } },
        ] : undefined,
        action: s.repoType === 'git' ? undefined : () => s.ignoreFile(row),
      });
      items.push(renameItem(row.code, s.repoType, row.rel, true, s.onAction, s.startRename));
      // 移到回收站 / 把该目录移入系统回收站，可从回收站恢复（不影响版本库）
      items.push({ icon: <IconTrash />, label: t('fs.act.deleteDisk'), danger: true, title: t('fs.menu.deleteDirDiskTitle'), action: () => s.onAction('fs-delete', [row.rel]) });
    }
    // 远程访问：下载整个目录（服务端边遍历边打包 ZIP）——所有目录状态都提供
    if (s.remote) {
      items.push({ sep: true });
      items.push({
        icon: <IconDownload />,
        label: t('fs.act.downloadDir'),
        action: () => {
          window.location.href = `/api/download?path=${encodeURIComponent(row.rel)}`;
        },
      });
    }
  } else {
    // 文件
    if (row.code === 'I') {
      // 取消忽略
      items.push({ icon: <IconEyeClosed />, label: t('fs.act.unignore'), action: () => s.setUnignoreAsk({ rel: row.rel, name: row.name, isDir: false }) });
      items.push(renameItem(row.code, s.repoType, row.rel, false, s.onAction, s.startRename));
      if (s.repoType === 'git') {
        items.push({ sep: true });
        // 移到回收站 / 把该文件移入系统回收站，可从回收站恢复（不影响版本库）
        items.push({ icon: <IconTrash />, label: t('fs.act.deleteDisk'), danger: true, title: t('fs.menu.deleteFileDiskTitle'), action: () => s.onAction('fs-delete', [row.rel]) });
      }
      items.push({ sep: true });
      // 查看内容
      items.push({ icon: <IconFile />, label: t('fs.act.viewContent'), action: () => void s.openFile(row.name, row.code, row.rel) });
    } else {
      // 查看差异
      if (row.code && row.code !== '?') items.push({ icon: <IconDiff />, label: t('fs.act.viewDiff'), cmd: cmdOfRepo(s.repoType, 'diff', { path: row.rel }), action: () => s.onDiff(row.rel) });
      if (row.code === '?') {
        // 添加到版本库
        items.push({ icon: <IconPlus />, label: t('fs.act.addToRepo'), cmd: cmdOfRepo(s.repoType, 'add', { paths: row.rel }), action: () => s.onAction('add', [row.rel]) });
        items.push({
          icon: <IconIgnore />,
          // 加入忽略…
          label: t('fs.act.addIgnore'),
          cmd: cmdOfRepo(s.repoType, 'ignore_add', { path: row.rel, pattern: '…' }),
          // svn 只有 svn:ignore 一种写法（同未版本化目录分支，见上）
          submenu: s.repoType === 'git' ? [
            // 写入仓库 .gitignore——随仓库分发，其他用户拉取后同样被忽略（适合项目通用内容）
            { icon: <IconIgnore />, label: '.gitignore', cmd: cmdOfRepo(s.repoType, 'ignore_add', { pattern: row.name }), title: t('fs.menu.ignoreGitignoreTitle'), action: () => { s.setIgnoreTarget('gitignore'); s.ignoreFile(row); } },
            // 写入全局忽略——仅本机生效、所有仓库统一，绝不随仓库分发（适合 record.md 等私人文件）
            { icon: <IconIgnore />, label: '~/.gitignore_global', cmd: cmdOfRepo(s.repoType, 'ignore_add_global', { pattern: row.name }), title: t('fs.menu.ignoreGlobalTitle'), action: () => { s.setIgnoreTarget('global'); s.ignoreFile(row); } },
            // 写入仓库本地 exclude——仅本机、仅本仓库，绝不随仓库分发（适合本地测试数据）
            { icon: <IconIgnore />, label: '.git/info/exclude', cmd: cmdOfRepo(s.repoType, 'ignore_add_exclude', { pattern: row.name }), title: t('fs.menu.ignoreExcludeTitle'), action: () => { s.setIgnoreTarget('exclude'); s.ignoreFile(row); } },
          ] : undefined,
          action: s.repoType === 'git' ? undefined : () => s.ignoreFile(row),
        });
        // 移到回收站 / 把该文件移入系统回收站，可从回收站恢复（不影响版本库）
        items.push({ icon: <IconTrash />, label: t('fs.act.deleteDisk'), danger: true, title: t('fs.menu.deleteFileDiskTitle'), action: () => s.onAction('fs-delete', [row.rel]) });
      } else {
        const modified = row.code === 'M' || row.code === 'A' || row.code === 'D' || row.code === 'R' || row.code === 'C';
        if (modified) {
          items.push({ sep: true });
          // 提交此文件
          items.push({ icon: <IconUpload />, label: t('fs.act.commitThisFile'), cmd: cmdOfRepo(s.repoType, 'commit', { msg: '…' }), action: () => s.onAction('commit', [row.rel]) });
          items.push({ icon: <IconRevert />, label: revertName(row.code).label, title: revertName(row.code).title || undefined, cmd: cmdOfRepo(s.repoType, 'revert', { paths: row.rel }), action: () => s.onAction('revert', [row.rel]) });
        }
        // 有版本库内容且非调度中（非 '!' 缺失；A 添加/D 删除调度不显示——各自有"取消添加/撤销删除"）
        if (removableFromRepo(row.code)) {
          items.push({ sep: true });
          // 从版本库移除
          items.push({ icon: <IconClean />, label: t('fs.act.removeFromRepo'), cmd: cmdOfRepo(s.repoType, 'remove_keep', { paths: row.rel }), action: () => s.onAction('delete', [row.rel], true) });
        }
      }
      items.push({ sep: true });
      // M/C（已修改/冲突）文件的「查看内容」与「查看差异」同路（openFile 对有状态文件直接进 diff），不重复显示
      // 查看内容
      if (row.code !== 'M' && row.code !== 'C') items.push({ icon: <IconFile />, label: t('fs.act.viewContent'), action: () => void s.openFile(row.name, row.code, row.rel) });
      // 未版本化(?) 与已添加(A,尚未提交过) 的文件没有历史记录 → 不显示"查看历史"
      // 查看历史
      if (row.code !== '?' && row.code !== 'A') items.push({ icon: <IconHistory />, label: t('fs.act.viewHistory'), cmd: cmdOfRepo(s.repoType, 'view_history', { path: row.rel }), action: () => s.viewHistory(row.rel, row.isDir, ev) });
      if (renameableCode(row.code)) items.push(renameItem(row.code, s.repoType, row.rel, false, s.onAction, s.startRename));
      if (s.repoType === 'svn' && row.code !== '?' && row.code !== 'A') {
        items.push({ sep: true });
        // 锁定
        items.push({ icon: <IconLock />, label: t('fs.act.lock'), action: () => s.svnLock(row.rel, 'lock') });
        // 解锁
        items.push({ icon: <IconUnlock />, label: t('fs.act.unlock'), action: () => s.svnLock(row.rel, 'unlock') });
      }
      // md 文件：可注入文件说明（自定义模块索引）
      if (row.name.toLowerCase().endsWith('.md')) {
        items.push({ sep: true });
        items.push({
          icon: <IconFile />,
          // 注入文件说明…
          label: t('fs.act.injectDesc'),
          // 解析此 md 的「路径 ← 描述」树图/表格，在文件名旁显示说明；仅作用于当前浏览目录及子树，重新注入可更新
          title: t('fs.menu.injectDescTitle'),
          action: () => s.setModuleIndexModal({ md: row.rel }),
        });
      }
    }
  }
  // 远程终端（应用内面板，在服务器执行）：只在文件行提供（目录 = 文件所在目录）。
  // 文件夹行右键不显示——用户明确要求（文件夹可双击进入后再用空白处/文件行终端）。
  if (!row.isDir) {
    const dirOfRow = row.rel.includes('/') ? row.rel.slice(0, row.rel.lastIndexOf('/')) : '';
    // 脚本文件：打开后直接执行；普通文件：只打开面板
    const scriptCmd = scriptRunCommand(row.name);
    const termItems = [
      ...remoteTerminalItem(s, dirOfRow, scriptCmd),
      ...(scriptCmd ? sshTerminalItem(s, dirOfRow, scriptCmd) : []),
    ];
    if (termItems.length) items.push({ sep: true }, ...termItems);
  }
  // 打开方式：只对**磁盘上真实存在的文件**提供 ——
  //   目录没有"用某个程序打开"这回事（该走「打开文件管理器」）；
  //   缺失条目（'!'）磁盘上根本没文件，打开必然失败
  if (!row.isDir && row.code !== '!') {
    items.push({ sep: true });
    if (s.remote) {
      // 远程访问：不能在本机启动外部程序（/api/open-with 属于本机专属）。
      // 只留「下载」；「在新标签页打开」与双击预览/下载重叠且会让 HTML 同源执行脚本，已去掉。
      items.push({
        icon: <IconDownload />,
        label: t('fs.act.download'),
        action: () => {
          window.location.href = `/api/download?path=${encodeURIComponent(row.rel)}`;
        },
      });
    } else {
    // 终端运行只对脚本文件（.bat/.cmd/.sh）显示，与「打开方式」同组。
    // 远程访客看不到服务器桌面终端，服务端也拒绝（localOnly）
    if (!s.remote && isRunnableScript(row.name)) items.push(runScriptItem(row, s));
    const ext = row.name.split('.').pop()!.toLowerCase();
    // 先 push 占位项，程序列表异步取回后按 owIdx 回填它的 submenu。
    // 不能省这一步：组件端要校验 items[owIdx].label === '打开方式…' 才回填，没有占位项就整个静默丢弃
    // （历史上抽出 fileSystem/ 时漏掉过，导致菜单里根本没有这一项）
    // 外部程序只能在应用所在机器上打开：远程访客看不到也操作不了服务器桌面，
    // 因此远程不提供「打开方式…」（应用内编辑/下载不受影响）
    if (!s.remote) {
      items.push({
        icon: <IconExternal />,
        // 打开方式…
        label: t('fs.act.openWith'),
        // 正在检测系统程序…
        submenu: [{ label: t('fs.menu.detectingApps'), action: () => {} }],
      });
    }
    const owIdx = items.length - 1;
    if (!s.remote) void get
      .appsFor(ext)
      .then((r) => {
        const appItems: CtxMenuItem[] = (r.apps ?? []).map((a) => ({
          label: a.name,
          icon: <AppIcon icon={a.icon} />,
          action: () => {
            void post
              .openWith(row.rel, a.exec)
              // 已打开
              .then((x) => s.onToast(x.message ?? t('fs.menu.opened'), !x.ok))
              // 打开失败: {msg}
              .catch((er: Error) => s.onToast(t('fs.menu.openFailed', { msg: er.message }), true));
          },
        }));
        const chooseItems: CtxMenuItem[] = r.chooseOpen
          ? [
              {
                // 选择其他应用…
                label: t('fs.menu.chooseApp'),
                icon: <IconExternal />,
                action: () => {
                  void post
                    .openWith(row.rel, r.chooseOpen!)
                    // 已打开
                    .then((x) => s.onToast(x.message ?? t('fs.menu.opened'), !x.ok))
                    // 打开失败: {msg}
                    .catch((er: Error) => s.onToast(t('fs.menu.openFailed', { msg: er.message }), true));
                },
              },
            ]
          : [];
        // 子菜单最多列 7 个；其余收进「更多…」——点击后在同一个子菜单里展开全部
        //（右键菜单组件只支持二级子菜单，三级悬浮不支持）
        const subs: CtxMenuItem[] = [
          ...appItems.slice(0, 7),
          ...(appItems.length > 7
            ? [
                {
                  icon: <IconExternal />,
                  // 更多（{n} 个）…
                  label: t('fs.menu.moreApps', { n: appItems.length - 7 }),
                  // 点击后原地展开全部：不关闭菜单/子菜单
                  keepOpen: true,
                  action: () => s.menuPatchItems(owIdx, [...appItems, ...chooseItems]),
                },
              ]
            : []),
          ...chooseItems,
        ];
        // 菜单可能已被关闭（用户快速点走）：由组件端安全补丁
        // 无
        s.menuPatchItems(owIdx, subs.length ? subs : [{ label: t('fs.menu.none'), action: () => {} }]);
      })
      .catch(() => {
        // 取程序列表失败（接口异常/超时）：别让它永远停在「正在检测系统程序…」
        // 无
        s.menuPatchItems(owIdx, [{ label: t('fs.menu.none'), action: () => {} }]);
      });
    }
  }
  // 剪贴板搬运（所有条目都有，含树冲突/缺失行——复制走的是磁盘路径，与版本库状态无关）；
  // 目录额外能当粘贴落点。放在尾部分组，与「复制完整路径」这类路径工具在一起
  items.push({ sep: true });
  items.push(...clipItems([row], s));
  if (row.isDir) items.push(...pasteItem(s, row.rel));
  items.push({
    icon: <IconCopy />,
    // 复制完整路径
    label: t('fs.act.copyPath'),
    action: () => {
      const abs = absPath(s.root, row.rel);
      // 完整路径已复制
      void copyText(abs).then((ok) => s.onToast(ok ? t('fs.menu.pathCopied') : t('fs.menu.copyFailed'), !ok));
    },
  });
  items.push({
    icon: <IconFile />,
    // 复制文件名
    label: t('fs.act.copyName'),
    action: () => {
      // 文件名已复制
      void copyText(row.name).then((ok) => s.onToast(ok ? t('fs.menu.nameCopied') : t('fs.menu.copyFailed'), !ok));
    },
  });
  // 稍后看：把这个文件/目录挂到右侧胶囊（目录为书签式，点胶囊在父目录中选中；文件点胶囊打开预览）；
  // 放在整个菜单最后
  if (s.root) {
    items.push({ sep: true });
    items.push({
      icon: <IconLater />,
      label: t('fs.session.later'),
      action: (e) => {
        const key = `${s.root}:${row.rel}`;
        // 记下当前列表的浏览位置（目录 + 滚动），点胶囊恢复时一起还原
        const pos = loadListPos(s.root!);
        addSession({
          kind: row.isDir ? 'dir' : 'file',
          root: s.root!,
          type: s.repoType,
          rel: row.rel,
          name: row.name,
          mode: 'raw',
          listDir: pos?.dir,
          listScroll: pos?.scrollTop,
          ts: Date.now(),
        });
        // 从文件/文件夹那一行的位置起飞（右键菜单点在行上，但起点应是文件本身）；行找不到时退回点击位置
        const rowRect = findRowEl(row.rel)?.getBoundingClientRect();
        flyToSessionPill(
          rowRect
            ? { x: rowRect.left + rowRect.width / 2, y: rowRect.top + rowRect.height / 2 }
            : e
              ? { x: e.clientX, y: e.clientY }
              : { x: window.innerWidth - 80, y: window.innerHeight / 2 },
          key,
        );
      },
    });
  }
  // 压缩/解压：磁盘上存在且非树冲突的条目才给（缺失 '!' 磁盘上没文件）
  if (row.code !== '!' && !row.treeConflicted) {
    items.push(...archiveItems([{ rel: row.rel, name: row.name, isDir: row.isDir }], s));
  }
  return items;
}
