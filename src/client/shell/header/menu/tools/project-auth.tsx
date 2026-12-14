/** 项目 Git 凭据（固定菜单项）：仅 Git 项目显示。 */
import React from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import { IconLock } from '../../../../ui/icons.js';
import type { FixedMenuEntry } from '../types.js';

export function projectGitAuthEntry(ctx: { closeMenu: () => void; open: () => void }): FixedMenuEntry {
  return {
    icon: <IconLock size={14} />,
    label: t('repo.projAuth.menu'),
    title: t('repo.projAuth.menuTip'),
    action: () => {
      ctx.closeMenu();
      ctx.open();
    },
  };
}
