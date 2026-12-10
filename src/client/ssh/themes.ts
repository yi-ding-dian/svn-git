/** SSH 终端的配色主题（xterm 调色板 + 弹窗/状态条配色由 CSS 按 data-ssh-theme 切换）。 */
import type { ITheme } from '@xterm/xterm';

export type SshThemeId = 'app' | 'dark' | 'light' | 'solarized';

export interface SshTheme {
  id: SshThemeId;
  xterm: ITheme;
}

/** 跟随应用主题：从当前 body 上的 CSS 变量推导 xterm 调色板（应用主题切换后可重新取）。 */
export function appThemePalette(): ITheme {
  const cs = typeof document !== 'undefined' ? getComputedStyle(document.body) : null;
  const v = (name: string, fallback: string): string => {
    const value = cs?.getPropertyValue(name).trim();
    return value || fallback;
  };
  const bg = v('--bg', '#0d1117');
  const text = v('--text', '#e6edf3');
  const dim = v('--dim', '#8b949e');
  const accent = v('--accent', '#58a6ff');
  const err = v('--err', '#ff7b72');
  const ok = v('--ok', '#3fb950');
  const warn = v('--warn', '#d29922');
  const purple = v('--purple', '#bc8cff');
  const panel2 = v('--panel2', '#161b22');
  return {
    background: bg,
    foreground: text,
    cursor: accent,
    cursorAccent: bg,
    selectionBackground: panel2,
    black: dim,
    red: err,
    green: ok,
    yellow: warn,
    blue: accent,
    magenta: purple,
    cyan: accent,
    white: text,
    brightBlack: dim,
    brightRed: err,
    brightGreen: ok,
    brightYellow: warn,
    brightBlue: accent,
    brightMagenta: purple,
    brightCyan: accent,
    brightWhite: text,
  };
}

export const SSH_THEMES: SshTheme[] = [
  {
    id: 'dark',
    xterm: {
      background: '#0d1117',
      foreground: '#e6edf3',
      cursor: '#58a6ff',
      cursorAccent: '#0d1117',
      selectionBackground: '#264f78',
      black: '#484f58',
      red: '#ff7b72',
      green: '#3fb950',
      yellow: '#d29922',
      blue: '#58a6ff',
      magenta: '#bc8cff',
      cyan: '#39c5cf',
      white: '#b1bac4',
      brightBlack: '#6e7681',
      brightRed: '#ffa198',
      brightGreen: '#56d364',
      brightYellow: '#e3b341',
      brightBlue: '#79c0ff',
      brightMagenta: '#d2a8ff',
      brightCyan: '#56d4dd',
      brightWhite: '#f0f6fc',
    },
  },
  {
    id: 'light',
    xterm: {
      background: '#ffffff',
      foreground: '#24292f',
      cursor: '#0969da',
      cursorAccent: '#ffffff',
      selectionBackground: '#b6d7ff',
      black: '#24292f',
      red: '#cf222e',
      green: '#116329',
      yellow: '#4d2d00',
      blue: '#0969da',
      magenta: '#8250df',
      cyan: '#1b7c83',
      white: '#6e7781',
      brightBlack: '#57606a',
      brightRed: '#a40e26',
      brightGreen: '#1a7f37',
      brightYellow: '#633c01',
      brightBlue: '#218bff',
      brightMagenta: '#a475f9',
      brightCyan: '#3192aa',
      brightWhite: '#8c959f',
    },
  },
  {
    id: 'solarized',
    xterm: {
      background: '#002b36',
      foreground: '#93a1a1',
      cursor: '#93a1a1',
      cursorAccent: '#002b36',
      selectionBackground: '#073642',
      black: '#073642',
      red: '#dc322f',
      green: '#859900',
      yellow: '#b58900',
      blue: '#268bd2',
      magenta: '#d33682',
      cyan: '#2aa198',
      white: '#eee8d5',
      brightBlack: '#586e75',
      brightRed: '#cb4b16',
      brightGreen: '#93a1a1',
      brightYellow: '#657b83',
      brightBlue: '#839496',
      brightMagenta: '#6c71c4',
      brightCyan: '#93a1a1',
      brightWhite: '#fdf6e3',
    },
  },
];

export const SSH_THEME_STORAGE_KEY = 'svngit-ssh-theme';

export function resolveSshTheme(id: string | null): SshThemeId {
  if (id === 'app' || SSH_THEMES.some((t) => t.id === id)) return id as SshThemeId;
  return 'app';
}

export function sshThemePalette(id: SshThemeId): ITheme {
  if (id === 'app') return appThemePalette();
  return (SSH_THEMES.find((t) => t.id === id) ?? SSH_THEMES[0]!).xterm;
}
