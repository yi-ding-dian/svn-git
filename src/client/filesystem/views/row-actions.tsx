/** 列表/树行尾的操作按钮（diff / 添加 / 忽略 / 还原 / 提交 / 从版本库移除 / 锁定 / 历史）。
 *  纯展示组件：可用性条件与右键菜单保持一致，动作回调由调用方注入。 */
import React from 'react';
import { t } from '../../../shared/i18n/index.js';
import { cmdOfRepo } from '../../shared/cmd-preview.js';
import {
  IconDiff,
  IconRevert,
  IconPlus,
  IconEyeClosed,
  IconCommit,
  IconClean,
  IconLock,
  IconUnlock,
  IconClock,
} from '../../ui/icons.js';
import { Tooltip } from '../../ui/tooltip.js';

/** 行操作按钮（带彩色图标，统一尺寸） */
function ActionBtn(props: {
  icon: React.ReactNode;
  label: string;
  title?: string;
  danger?: boolean;
  primary?: boolean;
  cmd?: string;
  onClick: () => void;
}) {
  return (
    <Tooltip content={props.cmd ? `${props.title ?? props.label}\n${props.cmd}` : props.title ?? props.label}>
      <button
        className={`act-btn ${props.danger ? 'danger' : ''} ${props.primary ? 'primary' : ''}`}
        onClick={props.onClick}
      >
        {props.icon}
        <span>{props.label}</span>
      </button>
    </Tooltip>
  );
}

export function RowActions(props: {
  e: { code: string; isDir: boolean; rel: string; name: string; miss?: boolean };
  repoType: 'svn' | 'git' | 'dir';
  statusEnabled?: boolean;
  onDiff: (rel: string) => void;
  onAction: (op: 'add' | 'revert' | 'delete' | 'commit', rel: string, keep?: boolean) => void;
  onIgnore: (e: { code: string; rel: string; name: string; isDir: boolean }) => void;
  onSvnLock: (rel: string, action: 'lock' | 'unlock') => void;
  onLog: (rel: string, isDir?: boolean) => void;
}) {
  const { e, repoType, statusEnabled } = props;
  /** 命令预览的仓库类型：文件夹项目（dir）没有版本控制命令，收成 null（预览不显示） */
  const cmdRepo = repoType === 'dir' ? null : repoType;
  return (
    <span className="actions" onClick={(ev) => ev.stopPropagation()}>
      {/* diff 仅限版本化文件（文件夹无 diff；未版本化/干净文件无差异可看；缺失文件磁盘无内容） */}
      {e.code !== '' && e.code !== '?' && !e.isDir && !e.miss && (
        // 查看差异
        <ActionBtn icon={<IconDiff />} label="diff" title={t('fs.act.viewDiff')} cmd={cmdOfRepo(cmdRepo, 'diff', { path: e.rel })} onClick={() => props.onDiff(e.rel)} />
      )}
      {/* 缺失条目：还原（svn revert / git checkout 拉回） */}
      {e.code === '!' && (
        // 还原 / 文件已在磁盘上缺失，还原从版本库恢复
        <ActionBtn icon={<IconRevert />} label={t('fs.revert.revert')} title={t('fs.act.restoreMissingFileTitle')} cmd={cmdOfRepo(cmdRepo, 'revert', { paths: e.rel })} onClick={() => props.onAction('revert', e.rel)} />
      )}
      {e.code === '?' && (
        <>
          {/* 添加 */}
          <ActionBtn icon={<IconPlus />} label={t('fs.act.add')} cmd={cmdOfRepo(cmdRepo, 'add', { paths: e.rel })} onClick={() => props.onAction('add', e.rel)} />
          {/* 忽略 / 加入忽略 */}
          <ActionBtn icon={<IconEyeClosed />} label={t('fs.act.ignore')} title={t('fs.act.ignoreTitle')} cmd={cmdOfRepo(cmdRepo, 'ignore_add', { path: e.rel, pattern: '…' })} onClick={() => props.onIgnore(e)} />
        </>
      )}
      {e.isDir && e.code && e.code !== '?' && !e.miss && (
        // 提交 / 提交此目录修改
        <ActionBtn icon={<IconCommit />} label={t('fs.act.commit')} title={t('fs.act.commitDirTitle')} cmd={cmdOfRepo(cmdRepo, 'commit', { msg: '…' })} onClick={() => props.onAction('commit', e.rel)} />
      )}
      {(e.code === 'M' || e.code === 'A' || e.code === 'D' || e.code === 'R') && (
        <>
          {/* 还原 */}
          <ActionBtn icon={<IconRevert />} label={t('fs.revert.revert')} cmd={cmdOfRepo(cmdRepo, 'revert', { paths: e.rel })} onClick={() => props.onAction('revert', e.rel)} />
          {/* 从版本库移除 */}
          <ActionBtn icon={<IconClean />} label={t('fs.act.removeFromRepo')} cmd={cmdOfRepo(cmdRepo, 'remove_keep', { paths: e.rel })} onClick={() => props.onAction('delete', e.rel, true)} />
        </>
      )}
      {!e.isDir && e.code !== '?' && !e.miss && props.repoType === 'svn' && (
        <>
          {/* 锁定 */}
          <ActionBtn icon={<IconLock />} label={t('fs.act.lock')} onClick={() => props.onSvnLock(e.rel, 'lock')} />
          {/* 解锁 */}
          <ActionBtn icon={<IconUnlock />} label={t('fs.act.unlock')} onClick={() => props.onSvnLock(e.rel, 'unlock')} />
        </>
      )}
      {/* 历史 */}
      {!e.isDir && e.code !== '?' && statusEnabled !== false && <ActionBtn icon={<IconClock />} label={t('fs.act.history')} onClick={() => props.onLog(e.rel, false)} />}
    </span>
  );
}
