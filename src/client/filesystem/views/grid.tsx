/** 文件系统视图 · 网格模式（fs 拆分批次 3）：网格卡片 + 悬浮信息卡片（tip） */
import React from 'react';
import { t } from '../../../shared/i18n/index.js';
import { CODE_DESC, codeRank, type FsEntry } from '../../shared/api.js';
import { formatFileSize } from '../../shared/format-size.js';
import { CodeBadge, DirBadge, SymlinkMark, TreeConflictBadge, symlinkTip, type TreeConflictState } from '../badges.js';
import { GridIcon, IconLock } from '../../ui/icons.js';
import { Tooltip } from '../../ui/tooltip.js';
import { ThumbIcon } from './thumb.js';
import { AccessMark } from './access-mark.js';

/** 网格卡片（图标+状态角标+名称+大小；目录状态字母最多显示 2 个） */
export function GridItem(props: {
  entry: FsEntry;
  rel: string;
  focused: boolean;
  multi: boolean;
  searchHit: boolean;
  pulse: boolean;
  /** 该条目正在剪贴板里等待剪切粘贴：半透明显示，提示它随时会从这儿消失 */
  clipCut?: boolean;
  /** 该条目正在被拖动（多选拖动时整批都为真）：同样淡化，让"拖着的是一整批"可见 */
  dragSrc?: boolean;
  /** 拖起本格（应用内移动）：拖哪些条目由上层决定（选中一批或就它自己） */
  onDragStart?: (ev: React.DragEvent) => void;
  onDragEnd?: () => void;
  /** 就地重命名中：名字位置换成这个输入框（节点与行为由上层给） */
  renaming?: React.ReactNode;
  locked: boolean;
  rowRef: (el: HTMLDivElement | null) => void;
  onMouseEnter: (ev: React.MouseEvent) => void;
  onMouseLeave: () => void;
  onClick: (ev: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (ev: React.MouseEvent) => void;
  locateBadge: (rel: string, code: string) => void;
  /** 树冲突角标（undefined = 不是冲突）：有冲突就**只显示 ⚠**，让 M/A/D 与变更数让位——
   *  那些字母多半是子项状态聚合上来的（跟条目自身无关），冲突没解决前也没有操作性意义；
   *  明细在悬浮卡里照常给出。inner = 目录内部有冲突（不是它自己） */
  tc?: { state: TreeConflictState; inner?: boolean; innerCount?: number };
  /** 拖拽悬停在本格子（仅目录可投放）：高亮提示落点 */
  dropHover?: boolean;
  /** 该文件在编辑器里有未保存草稿（磁盘上的大小不含它，需明确标出来） */
  draft?: boolean;
  /** false = 文件夹项目（无版本控制）：不渲染状态角标与变更数 */
  statusEnabled?: boolean;
  /** 目录总大小展示文本（异步统计：''/…/12.3 MB/12.3 MB+）；目录项才有 */
  dirSizeText?: string;
}) {
  const e = props.entry;
  const dirCodes =
    e.isDir && e.codes && e.codes.length > 2
      ? [...e.codes].sort((a, b) => codeRank(b) - codeRank(a)).slice(0, 2)
      : e.codes;
  return (
    <div
      data-fs-rel={props.rel} /* 动画域（animations）按它定位行（丢出/盖章/扫过等） */
      data-dir-rel={e.isDir ? props.rel : undefined} /* 拖入落点：容器按事件委托读它 */
      draggable={!props.renaming} /* 就地改名时不可拖：否则输入框里没法用鼠标选中文字 */
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      className={`grid-item ${props.focused || props.multi ? 'selected' : ''} ${props.searchHit ? 'search-hit' : ''}${props.pulse ? ' file-pulse' : ''}${e.miss ? ' miss' : ''}${e.linkBroken ? ' link-broken' : ''}${props.dropHover ? ' dir-drop-hover' : ''}${props.clipCut ? ' clip-cut' : ''}${props.dragSrc ? ' drag-src' : ''}`}
      ref={props.rowRef}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
      onClick={props.onClick}
      onDoubleClick={props.onDoubleClick}
      onContextMenu={props.onContextMenu}
    >
      <span className="grid-icon-wrap">
        {/* 图片格：原地换成该图自己的缩略图（仍是 40px，角标定位与整格节奏不变）；
            非图片/缺失/过大/加载失败 → 还是原来那个类型大图标 */}
        <ThumbIcon
          rel={props.rel}
          name={e.name}
          size={e.size}
          mtime={e.mtime}
          isDir={e.isDir}
          miss={e.miss}
          box="40px"
          fallback={<GridIcon isDir={e.isDir} name={e.name} />}
        />
        <span className="grid-badge">
          {props.statusEnabled === false ? null : (
            <>
              {props.tc ? (
                <TreeConflictBadge
                  state={props.tc.state}
                  inner={props.tc.inner}
                  innerCount={props.tc.innerCount}
                  onClick={() => props.locateBadge(props.rel, 'TC')}
                />
              ) : e.isDir ? (
                <DirBadge codes={dirCodes} onBadgeClick={(code) => props.locateBadge(props.rel, code)} />
              ) : (
                <CodeBadge code={e.code} />
              )}
              {/* {n} 项有变更 */}
              {!props.tc && e.isDir && e.count ? <span className="grid-count" title={t('fs.countChangedTip', { n: e.count })}>{e.count}</span> : null}
              {props.locked && <IconLock size={13} />}
            </>
          )}
        </span>
      </span>
      <Tooltip content={e.origPath ? t('fs.movedFrom', { path: e.origPath }) : ''}>
        <span
          className={`grid-name ${e.isDir ? 'dir' : ''}`}
          // 重命名标出来源：网格里只显示新名字，光看名字看不出从哪移过来的
          // 从 {path} 移动/重命名而来
        >
          {props.renaming ?? e.name}
          {!props.renaming && e.isSymlink && <SymlinkMark target={e.linkTarget} broken={e.linkBroken} showTooltip={false} />}
        </span>
      </Tooltip>
      <AccessMark readable={e.readable} writable={e.writable} isDir={e.isDir} />
      {!e.isDir ? (
        <span className="dim small nowrap">
          {e.linkBroken ? <span style={{ color: 'var(--err)' }}>{t('fs.symlink.broken')}</span> : formatFileSize(e.size)}
          {/* 磁盘大小 + 「未保存」：草稿只在本机，大小列不能代表编辑中的内容 */}
          {props.draft && <span className="draft-mark" title={t('fs.draft.tip')}> · {t('fs.draft.mark')}</span>}
        </span>
      ) : props.dirSizeText ? (
        <span className="dim small nowrap">{props.dirSizeText}</span>
      ) : null}
    </div>
  );
}

export interface TipData {
  x: number;
  y: number;
  name: string;
  isDir?: boolean;
  count?: number;
  size?: number;
  mtime?: string;
  /** 权限符号串（-rw-r--r-- / drwxr-xr-x）；Windows 上无 */
  perm?: string;
  /** 所有者 user:group；Windows 上无 */
  owner?: string;
  /** 权限数字（0o644）；Windows 上无 */
  mode?: number;
  /** 目录总大小展示文本（异步统计结果；文件用 size，目录用这个） */
  dirSizeText?: string;
  /** 注入描述（module-index 的「路径 ← 描述」）：悬浮卡里显示（最多 4 行，超出省略） */
  desc?: string;
  code?: string;
  codes?: string[];
  /** 磁盘上已缺失：悬浮卡第一行提示可还原 */
  miss?: boolean;
  /** 编辑器里有未保存草稿（磁盘上没有这些内容） */
  draft?: boolean;
  /** 符号链接（linkBroken = 目标不存在）：悬浮卡显示目标路径 */
  isSymlink?: boolean;
  linkTarget?: string;
  linkBroken?: boolean;
  /** 独立检出的工作副本：父工作副本未跟踪它，状态按它自己的工作副本显示 */
  nestedWc?: boolean;
  /** 树冲突（undefined = 不是冲突）；tcItem 带复制源明细（该目录是从哪个版本复制来的） */
  tc?: { state: TreeConflictState; inner?: boolean; innerCount?: number };
  tcItem?: { fromRev?: string; fromAuthor?: string; fromDate?: string };
}

/** 悬浮卡的冲突描述：分"自身冲突 / 目录内部有冲突"两种口吻——后者要说清条数，别让人以为该目录本身有问题 */
function tcText(tc: { state: TreeConflictState; inner?: boolean; innerCount?: number }): string {
  // 服务器上已删除 / 服务器上仍在 / 未查到服务器状态
  const stateText = tc.state === 'missing' ? t('fs.tc.deleted') : tc.state === 'present' ? t('fs.tc.present') : t('fs.tc.unknown');
  // 树冲突：目录内部有{n}处，{state} / 树冲突：目录内部有若干处，{state}
  if (tc.inner) return tc.innerCount ? t('fs.tc.innerCount', { n: tc.innerCount, state: stateText }) : t('fs.tc.innerSome', { state: stateText });
  // 树冲突：服务器上该路径已删除 / 树冲突：服务器上该路径仍在 / 树冲突：服务器上该路径状态未查
  return tc.state === 'missing' ? t('fs.tc.selfDeleted') : tc.state === 'present' ? t('fs.tc.selfPresent') : t('fs.tc.selfUnknown');
}

/** 网格悬浮信息卡片（列表/树模式已按用户要求去掉悬浮卡，仅网格保留）：彩色状态徽标 + 紧凑描述 */
export function FileTipCard(props: { tip: TipData | null; statusEnabled?: boolean; showChmodHint?: boolean }) {
  const tip = props.tip;
  if (!tip) return null;
  return (
    <div
      style={{
        position: 'fixed',
        left: Math.min(tip.x + 12, window.innerWidth - 300),
        top: Math.min(tip.y + 14, window.innerHeight - 110),
        zIndex: 400,
        background: 'var(--panel)',
        border: '1px solid var(--border)',
        borderRadius: 8,
        boxShadow: '0 4px 16px rgba(0,0,0,.18)',
        padding: '8px 10px',
        fontSize: 12,
        maxWidth: 280,
        pointerEvents: 'none',
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {tip.name}
        {/* （{n} 项有变更） */}
        {tip.count ? <span className="dim">{t('fs.countChangesParen', { n: tip.count })}</span> : null}
      </div>
      {tip.desc && (
        // 注入描述：网格悬浮卡里显示全文（最多 4 行，超出省略；列表/树在名称旁显示）
        <div
          style={{
            fontSize: 11.5,
            lineHeight: 1.45,
            color: 'var(--text)',
            marginBottom: 4,
            display: '-webkit-box',
            WebkitLineClamp: 4,
            WebkitBoxOrient: 'vertical',
            overflow: 'hidden',
            wordBreak: 'break-word',
          }}
        >
          {tip.desc}
        </div>
      )}
      {tip.nestedWc && (
        // 独立工作副本（不受父工作副本跟踪）
        <div className="dim" style={{ fontSize: 11, marginBottom: 4 }}>{t('fs.tip.nestedWc')}</div>
      )}
      {tip.miss && (
        // 文件已在磁盘上缺失，右键可还原
        <div style={{ color: 'var(--danger)', marginBottom: 4 }}>{t('fs.missFileHint')}</div>
      )}
      {tip.draft && (
        // 编辑器中有未保存的修改，打开文件并保存后才写入磁盘
        <div style={{ color: 'var(--warn)', marginBottom: 4 }}>{t('fs.draft.tip')}</div>
      )}
      {props.statusEnabled === false ? null : tip.tc ? (
        <>
          <div style={{ color: tip.tc.state === 'missing' ? 'var(--err)' : tip.tc.state === 'present' ? 'var(--warn)' : 'var(--dim)', marginBottom: 4 }}>
            {tcText(tip.tc)}
            {tip.tcItem?.fromRev && (
              <span className="dim">
                {/* （复制自 r{rev} {author} {date}） */}
                {t('fs.tc.copiedFrom', { rev: tip.tcItem.fromRev, author: tip.tcItem.fromAuthor ?? '', date: tip.tcItem.fromDate ?? '' })}
              </span>
            )}
          </div>
          {/* 冲突时不再显示 M/A/D 徽标：那些字母多数是子项状态聚合来的（跟条目自身无关），
              在"必须先定夺去留"的语境下只会误导。换成一句"该怎么办"更实在。
              注意：树冲突的"放弃本地添加"会**连本地文件一起删**（要接受服务器那个删除），
              跟普通 added 目录"只取消登记、文件保留"不一样，别写错 */}
          <div className="dim" style={{ fontSize: 11, marginBottom: 4 }}>
            {tip.tc.inner
              // 点进该目录逐条处理
              ? t('fs.tc.innerGuide')
              : tip.codes?.includes('A') === true
                // 右键可接受服务器的删除：本地文件会一并删除
                ? t('fs.tc.acceptGuide')
                // 右键可放弃本地修改：文件回到版本库内容
                : t('fs.tc.revertGuide')}
          </div>
        </>
      ) : (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
          {tip.codes && tip.codes.length > 0 &&
            [...tip.codes]
              .sort((a, b) => codeRank(b) - codeRank(a))
              .map((c) => (
                <span key={c} style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                  <CodeBadge code={c} />
                  <span>{CODE_DESC[c]?.() ?? c}</span>
                </span>
              ))}
          {(!tip.codes || tip.codes.length === 0) && tip.code !== undefined && tip.code !== '' && tip.code !== ' ' && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <CodeBadge code={tip.code} />
              <span>{CODE_DESC[tip.code]?.() ?? tip.code}</span>
            </span>
          )}
          {(!tip.codes || tip.codes.length === 0) && (!tip.code || tip.code === '' || tip.code === ' ') && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
              <CodeBadge code={''} />
              {/* 干净 */}
              <span>{t('fs.clean')}</span>
            </span>
          )}
        </div>
      )}
      {((!tip.isDir && (tip.size !== undefined || tip.mtime)) || (tip.isDir && tip.dirSizeText)) && (
        <div className="dim" style={{ fontSize: 11, marginBottom: 4 }}>
          {tip.isDir
            ? tip.dirSizeText
            : `${tip.size !== undefined ? (tip.linkBroken ? t('fs.symlink.broken') : formatFileSize(tip.size)) : ''}${tip.size !== undefined && tip.mtime ? ' · ' : ''}${tip.mtime ?? ''}`}
        </div>
      )}
      {/* 符号链接：完整目标路径（失效链接标红说明） */}
      {tip.isSymlink && (
        <div style={{ fontSize: 11, marginBottom: 4, wordBreak: 'break-all', color: tip.linkBroken ? 'var(--err)' : 'var(--dim)' }}>
          {symlinkTip(tip.linkTarget, tip.linkBroken)}
        </div>
      )}
      {/* 权限位 / 所有者（Linux/WSL；Windows 上没有这两个字段） */}
      {(tip.perm || tip.owner) && (
        <div className="dim" style={{ fontSize: 11, marginBottom: 4 }}>
          {tip.perm}
          {tip.perm && tip.owner ? ' · ' : ''}
          {tip.owner}
        </div>
      )}
      {/* 缺失条目才提示右键可还原；「双击进入/查看」是常识，不再占一行 */}
      {tip.miss && <div className="dim" style={{ fontSize: 11 }}>{t('fs.rightClickRestore')}</div>}
      {/* 改权限操作频率低，不在网格/右键另加入口；提示切到列表/树视图用详情卡片操作 */}
      {props.showChmodHint && (
        <div className="dim" style={{ fontSize: 11, marginTop: tip.miss ? 2 : 0 }}>{t('fs.tip.chmodHint')}</div>
      )}
    </div>
  );
}
