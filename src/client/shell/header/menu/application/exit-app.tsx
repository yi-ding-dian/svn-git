/** 退出应用（固定在 ⋯ 左侧最右位，不纳入拖拽定制，防误移/误隐藏）。
 *  远程访问时同一位置改为「离开」：只结束自己的共享会话、释放名额，不关主机服务。 */
import React from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import { IconExit } from '../../../../ui/icons.js';
import type { ToolDef } from '../types.js';

export const exitAppTool: ToolDef = {
  key: 'exit', zone: 'toolbar',
  render: (c) => c.remote
    ? {
        icon: <IconExit />,
        label: t('shell.tool.leaveShared'),
        title: t('shell.tool.leaveSharedTitle'),
        danger: true,
        onClick: c.onLeaveShared ?? c.onExit,
      }
    : {
        icon: <IconExit />,
        label: t('shell.tool.exit'),
        title: t('shell.tool.exitTitle'),
        danger: true,
        onClick: c.onExit,
      },
};
