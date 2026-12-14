/** 账户配置（固定菜单项）：无项目也能打开，配置 Git/SVN 全局凭据与 SSH 密钥。仅本机显示。 */
import React from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import { IconGear } from '../../../../ui/icons.js';
import type { FixedMenuEntry } from '../types.js';

export function accountsEntry(ctx: { closeMenu: () => void; open: () => void }): FixedMenuEntry {
  return {
    icon: <IconGear size={14} />,
    label: t('shell.accounts.menu'),
    title: t('shell.accounts.menuTip'),
    action: () => {
      ctx.closeMenu();
      ctx.open();
    },
  };
}
