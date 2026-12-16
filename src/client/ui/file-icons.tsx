/** 文件类型彩色 SVG 图标（网格 GridIcon 大图标 / 列表 MiniIcon 行内小图标共用同一套分类与配色）。
 *
 *  分类维度：形状（纸张内白色类别符号）+ 渐变主色 + 底部角标字母（办公文档 / 编程语言）。
 *  纯内联 SVG，不引依赖；渐变 id 用 useId 生成，避免同页多个图标 id 冲突。
 *  新类别只需改 KIND_COLOR + fileStyleOf + 两个 Glyph 的 switch。 */
import React, { useId } from 'react';

export type FileKind =
  | 'video'
  | 'audio'
  | 'archive'
  | 'package'
  | 'image'
  | 'code'
  | 'markdown'
  | 'text'
  | 'config'
  | 'spreadsheet'
  | 'word'
  | 'ppt'
  | 'pdf'
  | 'font'
  | 'binary'
  | 'script'
  | 'unknown';

/** 各类别主色（视频/音频/压缩包等用色块+符号区分，不再一律灰纸） */
const KIND_COLOR: Record<FileKind, string> = {
  video: '#e5486b',
  audio: '#1fa8bf',
  archive: '#b8742a',
  package: '#e0533d',
  image: '#a371f7',
  code: '#58a6ff',
  markdown: '#2da44e',
  text: '#4c9a6a',
  config: '#d9a52c',
  spreadsheet: '#217346',
  word: '#2b579a',
  ppt: '#d24726',
  pdf: '#e5484d',
  font: '#7c5cd6',
  binary: '#5f7d99',
  script: '#f85149',
  unknown: '#8b949e',
};

/** 编程语言细分（角标缩写 + 语言主色）；不在表里的代码文件归通用蓝 `</>` */
const LANG_STYLE: Record<string, { color: string; badge: string }> = {
  js: { color: '#c9a227', badge: 'JS' },
  mjs: { color: '#c9a227', badge: 'JS' },
  cjs: { color: '#c9a227', badge: 'JS' },
  jsx: { color: '#c9a227', badge: 'JS' },
  ts: { color: '#3178c6', badge: 'TS' },
  tsx: { color: '#3178c6', badge: 'TS' },
  py: { color: '#3572a5', badge: 'PY' },
  go: { color: '#0f8fb3', badge: 'GO' },
  rs: { color: '#c96a3b', badge: 'RS' },
  java: { color: '#b07219', badge: 'JAVA' },
  kt: { color: '#7f52ff', badge: 'KT' },
  kts: { color: '#7f52ff', badge: 'KT' },
  c: { color: '#5c6bc0', badge: 'C' },
  h: { color: '#5c6bc0', badge: 'C' },
  cpp: { color: '#5c6bc0', badge: 'C++' },
  cc: { color: '#5c6bc0', badge: 'C++' },
  cxx: { color: '#5c6bc0', badge: 'C++' },
  hpp: { color: '#5c6bc0', badge: 'C++' },
  hh: { color: '#5c6bc0', badge: 'C++' },
  cs: { color: '#68217a', badge: 'C#' },
  swift: { color: '#f05138', badge: 'SW' },
  rb: { color: '#cc342d', badge: 'RB' },
  php: { color: '#777bb4', badge: 'PHP' },
  vue: { color: '#41b883', badge: 'V' },
  svelte: { color: '#ff3e00', badge: 'S' },
  html: { color: '#e34c26', badge: 'HTML' },
  htm: { color: '#e34c26', badge: 'HTML' },
  css: { color: '#264de4', badge: 'CSS' },
  scss: { color: '#264de4', badge: 'CSS' },
  sass: { color: '#264de4', badge: 'CSS' },
  less: { color: '#264de4', badge: 'CSS' },
  dart: { color: '#0175c2', badge: 'DA' },
  lua: { color: '#2c2d72', badge: 'LUA' },
  r: { color: '#276dc3', badge: 'R' },
  scala: { color: '#c22d40', badge: 'SC' },
  groovy: { color: '#4298b8', badge: 'GR' },
};

const ARCHIVE_EXTS = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'tbz2', 'xz', 'txz', 'zst', '7z', 'rar', 'jar', 'war', 'lz', 'lzma']);
const PACKAGE_EXTS = new Set(['deb', 'rpm', 'appimage', 'exe', 'msi', 'msix', 'dmg', 'pkg', 'apk', 'ipa', 'snap', 'flatpak']);
const VIDEO_EXTS = new Set(['mp4', 'm4v', 'webm', 'ogv', 'mov', 'mkv', 'avi', 'flv', 'wmv', 'mpg', 'mpeg', '3gp', 'rmvb', 'mts', 'm2ts']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus', 'wma', 'mid', 'midi', 'aiff', 'ape']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'svg', 'psd', 'tif', 'tiff', 'avif', 'heic']);
const WORD_EXTS = new Set(['doc', 'docx', 'odt', 'rtf', 'pages']);
const SPREADSHEET_EXTS = new Set(['xls', 'xlsx', 'csv', 'ods', 'tsv', 'numbers']);
const PPT_EXTS = new Set(['ppt', 'pptx', 'odp', 'key']);
const MARKDOWN_EXTS = new Set(['md', 'markdown', 'rst', 'adoc']);
const TEXT_EXTS = new Set(['txt', 'text', 'log', 'tex', 'srt', 'vtt', 'patch', 'diff']);
const CONFIG_EXTS = new Set([
  'json', 'jsonc', 'json5', 'yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'env', 'properties',
  'xml', 'plist', 'lock', 'gitignore', 'gitattributes', 'editorconfig', 'npmrc', 'nvmrc',
]);
const FONT_EXTS = new Set(['ttf', 'otf', 'woff', 'woff2', 'eot', 'fon']);
const BINARY_EXTS = new Set(['db', 'sqlite', 'sqlite3', 'mdb', 'accdb', 'dat', 'bin', 'so', 'dll', 'dylib', 'o', 'a', 'class', 'pyc', 'obj', 'lib']);
const SCRIPT_EXTS = new Set(['sh', 'bash', 'zsh', 'fish', 'bat', 'cmd', 'ps1', 'vbs', 'awk', 'command']);
/** 没有专门语言配色的代码扩展名（归通用蓝 `</>`） */
const CODE_EXTS = new Set(['pl', 'pm', 'asm', 's', 'tcl', 'v', 'vhd', 'vhdl', 'proto', 'graphql', 'gql', 'cmake', 'mk', 'gradle', 'sql']);

/** 无扩展名/点开头的常见文件名 → 类别（GitHub 风格约定） */
const SPECIAL_FILES: Record<string, FileKind> = {
  makefile: 'code',
  dockerfile: 'config',
  'docker-compose': 'config',
  license: 'text',
  licence: 'text',
  readme: 'text',
  changelog: 'text',
  authors: 'text',
  notice: 'text',
  copying: 'text',
  '.gitignore': 'config',
  '.gitattributes': 'config',
  '.editorconfig': 'config',
  '.env': 'config',
  '.npmrc': 'config',
};

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1) : '';
}

export interface FileStyle {
  kind: FileKind;
  color: string;
  badge: string | null;
}

/** 文件名 → 图标类别、配色与角标缩写（唯一判断入口） */
export function fileStyleOf(name: string): FileStyle {
  const n = name.toLowerCase();
  const special = SPECIAL_FILES[n];
  if (special) return { kind: special, color: KIND_COLOR[special], badge: null };
  // tar 系列双扩展名（.tar.gz / .tar.bz2 / .tar.xz / .tar.zst / .tbz2 / .txz）
  if (/\.(tar\.(gz|bz2|xz|zst)|tbz2?|txz)$/.test(n)) return { kind: 'archive', color: KIND_COLOR.archive, badge: null };
  const ext = extOf(n);
  if (ARCHIVE_EXTS.has(ext)) return { kind: 'archive', color: KIND_COLOR.archive, badge: null };
  if (PACKAGE_EXTS.has(ext)) return { kind: 'package', color: KIND_COLOR.package, badge: null };
  if (VIDEO_EXTS.has(ext)) return { kind: 'video', color: KIND_COLOR.video, badge: null };
  if (AUDIO_EXTS.has(ext)) return { kind: 'audio', color: KIND_COLOR.audio, badge: null };
  if (IMAGE_EXTS.has(ext)) return { kind: 'image', color: KIND_COLOR.image, badge: null };
  if (ext === 'pdf') return { kind: 'pdf', color: KIND_COLOR.pdf, badge: 'PDF' };
  if (WORD_EXTS.has(ext)) return { kind: 'word', color: KIND_COLOR.word, badge: 'W' };
  if (SPREADSHEET_EXTS.has(ext)) return { kind: 'spreadsheet', color: KIND_COLOR.spreadsheet, badge: 'X' };
  if (PPT_EXTS.has(ext)) return { kind: 'ppt', color: KIND_COLOR.ppt, badge: 'PPTX' };
  if (MARKDOWN_EXTS.has(ext)) return { kind: 'markdown', color: KIND_COLOR.markdown, badge: null };
  if (TEXT_EXTS.has(ext)) return { kind: 'text', color: KIND_COLOR.text, badge: null };
  if (CONFIG_EXTS.has(ext)) return { kind: 'config', color: KIND_COLOR.config, badge: null };
  if (FONT_EXTS.has(ext)) return { kind: 'font', color: KIND_COLOR.font, badge: null };
  if (BINARY_EXTS.has(ext)) return { kind: 'binary', color: KIND_COLOR.binary, badge: null };
  if (SCRIPT_EXTS.has(ext)) return { kind: 'script', color: KIND_COLOR.script, badge: null };
  const lang = LANG_STYLE[ext];
  if (lang) return { kind: 'code', color: lang.color, badge: lang.badge };
  if (CODE_EXTS.has(ext)) return { kind: 'code', color: KIND_COLOR.code, badge: null };
  return { kind: 'unknown', color: KIND_COLOR.unknown, badge: null };
}

/** 文件类型配色（按扩展名）；保留旧导出名兼容 */
export function extColor(name: string): string {
  return fileStyleOf(name).color;
}

function badgeFontSize(badge: string): number {
  if (badge.length <= 1) return 7.6;
  if (badge.length === 2) return 7;
  if (badge.length === 3) return 5.8;
  return 5;
}

/** 大图标（48 画布）内部白色类别符号；有角标时外层整体上移 2px 留出底部字母位 */
function LargeGlyph({ kind }: { kind: FileKind }) {
  switch (kind) {
    case 'video':
      return <path d="M20 16.5l11 7.5-11 7.5z" fill="#fff" />;
    case 'audio':
      return (
        <path d="M17 24v6M21 19.5v15M25 17v20M29 20.5v13M33 23.5v6" stroke="#fff" strokeWidth="3" strokeLinecap="round" fill="none" />
      );
    case 'archive':
      return (
        <>
          <rect x="20.5" y="11" width="7" height="5.5" rx="1.6" fill="#fff" />
          <path d="M23 16.5v4" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
          <rect x="18.5" y="20.5" width="5.6" height="4.4" rx="1.2" fill="#fff" />
          <rect x="23.9" y="25.5" width="5.6" height="4.4" rx="1.2" fill="#fff" />
          <rect x="18.5" y="30.5" width="5.6" height="4.4" rx="1.2" fill="#fff" />
          <rect x="23.9" y="35.5" width="5.6" height="4.4" rx="1.2" fill="#fff" />
        </>
      );
    case 'package':
      return (
        <path
          d="M24 14l10 5.5v11.5L24 37l-10-5.5V20zM24 14v23M14 20l10 5.5L34 20"
          fill="none"
          stroke="#fff"
          strokeWidth="2.2"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      );
    case 'image':
      return (
        <>
          <rect x="14" y="16" width="20" height="17" rx="2" fill="none" stroke="#fff" strokeWidth="2" />
          <circle cx="29.5" cy="21" r="1.8" fill="#fff" />
          <path d="M15 31l5.5-5.5 4.5 4 3-3.5 6 5.5" fill="none" stroke="#fff" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
        </>
      );
    case 'code':
      return (
        <path d="M21 19l-6 6 6 6M27 19l6 6-6 6M26.2 17.5l-4.4 15" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      );
    case 'markdown':
      return (
        <path d="M20.5 17.5l-2 15M29.5 17.5l-2 15M15.5 22.5h17M14.5 28.5h17" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" fill="none" />
      );
    case 'text':
    case 'unknown':
      return <path d="M14.5 21.5h19M14.5 27.5h19M14.5 33.5h12" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" fill="none" />;
    case 'config':
      return (
        <>
          <path d="M20.5 16.5c-2.6 0-3.8 1.5-3.8 3.6v2.2c0 1.9-1 2.9-2.7 2.9 1.7 0 2.7 1 2.7 2.9v2.2c0 2.1 1.2 3.6 3.8 3.6" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
          <path d="M27.5 16.5c2.6 0 3.8 1.5 3.8 3.6v2.2c0 1.9 1 2.9 2.7 2.9-1.7 0-2.7 1-2.7 2.9v2.2c0 2.1-1.2 3.6-3.8 3.6" fill="none" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" />
        </>
      );
    case 'spreadsheet':
      return (
        <>
          <rect x="14.5" y="15.5" width="19" height="16" rx="1.6" fill="none" stroke="#fff" strokeWidth="2" />
          <path d="M14.5 21.2h19M14.5 26.2h19M21.8 15.5v16M27.8 15.5v16" stroke="#fff" strokeWidth="1.6" fill="none" />
        </>
      );
    case 'ppt':
    case 'pdf':
    case 'word':
      return <path d="M15 21h18M15 27h18M15 33h11" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" fill="none" />;
    case 'font':
      return <path d="M17 33L24 16l7 17M19.6 27.5h8.8" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />;
    case 'binary':
      return (
        <>
          <ellipse cx="24" cy="17.5" rx="9" ry="3.2" fill="#fff" />
          <path d="M15 17.5v13c0 1.8 4 3.2 9 3.2s9-1.4 9-3.2v-13" fill="none" stroke="#fff" strokeWidth="2.2" />
          <path d="M15 24c0 1.8 4 3.2 9 3.2s9-1.4 9-3.2" fill="none" stroke="#fff" strokeWidth="2" />
        </>
      );
    case 'script':
      return <path d="M16.5 19.5l6 5.5-6 5.5M24.5 31h8" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />;
    default:
      return null;
  }
}

/** 行内小图标（48 画布，实际渲染 16px）：只画粗线极简符号，去掉角标字母与细节（缩小后不糊） */
function MiniGlyph({ kind }: { kind: FileKind }) {
  switch (kind) {
    case 'video':
      return <path d="M19 15.5l14 8.5-14 8.5z" fill="#fff" />;
    case 'audio':
      return <path d="M18 21v6M24 16v16M30 20v8" stroke="#fff" strokeWidth="4" strokeLinecap="round" fill="none" />;
    case 'archive':
      return (
        <>
          <rect x="20.5" y="12" width="7" height="5" rx="1.4" fill="#fff" />
          <rect x="17.5" y="19.5" width="6.5" height="5" rx="1.2" fill="#fff" />
          <rect x="24" y="26" width="6.5" height="5" rx="1.2" fill="#fff" />
          <rect x="17.5" y="32.5" width="6.5" height="5" rx="1.2" fill="#fff" />
        </>
      );
    case 'package':
      return (
        <path
          d="M24 13.5l10 5.5v12L24 36.5l-10-5.5v-12zM24 13.5v23"
          fill="none"
          stroke="#fff"
          strokeWidth="4"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      );
    case 'image':
      return (
        <>
          <rect x="14" y="17" width="20" height="15" rx="2.5" fill="none" stroke="#fff" strokeWidth="3.6" />
          <circle cx="30" cy="22" r="2.3" fill="#fff" />
        </>
      );
    case 'code':
      return <path d="M20 18l-5 6 5 6M28 18l5 6-5 6" stroke="#fff" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" fill="none" />;
    case 'markdown':
      return <path d="M19 18v13M29 18v13M16 22.5h16M16 28h16" stroke="#fff" strokeWidth="3.4" strokeLinecap="round" fill="none" />;
    case 'text':
    case 'spreadsheet':
    case 'word':
    case 'ppt':
    case 'pdf':
      return <path d="M15 21h18M15 28h13" stroke="#fff" strokeWidth="3.8" strokeLinecap="round" fill="none" />;
    case 'config':
      return (
        <>
          <path d="M21 16c-2.5 0-3.5 1.4-3.5 3.4v2.4c0 1.8-.9 2.7-2.5 2.7 1.6 0 2.5.9 2.5 2.7v2.4c0 2 1 3.4 3.5 3.4" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
          <path d="M27 16c2.5 0 3.5 1.4 3.5 3.4v2.4c0 1.8.9 2.7 2.5 2.7-1.6 0-2.5.9-2.5 2.7v2.4c0 2-1 3.4-3.5 3.4" fill="none" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
        </>
      );
    case 'font':
      return <path d="M17 33L24 15l7 18M19.8 27h8.4" fill="none" stroke="#fff" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" />;
    case 'binary':
      return (
        <>
          <ellipse cx="24" cy="17" rx="9" ry="3" fill="#fff" />
          <path d="M15 17v14c0 1.7 4 3 9 3s9-1.3 9-3V17" fill="none" stroke="#fff" strokeWidth="3.2" />
        </>
      );
    case 'script':
      return <path d="M17 18l5 6-5 6M25 30h7" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" fill="none" />;
    default:
      return null;
  }
}

/** 大图标（文件浏览器网格/打开项目共用）：文件夹彩色 / 文件按类别配色+符号+角标 */
export function GridIcon(props: { isDir: boolean; name: string; size?: number }) {
  const s = props.size ?? 40;
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `gfi-${rawId}`;
  if (props.isDir) {
    return (
      <svg width={s} height={s} viewBox="0 0 48 48">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f0c36d" />
            <stop offset="1" stopColor="#e8a13c" />
          </linearGradient>
        </defs>
        <path d="M6 14a4 4 0 0 1 4-4h10l4 5h14a4 4 0 0 1 4 4v15a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" fill={`url(#${gradId})`} />
      </svg>
    );
  }
  const style = fileStyleOf(props.name);
  return (
    <svg width={s} height={s} viewBox="0 0 48 48">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={style.color} />
          <stop offset="1" stopColor={style.color} stopOpacity="0.72" />
        </linearGradient>
      </defs>
      <path d="M10 4h20l8 8v30a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill={`url(#${gradId})`} />
      <path d="M30 4l8 8h-8z" fill="#ffffff" fillOpacity="0.55" />
      <g transform={style.badge ? 'translate(0 -2)' : undefined}>
        <LargeGlyph kind={style.kind} />
      </g>
      {style.badge && (
        <text
          x="24"
          y="39.4"
          textAnchor="middle"
          dominantBaseline="middle"
          fontFamily="Arial, Helvetica, sans-serif"
          fontWeight="700"
          fontSize={badgeFontSize(style.badge)}
          fill="#ffffff"
        >
          {style.badge}
        </text>
      )}
    </svg>
  );
}

/** 行内小图标（列表/树模式每行图标位，默认 16px）：粗线极简符号，配色与大图标同源；
 *  图片行的真实缩略图加载不了时也回退到它 */
export function MiniIcon(props: { isDir: boolean; name: string; size?: number }) {
  const s = props.size ?? 16;
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const gradId = `mfi-${rawId}`;
  if (props.isDir) {
    return (
      <svg width={s} height={s} viewBox="0 0 48 48" style={{ flexShrink: 0 }}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="#f0c36d" />
            <stop offset="1" stopColor="#e8a13c" />
          </linearGradient>
        </defs>
        <path d="M6 14a4 4 0 0 1 4-4h10l4 5h14a4 4 0 0 1 4 4v15a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" fill={`url(#${gradId})`} />
      </svg>
    );
  }
  const style = fileStyleOf(props.name);
  return (
    <svg width={s} height={s} viewBox="0 0 48 48" style={{ flexShrink: 0 }}>
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor={style.color} />
          <stop offset="1" stopColor={style.color} stopOpacity="0.72" />
        </linearGradient>
      </defs>
      <path d="M10 4h20l8 8v30a2 2 0 0 1-2 2H10a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z" fill={`url(#${gradId})`} />
      <path d="M30 4l8 8h-8z" fill="#ffffff" fillOpacity="0.55" />
      <MiniGlyph kind={style.kind} />
    </svg>
  );
}
