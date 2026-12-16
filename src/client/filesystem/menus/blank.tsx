/** 右键菜单子域 · 空白区菜单（当前目录层面：更新/提交/历史/终端/新建…）。 */
import { t } from '../../../shared/i18n/index.js';
import { cmdOfRepo } from '../../shared/cmd-preview.js';
import { IconDownload, IconUpload, IconHistory, IconFolder, IconFile, IconTerminal } from '../../ui/icons.js';
import type { CtxMenuItem } from '../../ui/context-menu.js';
import { copyCurPathItem, pasteItem, remoteTerminalItem, sshTerminalItem, type MenuServices } from './shared.js';
import type { FsSortKey } from '../utils.js';

/** 排序方式子菜单（网格/列表共用同一排序状态；树模式不适用）：当前列带 ▲/▼，再点同项翻转方向 */
function sortMenuItems(s: MenuServices): CtxMenuItem[] {
  if (s.mode === 'tree') return [];
  const cols: { key: FsSortKey; label: string }[] = [
    { key: 'name', label: t('fs.list.colName') },
    { key: 'type', label: t('fs.list.colType') },
    { key: 'size', label: t('fs.list.colSize') },
    { key: 'mtime', label: t('fs.list.colMtime') },
  ];
  return [
    {
      label: t('fs.sort.by'),
      submenu: cols.map((c) => ({
        label: `${c.label}${s.sort.key === c.key ? (s.sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}`,
        action: () => s.toggleSort(c.key),
      })),
    },
  ];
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
      items.push(...sortMenuItems(s));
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
    items.push(...sortMenuItems(s));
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

