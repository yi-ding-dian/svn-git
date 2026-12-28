/** 右键菜单子域 · 公共部分：MenuServices 类型 + 多个菜单共用的菜单项（压缩/剪贴板/终端/复制路径）。 */
import type React from 'react';
import { t } from '../../../shared/i18n/index.js';
import { post } from '../../shared/api.js';
import { absPath } from '../../shared/utils.js';
import { IconCopy, IconCut, IconPaste, IconTerminal, IconErr, IconArchive, IconExternal } from '../../ui/icons.js';
import type { CtxMenuItem } from '../../ui/context-menu.js';
import type { Clip, ClipItem } from '../use-file-transfer.js';
import type { Mode } from '../utils.js';
import { copyText } from '../../shared/clipboard.js';


/** 压缩包扩展名（与后端 archiveKindOf 对齐；首版只支持这几种） */
const ARCHIVE_RE = /\.(zip|tar|tar\.gz|tgz)$/i;

/** 压缩/解压入口：单选一个压缩包 → 「解压到…」；其余 → 「压缩…」 */
export function archiveItems(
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
  /** 多选「批量重命名…」：打开批量重命名弹窗 */
  startBatchRename: (items: { rel: string; name: string; isDir: boolean; code: string }[]) => void;
  root?: string;
  setIgnoreTarget: (t: 'gitignore' | 'global' | 'exclude') => void;
  ignoreFile: (t: { code: string; rel: string; name: string; isDir: boolean }) => void;
  setIgnoreModal: (v: { dir: string }) => void;
  setUnignoreAsk: (v: { rel: string; name: string; isDir: boolean }) => void;
  setModuleIndexModal: (v: { md: string }) => void;
  /** 当前路径的注入说明（无则空串）：右键菜单据此显示「添加说明…/修改说明…」 */
  descOf: (rel: string) => string;
  /** 打开单条说明编辑弹窗（写入注入索引） */
  openDescEditor: (target: { rel: string; name: string; desc: string }) => void;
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
export function clipItems(tArr: { rel: string; name: string; isDir: boolean; code: string }[], s: MenuServices): CtxMenuItem[] {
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
export function pasteItem(s: MenuServices, destDir?: string): CtxMenuItem[] {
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
export const isRunnableScript = (name: string): boolean => ['.bat', '.cmd', '.sh'].some((ext) => name.toLowerCase().endsWith(ext));

/** 「终端运行」菜单项：在系统外部终端窗口里跑脚本（不是应用内终端面板——那条通道无 TTY，pause/交互式脚本跑不了）。
 *  与「打开方式」同属系统集成动作，调用方把它排在同一分组里 */
export function runScriptItem(row: { rel: string; name: string }, s: MenuServices): CtxMenuItem {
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

/** 「运行」菜单项：直接启动可执行文件（AppImage / exe / msi；Linux 缺执行位由服务端自动补上）。
 *  与「终端运行」同属系统集成动作，调用方把它排在同一分组里 */
export function runExecutableItem(row: { rel: string; name: string }, s: MenuServices): CtxMenuItem {
  return {
    icon: <IconExternal />,
    // 运行
    label: t('fs.act.runProgram'),
    // 直接运行此程序（Linux 上缺少执行权限时自动补上）
    title: t('fs.menu.runProgramTitle'),
    action: () => {
      void post
        .runExecutable(row.rel)
        // 已运行: {name}
        .then((x) => s.onToast(x.message ?? t('fs.menu.ranExecutable', { name: row.name }), !x.ok))
        // 运行失败: {msg}
        .catch((er: Error) => s.onToast(t('fs.menu.runFailed', { msg: er.message }), true));
    },
  };
}

/** 空白区右键菜单 */
/** 远程终端项：应用内终端面板，命令在**共享主机**上执行（浏览器开不了访客自己的终端）。
 *  只在远程 + 共享明确允许时出现；本机继续用「打开终端」（系统终端）。 */
export function remoteTerminalItem(s: MenuServices, dir: string, run?: string): CtxMenuItem[] {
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
export function sshTerminalItem(s: MenuServices, dir: string, prefill?: string): CtxMenuItem[] {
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
export function scriptRunCommand(name: string): string | undefined {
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
export function copyCurPathItem(s: MenuServices): CtxMenuItem {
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

