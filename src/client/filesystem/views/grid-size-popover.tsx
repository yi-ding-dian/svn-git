/** 网格图标大小选择气泡：鼠标悬浮/点击「浏览」按钮时弹出，三档 小 / 中 / 大。 */
import React from 'react';
import { t } from '../../../shared/i18n/index.js';

export type GridSize = 's' | 'm' | 'l';

const OPTS: { key: GridSize; box: number; label: () => string }[] = [
  { key: 's', box: 12, label: () => t('fs.toolbar.gridSizeS') },
  { key: 'm', box: 18, label: () => t('fs.toolbar.gridSizeM') },
  { key: 'l', box: 24, label: () => t('fs.toolbar.gridSizeL') },
];

export function GridSizePopover(props: {
  current: GridSize;
  x: number;
  y: number;
  onPick: (size: GridSize) => void;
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
    </div>
  );
}
