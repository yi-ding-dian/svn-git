/** 彩色 SVG 图标库（工具栏用，品牌色渐变，不依赖系统 emoji 字体） */
import React from 'react';

interface IconProps {
  size?: number;
}

/** 文件类型配色（按扩展名）：代码蓝 / 文本绿 / 配置黄 / 图片紫 / 脚本红 / 办公文档品牌色。
 *  GridIcon（大）与 MiniIcon（行内小）共用同一张表——同一文件在网格与列表里颜色一致 */
export function extColor(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  if (/^(c|cpp|h|hpp|cc|js|mjs|cjs|ts|tsx|jsx|py|java|go|rs|cs|vue|svelte)$/.test(ext)) return '#58a6ff';
  if (/^(txt|md|log|rst)$/.test(ext)) return '#3fb950';
  if (/^(json|xml|yml|yaml|ini|conf|cfg)$/.test(ext)) return '#e0b25c';
  if (/^(png|jpg|jpeg|gif|svg|bmp|ico)$/.test(ext)) return '#a371f7';
  if (/^(sh|bat|cmd)$/.test(ext)) return '#f85149';
  // 办公文档品牌色（SVG 内不依赖系统字体,跨平台一致）: 蓝=Word 绿=Excel 橙=PPT 红=PDF
  if (/^(doc|docx|odt)$/.test(ext)) return '#2b579a';
  if (/^(xls|xlsx|csv|ods)$/.test(ext)) return '#217346';
  if (/^(ppt|pptx|odp)$/.test(ext)) return '#d24726';
  if (/^pdf$/.test(ext)) return '#e5484d';
  return '#8b949e';
}

/** 大图标（文件浏览器风格）：文件夹彩色 / 文件按类型配色（打开项目/浏览模式共用） */
export function GridIcon(props: { isDir: boolean; name: string; size?: number }) {
  const s = props.size ?? 40;
  if (props.isDir) {
    return (
      <svg width={s} height={s} viewBox="0 0 48 48">
        <defs>
          <linearGradient id="gi-folder" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f0c36d" />
            <stop offset="1" stopColor="#e8a13c" />
          </linearGradient>
        </defs>
        <path d="M6 14a4 4 0 0 1 4-4h10l4 5h14a4 4 0 0 1 4 4v15a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" fill="url(#gi-folder)" />
      </svg>
    );
  }
  const ext = props.name.split('.').pop()?.toLowerCase() ?? '';
  const color = extColor(props.name);
  // 办公文档角标字母: PDF 用三字母,其余单字母,加强辨识度
  const BADGE = /^pdf$/.test(ext) ? 'PDF' : /^(doc|docx|odt)$/.test(ext) ? 'W' : /^(xls|xlsx|csv|ods)$/.test(ext) ? 'X' : /^(ppt|pptx|odp)$/.test(ext) ? 'P' : null;
  const id = `gi-${ext || 'file'}`;
  return (
    <svg width={s} height={s} viewBox="0 0 48 48">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={color} />
          <stop offset="1" stopColor={color} stopOpacity="0.72" />
        </linearGradient>
      </defs>
      <path d="M10 4h20l8 8v30a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill={`url(#${id})`} />
      <path d="M30 4l8 8h-8z" fill="#ffffff" fillOpacity="0.55" />
      <path d="M14 22h20M14 28h20M14 34h12" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      {BADGE && (
        <text x="24" y="41" textAnchor="middle" dominantBaseline="middle"
          fontFamily="Arial, Helvetica, sans-serif" fontWeight="700" fontSize="7" fill="#ffffff">
          {BADGE}
        </text>
      )}
    </svg>
  );
}

/** 行内小图标（列表/树模式每行图标位，默认 16px）：只画轮廓、不画内部横线与角标字母——
 *  GridIcon 那套细节缩到 16px 会糊成一团。配色与 GridIcon 同源（extColor），
 *  所以同一文件在网格视图与列表视图颜色一致；图片行的真实缩略图加载不了时也回退到它 */
export function MiniIcon(props: { isDir: boolean; name: string; size?: number }) {
  const s = props.size ?? 16;
  if (props.isDir) {
    return (
      <svg width={s} height={s} viewBox="0 0 48 48" style={{ flexShrink: 0 }}>
        <defs>
          <linearGradient id="mi-folder" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f0c36d" />
            <stop offset="1" stopColor="#e8a13c" />
          </linearGradient>
        </defs>
        <path d="M6 14a4 4 0 0 1 4-4h10l4 5h14a4 4 0 0 1 4 4v15a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" fill="url(#mi-folder)" />
      </svg>
    );
  }
  const ext = props.name.split('.').pop()?.toLowerCase() ?? '';
  const color = extColor(props.name);
  const id = `mi-${ext || 'file'}`;
  return (
    <svg width={s} height={s} viewBox="0 0 48 48" style={{ flexShrink: 0 }}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={color} />
          <stop offset="1" stopColor={color} stopOpacity="0.72" />
        </linearGradient>
      </defs>
      <path d="M10 4h20l8 8v30a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill={`url(#${id})`} />
      <path d="M30 4l8 8h-8z" fill="#ffffff" fillOpacity="0.55" />
    </svg>
  );
}

/** 齿轮：Git 信息与配置 */
export function IconGear({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

/** 分支：经典 git 分支图形（SVN 紫 → GIT 橙 渐变主干） */
export function IconBranch({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-branch" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8a2be2" />
          <stop offset="1" stopColor="#e85d26" />
        </linearGradient>
      </defs>
      <path d="M8 2.5v7.5" stroke="url(#ic-branch)" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M8 10c0 4.2 8 2.6 8 6.6v3.2" stroke="url(#ic-branch)" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      <circle cx="8" cy="2.5" r="2.5" fill="#e85d26" />
      <circle cx="8" cy="11" r="2.8" fill="#8a2be2" />
      <circle cx="16" cy="20.8" r="2.5" fill="#3fb950" />
    </svg>
  );
}

/** 标签：彩色菱形标签 */
export function IconTag({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-tag" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#58a6ff" />
          <stop offset="1" stopColor="#a371f7" />
        </linearGradient>
      </defs>
      <path d="M4.5 4.5h6.5L20.5 14 14 20.5 4.5 11z" fill="url(#ic-tag)" stroke="none" />
      <circle cx="9.5" cy="9.5" r="2" fill="#ffffff" />
    </svg>
  );
}

/** Stash：彩色收纳箱 */
export function IconStash({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-stash" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#e0b25c" />
          <stop offset="1" stopColor="#b8860b" />
        </linearGradient>
      </defs>
      <path d="M4 7.5 6 4.5h12l2 3v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" fill="url(#ic-stash)" />
      <path d="M4 7.5h16" stroke="#8a6d1a" strokeWidth="1.6" />
      <path d="M8.5 11h7" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** 新建仓库：绿色圆 + 白加号 */
export function IconPlus({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-plus" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#3fb950" />
          <stop offset="1" stopColor="#1a7f37" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="10" fill="url(#ic-plus)" />
      <path d="M12 7v10M7 12h10" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

/** 清理：彩色垃圾桶 */
export function IconClean({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-clean" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f85149" />
          <stop offset="1" stopColor="#b62324" />
        </linearGradient>
      </defs>
      <path d="M5 6h14l-1.2 14a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8z" fill="url(#ic-clean)" />
      <path d="M3.5 6h17" stroke="#b62324" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M9 2.8h6l1 3.2H8z" fill="#e0b25c" />
      <path d="M10 10.5v6M14 10.5v6" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** 垃圾桶（移到回收站）：盖 + 桶身 + 竖纹，蓝色系表「可恢复」 */
/** 删除：红色垃圾桶（危险操作统一用红色，避免和普通蓝色操作混淆） */
export function IconTrash({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-trash" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#f85149" />
          <stop offset="1" stopColor="#da3633" />
        </linearGradient>
      </defs>
      <path d="M8.5 3h7l.8 2H20v2H4V5h3.7z" fill="url(#ic-trash)" />
      <path d="M6 8.2h12l-1 12A1.9 1.9 0 0 1 15.1 22H8.9A1.9 1.9 0 0 1 7 20.2z" fill="url(#ic-trash)" />
      <path d="M10.2 11.5v7M13.8 11.5v7" stroke="#ffffff" strokeWidth="1.5" strokeLinecap="round" opacity=".9" />
    </svg>
  );
}

/** 打开项目：彩色文件夹 */
export function IconFolder({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-folder" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f0c36d" />
          <stop offset="1" stopColor="#e8a13c" />
        </linearGradient>
      </defs>
      <path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h5l2 2.5h8A1.5 1.5 0 0 1 21 8v10.5A1.5 1.5 0 0 1 19.5 20h-15A1.5 1.5 0 0 1 3 18.5z" fill="url(#ic-folder)" />
    </svg>
  );
}

/** 压缩包（压缩/解压菜单用）：纸箱色 + 中间拉链条 */
export function IconArchive({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-archive" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#c9a86a" />
          <stop offset="1" stopColor="#9a7736" />
        </linearGradient>
      </defs>
      <rect x="3" y="4" width="18" height="16" rx="1.5" fill="url(#ic-archive)" />
      <rect x="9.5" y="4" width="5" height="9" fill="#f5efe0" opacity="0.9" />
      <rect x="10.5" y="5.5" width="3" height="2" rx="0.5" fill="#9a7736" />
      <rect x="10.5" y="9" width="3" height="2" rx="0.5" fill="#9a7736" />
    </svg>
  );
}

/** 调色盘（「自定义配色」入口）：原来用的是 emoji 🎨——没装彩色 emoji 字体的桌面上会渲染成
 *  灰扑扑的单色（用户实报"能不能改成彩色的"）。自绘 SVG：木色盘身 + 四个彩色颜料点，
 *  与 folder/plus 那几个图标同一路子，也不依赖系统字体 */
export function IconPalette({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: '-2px', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-palette" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#d9b04a" />
          <stop offset="1" stopColor="#a97c1a" />
        </linearGradient>
      </defs>
      <path
        d="M12 2.6C6.7 2.6 2.4 6.9 2.4 12.1S6.7 21.6 12 21.6c1.3 0 2.2-1 2.2-2.2 0-.6-.2-1.1-.6-1.5-.3-.4-.5-.9-.5-1.4 0-1.2 1-2.2 2.2-2.2h2.4c2.9 0 5.5-2.4 5.5-5.5 0-3.5-4.9-6.2-11.2-6.2z"
        fill="url(#ic-palette)"
      />
      <circle cx="7.1" cy="11.9" r="1.6" fill="#e5484d" />
      <circle cx="10.3" cy="7.3" r="1.6" fill="#f5a623" />
      <circle cx="15.6" cy="7.8" r="1.6" fill="#2f9e44" />
      <circle cx="17.7" cy="12.7" r="1.6" fill="#3b82f6" />
    </svg>
  );
}

/** 刷新：蓝绿循环箭头 */
export function IconRefresh({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-refresh" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#58a6ff" />
          <stop offset="1" stopColor="#3fb950" />
        </linearGradient>
      </defs>
      <path d="M20 12a8 8 0 1 1-2.3-5.6" stroke="url(#ic-refresh)" strokeWidth="2.6" strokeLinecap="round" fill="none" />
      <path d="M20 3.5v4h-4" stroke="#58a6ff" strokeWidth="2.4" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** 退出登录：门框 + 向外箭头（log-out 语义；currentColor 跟随按钮文字色——红按钮里就是红的）。
 *  （原先用 🚪 emoji：视觉主体是"一扇门"，不像"退出"，用户实报） */
export function IconLogout({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M16 17l5-5-5-5M21 12H9" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** SVN 登录：金色钥匙 */
export function IconLogin({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-login" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#e0b25c" />
          <stop offset="1" stopColor="#a371f7" />
        </linearGradient>
      </defs>
      <circle cx="8" cy="14" r="5.5" fill="none" stroke="url(#ic-login)" strokeWidth="2.6" />
      <path d="M12 12l8.5-8.5M16.5 8l2.5-2.5M14 10.5l2-2" stroke="#a371f7" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

/** diff：蓝色左右箭头对比 */
export function IconDiff({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M8 7l-4 4 4 4M16 7l4 4-4 4" stroke="#58a6ff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M13 4l-2 16" stroke="#a371f7" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** 还原：橙色撤销箭头 */
export function IconRevert({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M8 5L4 9l4 4" stroke="#e0b25c" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M4 9h9a6 6 0 0 1 0 12h-3" stroke="#e0b25c" strokeWidth="2.2" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** 重命名/移动：紫色铅笔 */
export function IconRename({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M4 20l1.3-4.3L15.5 5.5a2.1 2.1 0 0 1 3 3L8.3 18.7 4 20z" stroke="#a371f7" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M13.8 7.2l3 3" stroke="#a371f7" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** 历史：蓝色时钟 */
export function IconClock({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <circle cx="12" cy="12" r="8.5" stroke="#58a6ff" strokeWidth="2.2" fill="none" />
      <path d="M12 7v5l3.5 2" stroke="#58a6ff" strokeWidth="2.2" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** 稍后看：琥珀色书签（与「查看历史」的时钟区分开） */
export function IconLater({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path
        d="M7 4h10a1 1 0 0 1 1 1v16l-6-4-6 4V5a1 1 0 0 1 1-1z"
        stroke="#d29922"
        strokeWidth="2"
        fill="none"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 忽略：紫色斜杠眼睛 */
export function IconEyeOff({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M2.5 3.5l19 17" stroke="#a371f7" strokeWidth="2" strokeLinecap="round" />
      <path d="M4 12s3.5-6 8-6c1.2 0 2.3.4 3.3 1M20 12s-3.5 6-8 6c-1.2 0-2.3-.4-3.3-1" stroke="#a371f7" strokeWidth="2" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** 锁定：绿色锁 */
export function IconLock({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <rect x="5" y="10" width="14" height="10" rx="2" fill="#3fb950" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3" stroke="#2e8b57" strokeWidth="2.2" fill="none" />
      <circle cx="12" cy="15" r="1.6" fill="#ffffff" />
    </svg>
  );
}

/** 清理助手：彩色扫帚 + 星光（替代 emoji 🧹） */
export function IconCleanup({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-cleanup-broom" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffd166" />
          <stop offset="1" stopColor="#f4a261" />
        </linearGradient>
        <linearGradient id="ic-cleanup-handle" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#8ecae6" />
          <stop offset="1" stopColor="#219ebc" />
        </linearGradient>
      </defs>
      {/* 蓝色手柄（斜放） */}
      <path d="M20.5 3.5L11.8 12.2" stroke="url(#ic-cleanup-handle)" strokeWidth="2.6" strokeLinecap="round" />
      {/* 金黄色扫帚头 */}
      <path d="M11.6 11.4l3 3c-.6 2.2-2.6 4.6-6.4 6.4-2 .9-4 1.1-5.2.8-.4-1.2-.2-3.2.7-5.2 1.8-3.8 4.2-5.8 6.4-6.4z" fill="url(#ic-cleanup-broom)" />
      <path d="M9.4 13.4l1.2 1.2M7.8 15.2l1.2 1.2M6.6 17.4l1.2 1.2" stroke="#b4690e" strokeWidth="1" strokeLinecap="round" opacity="0.75" />
      {/* 彩色星光 */}
      <path d="M19 11.4l.55 1.45L21 13.4l-1.45.55L19 15.4l-.55-1.45L17 13.4l1.45-.55z" fill="#ffd166" />
      <circle cx="4.6" cy="4.4" r="1" fill="#8ecae6" />
    </svg>
  );
}

/** 解锁：橙色开锁 */
export function IconUnlock({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <rect x="5" y="10" width="14" height="10" rx="2" fill="#e0b25c" />
      <path d="M8 10V7a4 4 0 0 1 7.5-1.8" stroke="#b8860b" strokeWidth="2.2" strokeLinecap="round" fill="none" />
      <circle cx="12" cy="15" r="1.6" fill="#ffffff" />
    </svg>
  );
}

/** 提交：绿色勾选圆 */
export function IconCommit({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <circle cx="12" cy="12" r="9" fill="#3fb950" />
      <path d="M8 12.5l3 3 5-6" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}

/** 终端：深色方框 + 绿色提示符（⋯ 菜单「终端」入口） */
/** 最小化：一条粗横线（终端标题栏「−」；颜色跟随按钮 currentColor） */
export function IconMinimize({ size = 24 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M6.5 12h11" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" fill="none" />
    </svg>
  );
}

export function IconTerminal({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <rect x="3" y="4.5" width="18" height="15" rx="2.5" fill="#24292f" />
      <path d="M7 10l3 2.5-3 2.5" stroke="#3fb950" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M12.5 15.5h4.5" stroke="#8b949e" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** 列表视图：蓝灰三横线 */
export function IconList({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M4 6h16M4 12h16M4 18h16" stroke="#58a6ff" strokeWidth="2.6" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** 树视图：绿蓝分支结构 */
export function IconTree({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M6 3v10M6 13c0 4 8 3 8 7" stroke="#3fb950" strokeWidth="2.2" strokeLinecap="round" fill="none" />
      <circle cx="6" cy="3" r="2.3" fill="#3fb950" />
      <circle cx="6" cy="14" r="2.3" fill="#58a6ff" />
      <circle cx="14" cy="20.5" r="2.3" fill="#e0b25c" />
    </svg>
  );
}

/** 代码统计：三根递增的柱子（⋯ 菜单 / 统计弹窗标题用） */
export function IconStats({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <rect x="3.5" y="13" width="4.5" height="8" rx="1.2" fill="#58a6ff" />
      <rect x="9.75" y="8" width="4.5" height="13" rx="1.2" fill="#3fb950" />
      <rect x="16" y="3.5" width="4.5" height="17.5" rx="1.2" fill="#a371f7" />
    </svg>
  );
}

/** 浏览视图：紫蓝九宫格 */
export function IconGrid({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" fill="#58a6ff" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" fill="#a371f7" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" fill="#a371f7" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" fill="#58a6ff" />
    </svg>
  );
}

/** 眼睛：显示（绿色） */
export function IconEye({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6S2.5 12 2.5 12z" stroke="#3fb950" strokeWidth="2" fill="none" />
      <circle cx="12" cy="12" r="3" fill="#3fb950" />
    </svg>
  );
}

/** 闭眼：状态行关闭态（灰色）——下凸弧线 = 合拢的眼睑 + 三根下睫毛（少了睫毛像微笑/放大镜） */
export function IconEyeClosed({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M4 9.5 Q12 17 20 9.5" stroke="#8b949e" strokeWidth="2" strokeLinecap="round" fill="none" />
      <path d="M8.5 12.8l-1.2 2M12 14v2.2M15.5 12.8l1.2 2" stroke="#8b949e" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

/** 回到根目录：绿色房子 */
export function IconHome({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M4 11l8-7 8 7" stroke="#3fb950" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M6 10v10h12V10" stroke="#3fb950" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M10 20v-6h4v6" stroke="#3fb950" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}

/** 上一级：橙色上箭头 */
export function IconUp({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M12 4v16" stroke="#e0b25c" strokeWidth="2.2" strokeLinecap="round" />
      <path d="M6 10l6-6 6 6" stroke="#e0b25c" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}

/** 退出：红色门/箭头 */
export function IconExit({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-exit" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#f85149" />
          <stop offset="1" stopColor="#d73a49" />
        </linearGradient>
      </defs>
      <path d="M14 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h8" stroke="url(#ic-exit)" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      <path d="M11 12h9M16 8l4 4-4 4" stroke="#f85149" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
    </svg>
  );
}

// ============ 右键菜单彩色图标（不依赖系统 emoji 字体） ============

/** 提交：蓝色上传箭头 */
export function IconUpload({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M12 16.5v-10M7 10.5l5-5 5 5" stroke="#1f6feb" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M4.5 19.5h15" stroke="#58a6ff" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

/** 获取（克隆/检出）：向下箭头 + 底线 */
export function IconDownload({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M12 6.5v10M7 12.5l5 5 5-5" stroke="#1f6feb" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <path d="M4.5 19.5h15" stroke="#58a6ff" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

/** 发布历史：蓝色渐变包裹盒（对应 GitHub Releases 的 package 语义） */
export function IconPackage({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-package" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#58a6ff" />
          <stop offset="1" stopColor="#a371f7" />
        </linearGradient>
      </defs>
      <path d="M12 2.8 20.8 7.5v9L12 21.2 3.2 16.5v-9z" fill="url(#ic-package)" />
      <path d="M3.2 7.5 12 12.2l8.8-4.7M12 12.2v9" stroke="#ffffff" strokeOpacity="0.8" strokeWidth="1.3" fill="none" strokeLinejoin="round" />
      <path d="M7.6 5.1l8.8 4.7" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

/** 发布新版本：蓝色渐变火箭 */
export function IconRelease({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-release" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#58a6ff" />
          <stop offset="1" stopColor="#a371f7" />
        </linearGradient>
      </defs>
      <path d="M12 2.5c3.4 1.9 5.4 5.3 5.4 9.2l-2.2 2.2H8.8l-2.2-2.2c0-3.9 2-7.3 5.4-9.2z" fill="url(#ic-release)" />
      <circle cx="12" cy="9" r="1.8" fill="#ffffff" />
      <path d="M8.8 14.5 6.5 19l3.5-1M15.2 14.5l2.3 4.5-3.5-1" stroke="#58a6ff" strokeWidth="1.6" strokeLinecap="round" fill="none" />
    </svg>
  );
}

/** 查看历史：蓝色时钟 */
export function IconHistory({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <circle cx="12" cy="12" r="8.5" stroke="#1f6feb" strokeWidth="2.2" fill="none" />
      <path d="M12 7.5V12l3 2" stroke="#58a6ff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      <circle cx="12" cy="12" r="1.6" fill="#1f6feb" />
    </svg>
  );
}

/** 忽略：灰色眼睛 + 红色斜线 */
export function IconIgnore({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" stroke="#8b949e" strokeWidth="2" fill="none" />
      <circle cx="12" cy="12" r="3" stroke="#8b949e" strokeWidth="2" fill="none" />
      <path d="M5 19L19 5" stroke="#f85149" strokeWidth="2.4" strokeLinecap="round" />
    </svg>
  );
}

/** 常用文件夹：黄色星星 */
export function IconStar({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.3L12 17l-5.7 3.2 1.2-6.3L2.8 9.5l6.4-.8z" fill="#e3b341" />
    </svg>
  );
}

/** GitHub 标志（Octicons mark-github，MIT）；灰色中性——与 IconExternal 同档 */
export function IconGitHub({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path
        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"
        fill="#8b949e"
      />
    </svg>
  );
}

/** Fork 图标：分叉三节点（「Fork 到自己账号」菜单项） */
export function IconFork({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <g fill="none" stroke="#8b949e" strokeWidth="1.4" strokeLinecap="round">
        <circle cx="8" cy="3.2" r="1.7" fill="#8b949e" stroke="none" />
        <circle cx="3.5" cy="12.6" r="1.7" fill="#8b949e" stroke="none" />
        <circle cx="12.5" cy="12.6" r="1.7" fill="#8b949e" stroke="none" />
        <path d="M8 4.9v2.3M8 7.2C8 9.5 3.5 9.6 3.5 11" />
        <path d="M8 7.2c0 2.3 4.5 2.4 4.5 3.8" />
      </g>
    </svg>
  );
}

/** GitHub 标志 + 右下绿色加号（「GitHub 新建仓库」菜单项；与纯标志的「仓库信息」图标区分） */
export function IconGitHubPlus({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <g transform="scale(0.8)">
        <path
          d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"
          fill="#8b949e"
        />
      </g>
      <circle cx="12.5" cy="12.5" r="3.3" fill="#1a7f37" />
      <path d="M12.5 10.9v3.2M10.9 12.5h3.2" stroke="#ffffff" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  );
}

/** 外部引用：灰色链环（svn:externals 引用的其他仓库内容） */
export function IconExternal({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path
        d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"
        stroke="#8b949e"
        strokeWidth="1.7"
        fill="none"
        strokeLinecap="round"
      />
    </svg>
  );
}

/** 复制完整路径：双页（后一张石板灰、前一张浅蓝米纸 + 蓝边——与 IconFile 同一套蓝色系）。
 *  这一组（复制/剪切/粘贴）原来是与主题文字同色的灰线，在右键菜单 hover（强调色底 + 白字）上
 *  发糊、也没有辨识色；改为与文件夹/文件页同类别的**实底彩色**写法（实底 + 白色细节，
 *  深浅主题下都立得住）。 */
export function IconCopy({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <rect x="8" y="8" width="12" height="12" rx="2" fill="#6e7681" />
      <rect x="4.5" y="4.5" width="11.5" height="11.5" rx="2" fill="#dbeafe" stroke="#58a6ff" strokeWidth="1.6" />
    </svg>
  );
}

/** 剪切：剪刀（刀刃金属灰、手柄琥珀——两处都带色，16px 下也能与"复制"一眼分开） */
export function IconCut({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12" stroke="#8b949e" strokeWidth="2" strokeLinecap="round" fill="none" />
      <circle cx="6" cy="6" r="3" stroke="#e0b25c" strokeWidth="2" fill="none" />
      <circle cx="6" cy="18" r="3" stroke="#e0b25c" strokeWidth="2" fill="none" />
    </svg>
  );
}

/** 粘贴：剪贴板（浅蓝板 + 琥珀夹子 + 蓝线条，与复制同一套蓝） */
export function IconPaste({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M9 4H7a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2h-2" fill="#dbeafe" stroke="#58a6ff" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M9 12.5h6M9 16h4" stroke="#58a6ff" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="9" y="2" width="6" height="4" rx="1.2" fill="#e0b25c" />
    </svg>
  );
}


/** 查看内容：蓝色文件页 */
export function IconFile({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M6 3.5h8l4 4V20a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 20V5a1.5 1.5 0 0 1 1-1.5z" fill="#58a6ff" />
      <path d="M14 3.5l4 4h-4z" fill="#dbeafe" />
      <path d="M8.5 12h7M8.5 15.5h7" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

/** 字体：A 与下划线（字体设置弹窗入口） */
export function IconFont({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M6 18L10.5 6h3L18 18M8 13.5h8" />
    </svg>
  );
}

/** 地球（语言切换）：圆 + 经线 + 纬线，纯线条与其它图标同一套描边风格 */
/** 沙漏（运行中·流沙动画）：后台任务指示器——上瓶沙渐落、下瓶渐积、循环（keyframes 在
 *  style.css 的 .hg-sand-top/.hg-sand-bot，scaleY + transform-origin 实现）。用户定稿：
 *  "⏳ 要动，像沙漏一样，流沙，循环"。外框 currentColor、沙粒蓝（与机柜图标同族） */
export function IconHourglassRun({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      {/* 玻璃外框 */}
      <path
        d="M6 2.5h12M6 21.5h12M7.5 2.5c0 4.4 4.5 6.2 4.5 9.5s-4.5 5.1-4.5 9.5M16.5 2.5c0 4.4-4.5 6.2-4.5 9.5s4.5 5.1 4.5 9.5"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      {/* 上瓶沙：满 → 空（顶部为原点收缩） */}
      <path className="hg-sand-top" d="M8.3 4.2 L15.7 4.2 L12 10.6 Z" fill="#58a6ff" />
      {/* 下瓶沙：空 → 满（底部为原点生长） */}
      <path className="hg-sand-bot" d="M8.3 19.8 L15.7 19.8 L12 13.4 Z" fill="#58a6ff" />
      {/* 中间落沙线（窄颈处，暗示"流"） */}
      <line x1="12" y1="11" x2="12" y2="13" stroke="#58a6ff" strokeWidth="1.1" />
    </svg>
  );
}

/** 铃铛（任务通知）：有通知时顶栏出现（全关掉即消失）、未读时叠加红点（.bell-dot）。
 *  线条描边与其它图标同风格。 */
export function IconBell({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M18 8a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7" />
      <path d="M10.3 20a2 2 0 0 0 3.4 0" />
    </svg>
  );
}

/** 图钉（**彩色·斜插**，像 📌）：仓库浏览「定位到该项目」的常驻钉子与按钮图标——
 *  红圆帽在右上、灰针斜向左下（用户定稿"要像这样斜着的彩色📌"）。 */
export function IconPin({ size = 12 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      {/* 针：从帽底斜向左下 */}
      <path d="M14.4 9.6 L6.8 20.2" stroke="#8b949e" strokeWidth="2" strokeLinecap="round" />
      {/* 帽（红圆，右上） */}
      <circle cx="15.6" cy="7.8" r="5.2" fill="#f85149" />
      {/* 帽顶高光 */}
      <circle cx="13.9" cy="6" r="1.6" fill="#ffb3ad" />
    </svg>
  );
}

/** 服务器机柜（两格 + 绿色指示灯·**彩色**）：「浏览仓库」（菜单/弹窗标题/顶栏快捷入口）——
 *  远程仓库在那台服务器上。机身蓝→紫渐变（与 IconLogin 同色系），灯绿色（运行中）。
 *  用户定稿（替换原单色地球；点灯从 1px 点改为圆点，14px 下也能看见颜色） */
export function IconServer({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <defs>
        <linearGradient id="ic-server" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#58a6ff" />
          <stop offset="1" stopColor="#a371f7" />
        </linearGradient>
      </defs>
      <rect x="3" y="4" width="18" height="7" rx="1.6" stroke="url(#ic-server)" strokeWidth="2" />
      <rect x="3" y="13" width="18" height="7" rx="1.6" stroke="url(#ic-server)" strokeWidth="2" />
      <circle cx="7.3" cy="7.5" r="1.3" fill="#3fb950" />
      <circle cx="7.3" cy="16.5" r="1.3" fill="#3fb950" />
    </svg>
  );
}

export function IconGlobe({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3c2.4 2.7 3.6 5.7 3.6 9s-1.2 6.3-3.6 9c-2.4-2.7-3.6-5.7-3.6-9S9.6 5.7 12 3z" />
    </svg>
  );
}

/** 共享图标：三个节点 + 连线（局域网共享；与「语言」的地球区分开） */
export function IconShare({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="6" r="2.5" />
      <circle cx="18" cy="18" r="2.5" />
      <path d="M8.2 10.8l7.6-3.6M8.2 13.2l7.6 3.6" />
    </svg>
  );
}

/** 提示图标：线条勾（操作成功；颜色取 currentColor（=var(--ok)），无底填充随文字色，纯 SVG 跨平台一致） */
export function IconOk({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M5 12.5l4.6 4.5L19 7.5" />
    </svg>
  );
}

/** 提示图标：线条叉（操作失败；颜色取 currentColor（=var(--err)），无底填充随文字色，纯 SVG 跨平台一致） */
export function IconErr({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
    </svg>
  );
}

/** 提示图标：线条感叹（操作警告/风险提示；颜色取 currentColor（=var(--warn)），无底填充随文字色） */
export function IconWarn({ size = 14 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M12 5v9.5" />
      <circle cx="12" cy="18.2" r="1.3" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 信息「i」图标（关于弹窗入口） */
export function IconInfo({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5" />
      <circle cx="12" cy="8" r="1.2" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** 水平拖拽分隔条：左右箭头 + 中间竖线（currentColor，跟随所在文字色） */
export function IconResizeHorizontal({ size = 16 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      <path d="M9 12H2m0 0 3-3m-3 3 3 3M15 12h7m0 0-3-3m3 3-3 3M12 4v16" />
    </svg>
  );
}

/** 帮助问号（黄）：长说明收进悬浮提示后的入口——不占版面，悬浮出全文。
 *  固定黄色（不走 currentColor）：在 16 套主题下都能一眼看出"这里可以问"，与文件夹图标同一套黄 */
export function IconHelp({ size = 15 }: IconProps) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" style={{ verticalAlign: 'middle', flexShrink: 0 }}>
      {/* 圆底：浅黄填充 + 深黄描边 */}
      <circle cx="12" cy="12" r="9.2" fill="#f0c36d" stroke="#e8a13c" strokeWidth="1.6" />
      {/* 问号：白色（用户指定"黄底 + 白字"，与系统 help 光标同观感） */}
      <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" fill="none" stroke="#fff" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 17h.01" fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  );
}
