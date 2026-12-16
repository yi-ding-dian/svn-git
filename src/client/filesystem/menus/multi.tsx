/** 右键菜单子域 · 多选菜单（按选中条目的版本库状态分组：提交/还原/添加/回收站/复制剪切/压缩…）。 */
import { t } from '../../../shared/i18n/index.js';
import { absPath } from '../../shared/utils.js';
import { cmdOfRepo } from '../../shared/cmd-preview.js';
import { IconUpload, IconCopy, IconFile, IconPlus, IconRevert, IconClean, IconTrash, IconRename } from '../../ui/icons.js';
import type { CtxMenuItem } from '../../ui/context-menu.js';
import { multiRevertName, removableFromRepo, joinPaths } from '../utils.js';
import { copyText } from '../../shared/clipboard.js';
import { archiveItems, clipItems, type MenuServices } from './shared.js';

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

/** 「复制文件名（{n} 项）」菜单项（多选菜单：每行一个名字，方便批量贴到文档/聊天） */
function copyNamesItem(tArr: { name: string }[], s: MenuServices): CtxMenuItem {
  return {
    icon: <IconFile />,
    // 复制文件名（{n} 项）
    label: t('fs.menu.copyNameN', { n: tArr.length }),
    action: () => {
      const names = tArr.map((x) => x.name).join('\n');
      // 已复制 {n} 个文件名
      void copyText(names).then((ok) => s.onToast(ok ? t('fs.menu.namesCopied', { n: tArr.length }) : t('fs.menu.copyFailed'), !ok));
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
    items.push(copyNamesItem(tArr, s));
    items.push(...archiveItems(tArr.map((x) => ({ rel: x.rel, name: x.name, isDir: x.isDir })), s));
    if (tArr.length > 1) {
      items.push({ icon: <IconRename />, label: t('fs.batchRename.title'), action: () => s.startBatchRename(tArr.map((x) => ({ rel: x.rel, name: x.name, isDir: x.isDir, code: x.code }))) });
    }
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
  items.push(copyNamesItem(tArr, s));
  // 压缩/解压：磁盘上存在的条目才有意义（缺失 '!' 与树冲突项不参与）
  items.push(
    ...archiveItems(
      tArr.filter((x) => x.code !== '!' && !x.treeConflicted).map((x) => ({ rel: x.rel, name: x.name, isDir: x.isDir })),
      s,
    ),
  );
  if (tArr.length > 1) {
    items.push({ icon: <IconRename />, label: t('fs.batchRename.title'), action: () => s.startBatchRename(tArr.map((x) => ({ rel: x.rel, name: x.name, isDir: x.isDir, code: x.code }))) });
  }
  return items;
}

