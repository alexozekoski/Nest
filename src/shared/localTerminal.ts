/**
 * Local terminals: consoles on this computer (Command Prompt / PowerShell on Windows, the user's
 * shell on macOS and Linux), optionally as administrator.
 *
 * They live in the SSH area next to the SSH terminals and reuse its tabs: a local terminal tab's
 * "server id" is `local:<shell>` or `local:<shell>:admin`, so the history and saved commands are
 * kept per shell.
 */

export type LocalShell = 'cmd' | 'powershell' | 'shell';

export interface LocalProfile {
  /** `local:<shell>` or `local:<shell>:admin`. */
  id: string;
  shell: LocalShell;
  admin: boolean;
  /** "Command Prompt", "PowerShell (Administrator)"... */
  name: string;
  /** Program that runs, for display ("cmd.exe", "/bin/zsh", "sudo -i"). */
  command: string;
}

export const LOCAL_PREFIX = 'local:';

export function isLocalId(id: string | undefined | null): boolean {
  return typeof id === 'string' && id.startsWith(LOCAL_PREFIX);
}

export function localId(shell: LocalShell, admin = false): string {
  return `${LOCAL_PREFIX}${shell}${admin ? ':admin' : ''}`;
}

export function parseLocalId(id: string): { shell: LocalShell; admin: boolean } | null {
  const match = /^local:(cmd|powershell|shell)(:admin)?$/.exec(id);
  return match ? { shell: match[1] as LocalShell, admin: Boolean(match[2]) } : null;
}

/** Shells offered on a platform, the default first. */
export function shellsFor(platform: string): LocalShell[] {
  return platform === 'win32' ? ['cmd', 'powershell'] : ['shell'];
}

export function shellLabel(shell: LocalShell): string {
  return { cmd: 'Command Prompt', powershell: 'PowerShell', shell: 'Terminal' }[shell];
}

export function profileName(shell: LocalShell, admin: boolean): string {
  return `${shellLabel(shell)}${admin ? ' (Administrator)' : ''}`;
}

/** Accepts "cmd", "Command Prompt", "powershell", "ps", "bash", "zsh", "shell"... */
export function normalizeShell(value: unknown, platform: string): LocalShell | null {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  const offered = shellsFor(platform);
  if (!text) return offered[0];
  const aliases: Record<string, LocalShell> = {
    cmd: 'cmd',
    'cmd.exe': 'cmd',
    'command prompt': 'cmd',
    prompt: 'cmd',
    powershell: 'powershell',
    'powershell.exe': 'powershell',
    pwsh: 'powershell',
    ps: 'powershell',
    shell: 'shell',
    terminal: 'shell',
    bash: 'shell',
    zsh: 'shell',
    sh: 'shell',
  };
  const shell = aliases[text];
  return shell && offered.includes(shell) ? shell : null;
}
