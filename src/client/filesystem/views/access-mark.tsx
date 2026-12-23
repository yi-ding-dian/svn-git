/** 只读/不可读小标记（列表、树、网格共用）：
 *  条目不可写（readable !== false && writable === false）显示灰色「只读」；
 *  不可读显示红色「不可读」；都可则什么都不渲染。悬浮提示说明后果。 */
import React from 'react';
import { Tooltip } from '../../ui/tooltip.js';
import { t } from '../../../shared/i18n/index.js';

export function AccessMark(props: { readable?: boolean; writable?: boolean; isDir?: boolean }) {
  const unreadable = props.readable === false;
  const readOnly = !unreadable && props.writable === false;
  if (!unreadable && !readOnly) return null;
  const label = unreadable ? t('fs.access.unreadable') : t('fs.access.readOnly');
  const tip = unreadable
    ? t(props.isDir ? 'fs.access.unreadableDirTip' : 'fs.access.unreadableFileTip')
    : t(props.isDir ? 'fs.access.readOnlyDirTip' : 'fs.access.readOnlyFileTip');
  return (
    <Tooltip content={tip}>
      <span className={`access-mark${unreadable ? ' unreadable' : ''}`}>{label}</span>
    </Tooltip>
  );
}
