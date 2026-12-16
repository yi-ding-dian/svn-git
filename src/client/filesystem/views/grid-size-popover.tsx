/** 「浏览」按钮悬浮气泡：网格图标大小（小/中/大）+ 排序方式（名称/类型/大小/修改时间）。
 *  排序与列表表头共用同一状态（toggleSort / localStorage），点当前列翻转升降序。 */
import React from 'react';
import { t } from '../../../shared/i18n/index.js';
import type { FsSort, FsSortKey } from '../utils.js';

export type GridSize = 's' | 'm' | 'l';

const OPTS: { key: GridSize; box: number; label: () => string }[] = [
  { key: 's', box: 12, label: () => t('fs.toolbar.gridSizeS') },
  { key: 'm', box: 18, label: () => t('fs.toolbar.gridSizeM') },
  { key: 'l', box: 24, label: () => t('fs.toolbar.gridSizeL') },
];

const SORT_OPTS: { key: FsSortKey; label: () => string }[] = [
  { key: 'name', label: () => t('fs.list.colName') },
  { key: 'type', label: () => t('fs.list.colType') },
  { key: 'size', label: () => t('fs.list.colSize') },
  { key: 'mtime', label: () => t('fs.list.colMtime') },
];

export function GridSizePopover(props: {
  current: GridSize;
  sort: FsSort;
  x: number;
  y: number;
  onPick: (size: GridSize) => void;
  onToggleSort: (key: FsSortKey) => void;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  return (
    <div
      className="grid-size-pop"
      style={{ left: props.x, top: props.y }}
      onMouseEnter={props.onMouseEnter}
      onMouseLeave={props.onMouseLeave}
    >
      <div className="grid-size-pop-title">{t('fs.toolbar.gridSizeLabel')}</div>
      <div className="grid-size-pop-opts">
        {OPTS.map((o) => (
          <button
            key={o.key}
            className={`grid-size-opt${props.current === o.key ? ' active' : ''}`}
            onClick={() => props.onPick(o.key)}
          >
            <span className="grid-size-opt-box" style={{ width: o.box, height: o.box }} />
            <span>
              {o.label()}
              {props.current === o.key ? ' ✓' : ''}
            </span>
          </button>
        ))}
      </div>
      <div className="grid-size-pop-sep" />
      <div className="grid-size-pop-title">{t('fs.sort.by')}</div>
      <div className="grid-size-sort-opts">
        {SORT_OPTS.map((c) => {
          const active = props.sort.key === c.key;
          return (
            <button
              key={c.key}
              className={`grid-size-sort-opt${active ? ' active' : ''}`}
              onClick={() => props.onToggleSort(c.key)}
            >
              {c.label()}
              {active && <span className="grid-size-sort-arrow">{props.sort.dir === 'asc' ? '▲' : '▼'}</span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
