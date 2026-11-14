import type { ITheme } from '@xterm/xterm';

export { commandFromLine } from '@/shared/shellHistory';

/** Terminal colors matching the app's dark theme. */
export const TERMINAL_THEME: ITheme = {
  background: '#080b0f',
  foreground: '#dbe2ec',
  cursor: '#818cf8',
  cursorAccent: '#080b0f',
  selectionBackground: 'rgba(129, 140, 248, 0.35)',
  black: '#1b2330',
  red: '#f87171',
  green: '#34d399',
  yellow: '#fbbf24',
  blue: '#60a5fa',
  magenta: '#c084fc',
  cyan: '#22d3ee',
  white: '#dbe2ec',
  brightBlack: '#5d6b7e',
  brightRed: '#fca5a5',
  brightGreen: '#6ee7b7',
  brightYellow: '#fde68a',
  brightBlue: '#93c5fd',
  brightMagenta: '#d8b4fe',
  brightCyan: '#67e8f9',
  brightWhite: '#ffffff',
};
