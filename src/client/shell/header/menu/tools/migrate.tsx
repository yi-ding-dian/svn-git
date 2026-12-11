/** 工作台迁移（固定菜单项）：导出 / 导入迁移文件。仅本机显示（远程共享不允许导出凭据）。 */
import React from 'react';
import { t } from '../../../../../shared/i18n/index.js';
import { IconDownload, IconUpload } from '../../../../ui/icons.js';
import type { FixedMenuEntry } from '../types.js';

export function migrateEntries(ctx: {
  closeMenu: () => void;
  openExport: () => void;
  openImport: () => void;
}): FixedMenuEntry[] {
  return [
    {
      icon: <IconDownload size={14} />,
      label: t('migrate.exportMenu'),
      title: t('migrate.menuTip'),
      action: () => {
        ctx.closeMenu();
        ctx.openExport();
      },
    },
    {
      icon: <IconUpload size={14} />,
      label: t('migrate.importMenu'),
      title: t('migrate.menuTip'),
      action: () => {
        ctx.closeMenu();
        ctx.openImport();
      },
    },
  ];
}
