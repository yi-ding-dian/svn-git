/** 预览顶部「编辑 / 其他方式打开」的程序选择菜单：
 *  按扩展名探测可选外部程序 + 系统默认程序 + 选择其他应用。
 *  办公文档只读预览没有内联编辑：菜单只给外部程序，不出现「直接编辑」。 */
import React, { useEffect, useState } from 'react';
import { t } from '../../../../shared/i18n/index.js';
import { get, post } from '../../../shared/api.js';
import type { CtxMenuItem } from '../../../ui/context-menu.js';
import { AppIcon } from '../../../ui/ui.js';
import { IconExternal, IconRename } from '../../../ui/icons.js';
import type { OfficeFileKind } from '../../../shared/utils.js';

export function useOpenWithMenu(opts: {
  rel: string;
  name: string;
  officeKind: OfficeFileKind | null;
  fileEnc: string;
  fileTruncated: boolean;
  remote?: boolean;
  onError: (msg: string) => void;
  /** 菜单「直接编辑」动作：进入内联编辑 */
  startEdit: () => void;
}) {
  const { rel, name, officeKind, fileEnc, fileTruncated, remote, onError, startEdit } = opts;
  /** 「编辑」的程序选择菜单（null = 未打开） */
  const [editMenu, setEditMenu] = useState<{ x: number; y: number; items: CtxMenuItem[] } | null>(null);

  // 换文件关闭菜单（闭包里是旧文件）
  useEffect(() => {
    setEditMenu(null);
  }, [rel]);

  const openEditMenu = async (ev: React.MouseEvent) => {
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    // 办公文档（PDF/Word/Excel）只读预览、没有正文可内联编辑：菜单只给外部程序
    const canEditInline = !officeKind && !(fileEnc || fileTruncated);
    // 远程共享没有外部程序可选（都要在服务端桌面启动）：菜单里只剩「直接编辑」一项，
    // 点了还要再点一次菜单毫无意义 → 直接进入内联编辑（不可内联编辑时仍弹菜单说明原因）
    if (remote && canEditInline) {
      startEdit();
      return;
    }
    let apps: { name: string; exec: string; icon: string }[] = [];
    let chooseOpen: string | null | undefined;
    try {
      const r = await get.appsFor(ext);
      apps = r.apps ?? [];
      chooseOpen = r.chooseOpen;
    } catch {
      /* 探测失败就只留"系统默认程序"那一项，别把按钮点死 */
    }
    const run = (exec: string) => {
      setEditMenu(null);
      void post
        .openWith(rel, exec)
        .then((x) => {
          // 打开失败
          if (!x.ok) onError(x.message || t('fs.pv.openFailedShort'));
        })
        // 打开失败: {msg}
        .catch((e: Error) => onError(t('fs.menu.openFailed', { msg: e.message })));
    };
    // 外部程序走服务端、在应用所在机器上启动：远程访客看不到也操作不了服务器桌面，
    // 因此远程只保留浏览器内的「直接编辑」。
    const externalItems: CtxMenuItem[] = remote
      ? []
      : [
          {
            icon: <IconExternal />,
            // 用系统默认程序打开
            label: t('fs.pv.openDefaultApp'),
            // 不给内联编辑时得说明原因，别让用户以为是功能坏了
            title: fileTruncated
              // 文件过大（超过 5MB），未读取全文，不支持内联编辑；请用外部程序打开
              ? t('fs.pv.tooLargeNoEdit')
              : fileEnc
                // 该文件是 {enc} 编码，不支持内联编辑（怕改坏原编码）
                ? t('fs.pv.encNoEdit', { enc: fileEnc })
                : undefined,
            action: () => run(''),
          },
          ...(apps.length ? [{ sep: true } as CtxMenuItem] : []),
          // 程序图标与右键「打开方式…」同源（/api/icon 按 .desktop 的 Icon 名查），取不到会回退通用文件图标
          ...apps.slice(0, 6).map((a) => ({ icon: <AppIcon icon={a.icon} />, label: a.name, action: () => run(a.exec) })),
          ...(chooseOpen
            ? [
                { sep: true } as CtxMenuItem,
                // 选择其他应用…
                { icon: <IconExternal />, label: t('fs.menu.chooseApp'), action: () => run(chooseOpen!) },
              ]
            : []),
        ];
    const items: CtxMenuItem[] = [
      // 第一项：工具内直接改（改完就能提交，不用切出去）。
      // **只给"读全了的 UTF-8"**：
      //  ① 非 UTF-8（用户决策）：编码是"不是合法 UTF-8 就当 GB18030"猜出来的 —— 猜错时（日文/繁体/韩文）
      //     内容看着像正常汉字、改完保存却把原编码毁掉；真 GBK 与猜错的在探测层**无法区分**。
      //  ② 超限文件：正文是占位符不是真内容，保存会把占位符写进文件。
      // 两种都只走下面的外部程序（它们认编码更准、也不受我们的大小限制）。
      ...(canEditInline
        ? [
            // ✎ 直接编辑（图标放左侧，与下面各程序的图标列对齐）
            { icon: <IconRename size={14} />, label: t('fs.pv.editHere'), action: startEdit },
            ...(externalItems.length ? [{ sep: true } as CtxMenuItem] : []),
          ]
        : []),
      // 想用外部编辑器时再往下选。**不替用户自动选默认程序**：不少系统上 .md/.txt 默认关联的是
      // 浏览器或只读预览器，直接点下去等于什么也改不了
      ...externalItems,
      // 远程 + 文件不能内联编辑：明确说明，别让用户以为功能坏了
      ...(remote && !canEditInline
        ? [{ icon: <IconExternal />, label: t('fs.pv.externalLocalOnly'), disabled: true }]
        : []),
    ];
    setEditMenu({ x: ev.clientX, y: ev.clientY, items });
  };

  return { editMenu, setEditMenu, openEditMenu };
}
