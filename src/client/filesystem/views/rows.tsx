/** 文件系统视图 · 树形行渲染（fs 拆分批次 3）：列表/树/过滤树三模式共用的行组件（状态徽标/名称描述/行按钮） */
import React from 'react';
import { t } from '../../../shared/i18n/index.js';
import { formatFileSize } from '../../shared/format-size.js';
import { CodeBadge, DirBadge, SymlinkMark, TreeConflictBadge } from '../badges.js';
import { IconLock, MiniIcon } from '../../ui/icons.js';
import { ThumbIcon } from './thumb.js';
import { AccessMark } from './access-mark.js';
import { statusColor, type VisibleRow } from '../utils.js';

/** 树形行：视觉与交互完全由 props 驱动（回调回 index/Hook 上下文） */
export function TreeRow(props: {
  row: VisibleRow;
  i: number;
  filtered: boolean;
  focused: boolean;
  multi: boolean;
  searchHit: boolean;
  pulse: boolean;
  /** 该条目正在剪贴板里等待剪切粘贴：半透明显示，提示它随时会从这儿消失 */
  clipCut?: boolean;
  /** 该条目正在被拖动（多选拖动时整批都为真）：同样淡化，让"拖着的是一整批"可见 */
  dragSrc?: boolean;
  desc: string | null;
  buttons: React.ReactNode;
  rowRef: (el: HTMLDivElement | null) => void;
  onRowClick: (ev: React.MouseEvent, row: VisibleRow, i: number) => void;
  onDoubleClick: (row: VisibleRow) => void;
  /** 点击目录前的展开/折叠箭头（一次单击切换；行单击不再展开/折叠） */
  onToggleArrow?: () => void;
  onContextMenu: (ev: React.MouseEvent, row: VisibleRow, i: number) => void;
  onMouseEnterRow: (ev: React.MouseEvent, row: VisibleRow) => void;
  onMouseLeaveRow: () => void;
  /** 点击角标定位（状态字母与树冲突 ⚠ 共用；code 为 'TC' 时表示树冲突定位） */
  locateBadge?: (rel: string, code: string) => void;
  /** false = 文件夹项目（无版本控制）：不渲染状态徽标（没有"干净/未版本化"的语义） */
  statusEnabled?: boolean;
  /** 拖拽悬停在本行（仅目录可投放）：高亮提示落点 */
  dropHover?: boolean;
  /** 拖起本行（应用内移动）：拖哪些条目由上层决定（选中一批或就它自己） */
  onDragStart?: (ev: React.DragEvent) => void;
  onDragEnd?: () => void;
  /** 就地重命名中：名字位置换成这个输入框（节点与行为由上层给） */
  renaming?: React.ReactNode;
  /** 该文件在编辑器里有未保存草稿（磁盘上的大小不含它，需明确标出来） */
  draft?: boolean;
}) {
  const { row } = props;
  return (
    <div
      ref={props.rowRef}
      data-fs-rel={row.rel} /* 动画域（animations）按它定位行（丢出/盖章/扫过等） */
      data-dir-rel={row.isDir ? row.rel : undefined} /* 拖入落点：容器按事件委托读它 */
      draggable={!props.renaming} /* 就地改名时不可拖：否则输入框里没法用鼠标选中文字 */
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      className={`tree-row ${props.searchHit ? 'search-hit' : ''}${props.pulse ? ' file-pulse' : ''}${row.miss ? ' miss' : ''}${row.linkBroken ? ' link-broken' : ''}${props.dropHover ? ' dir-drop-hover' : ''}${props.clipCut ? ' clip-cut' : ''}${props.dragSrc ? ' drag-src' : ''}`}
      style={{
        paddingLeft: 8 + row.depth * 18,
        background: props.focused || props.multi ? 'var(--panel2)' : undefined,
        outline: props.focused ? '1px solid var(--accent)' : props.multi ? '1px solid var(--accent)' : undefined,
      }}
      onMouseEnter={(ev) => props.onMouseEnterRow(ev, row)}
      onMouseLeave={props.onMouseLeaveRow}
      onClick={(ev) => props.onRowClick(ev, row, props.i)}
      onDoubleClick={() => props.onDoubleClick(row)}
      onContextMenu={(ev) => props.onContextMenu(ev, row, props.i)}
    >
      {/* 有树冲突就只显示 ⚠：字母（多半是子项聚合来的）与变更数让位，明细在悬浮/右键里。
          ⚠ 可点击：像 M/A 角标一样带用户去定位（自身冲突→它自己；内部冲突→跳进去逐个找） */}
      {props.statusEnabled === false ? null : row.tc ? (
        <TreeConflictBadge
          state={row.tc.state}
          inner={row.tc.inner}
          innerCount={row.tc.innerCount}
          onClick={() => props.locateBadge?.(row.rel, 'TC')}
        />
      ) : row.isDir ? (
        <DirBadge codes={row.codes} onBadgeClick={props.locateBadge ? (c) => props.locateBadge!(row.rel, c) : undefined} />
      ) : (
        <CodeBadge code={row.code} />
      )}
      <span
        className={`arrow${row.isDir ? ' arrow-toggle' : ''}`}
        onClick={(ev) => {
          if (!row.isDir) return;
          ev.stopPropagation();
          // 双击箭头只算一次展开/折叠（第二次 click 忽略）
          if (ev.detail > 1) return;
          props.onToggleArrow?.();
        }}
        onDoubleClick={(ev) => {
          if (row.isDir) ev.stopPropagation();
        }}
      >
        {row.isDir ? (row.open ? '▾' : '▸') : ''}
      </span>
      {row.locked && <IconLock size={13} />}
      {/* 图标位：图片=该图自己的缩略图，其余=类型小图标。放 .arrow 之后（.arrow 对文件行是空占位，
          图标搁它前面会离名字 22px 显得掉队）；目录也有文件夹图标，否则目录行名字会比文件行少缩进一截 */}
      <ThumbIcon
        rel={row.rel}
        name={row.name}
        size={row.size}
        mtime={row.mtime}
        isDir={row.isDir}
        miss={row.miss}
        box="1.15em"
        fallback={<MiniIcon isDir={row.isDir} name={row.name} />}
      />
      <span className="fs-name-wrap">
      <span className={`name ${row.isDir ? 'dir' : 'file'}`} style={{ color: statusColor(row.isDir ? row.codes?.[0] : row.code) }}>
        {props.renaming ?? row.name}
        {!props.renaming && row.isSymlink && <SymlinkMark target={row.linkTarget} broken={row.linkBroken} />}
        {/* 磁盘上没有、只存在编辑器草稿里的修改：大小列（0 B 等）照磁盘显示，靠这个标记说明 */}
        {!props.renaming && props.draft && <span className="draft-mark" title={t('fs.draft.tip')}> · {t('fs.draft.mark')}</span>}
        {/* （{n} 项） */}
        {row.count ? <span className="count"> {t('fs.countItems', { n: row.count })}</span> : null}
        {props.desc && (
          <span className="dim small" style={{ marginLeft: 10, maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            · {props.desc}
          </span>
        )}
        {row.miss && (
          <span className="dim small" style={{ marginLeft: 10 }}>
            {/* 已在磁盘上缺失，右键可还原 */}
            · {t('fs.missRowHint')}
          </span>
        )}
      </span>
      <AccessMark readable={row.readable} writable={row.writable} isDir={row.isDir} />
      </span>
      {props.buttons}
      {/* 行数过滤：文件行多一列行数（固定宽度，便于竖着扫大小）；其余模式不显示 */}
      {!row.isDir && row.lines != null && (
        <span className="dim small nowrap" style={{ width: 88, textAlign: 'right' }}>
          {t('fs.line.value', { n: row.lines })}
        </span>
      )}
      {/* 行数模式由 filtered=true 渲染，但仍要展示大小/时间——以是否有 lines 区分。
          大小给固定宽度，否则 "9 B" / "1.2 MB" 长度不同会把行数列推得参差不齐 */}
      {(!props.filtered || row.lines != null) && !row.isDir && (
        <span className="dim small nowrap" style={row.lines != null ? { width: 68, textAlign: 'right' } : undefined}>
          {row.linkBroken ? <span style={{ color: 'var(--err)' }}>{t('fs.symlink.broken')}</span> : formatFileSize(row.size)}
        </span>
      )}
      {(!props.filtered || row.lines != null) && !row.isDir && <span className="dim small nowrap" style={{ width: 110 }}>{row.mtime}</span>}
    </div>
  );
}
