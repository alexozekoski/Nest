import { randomUUID } from 'node:crypto';
import type { SshSavedCommand } from '../../src/shared/types';
import { JsonFileStore } from './JsonFileStore';
import type { StoreCipher } from './StoreCipher';

interface SshCommandsFile {
  version: 1;
  /** Saved commands per server id, in display order. A server without an entry shows the defaults. */
  servers: Record<string, SshSavedCommand[]>;
}

/** Commands every server starts with, until the user changes its list. */
export const DEFAULT_SSH_COMMANDS: readonly SshSavedCommand[] = [
  // Long listing with readable sizes (K, M, G), largest first.
  { id: 'default-files-by-size', name: 'Files by size', command: 'ls -lhS' },
];

/** Defaults of the local consoles (`local:cmd`, `local:powershell:admin`...; see localTerminal.ts). */
const LOCAL_DEFAULTS: Record<string, readonly SshSavedCommand[]> = {
  cmd: [{ id: 'default-files-by-size', name: 'Files by size', command: 'dir /O-S' }],
  powershell: [{ id: 'default-files-by-size', name: 'Files by size', command: 'Get-ChildItem | Sort-Object Length -Descending' }],
};

function defaultCommands(serverId: string): readonly SshSavedCommand[] {
  const shell = /^local:(cmd|powershell)(?::admin)?$/.exec(serverId)?.[1];
  return (shell && LOCAL_DEFAULTS[shell]) || DEFAULT_SSH_COMMANDS;
}

const MAX_COMMANDS = 200;
const MAX_NAME_LENGTH = 120;
export const MAX_SAVED_COMMAND_LENGTH = 4000;

/**
 * Commands saved per SSH server (shown in the terminal's side panel), in
 * `<userData>/ssh-commands.json`. Commands can contain secrets, so the file is encrypted with
 * the operating system keychain like the other data files.
 */
export class SshCommandRepository {
  private readonly store: JsonFileStore<SshCommandsFile>;

  constructor(filePath: string, cipher?: StoreCipher) {
    this.store = new JsonFileStore<SshCommandsFile>(filePath, () => ({ version: 1, servers: {} }), cipher);
  }

  /** Saved commands of a server, in display order. */
  list(serverId: string): SshSavedCommand[] {
    const saved = this.read().servers[serverId];
    return (saved ?? defaultCommands(serverId)).map((c) => ({ ...c }));
  }

  /** Adds a command, or updates the one with the same id. Returns the updated list. */
  save(serverId: string, input: Partial<SshSavedCommand>): SshSavedCommand[] {
    const command = typeof input.command === 'string' ? input.command.trim() : '';
    if (!command) throw new Error('Enter the command to save.');
    if (/[\r\n]/.test(command)) throw new Error('Put the command on one line (join several with && or ;).');
    if (command.length > MAX_SAVED_COMMAND_LENGTH) throw new Error(`A saved command can have at most ${MAX_SAVED_COMMAND_LENGTH} characters.`);
    const name = (typeof input.name === 'string' ? input.name.trim() : '').slice(0, MAX_NAME_LENGTH) || command.slice(0, 60);

    const list = this.list(serverId);
    const index = input.id ? list.findIndex((c) => c.id === input.id) : -1;
    if (index >= 0) list[index] = { id: list[index].id, name, command };
    else {
      if (list.length >= MAX_COMMANDS) throw new Error(`A server can have at most ${MAX_COMMANDS} saved commands.`);
      list.push({ id: randomUUID(), name, command });
    }
    return this.write(serverId, list);
  }

  /**
   * Replaces the lists of several servers with a single write (import of a .nest file). Every
   * command is checked before anything is written.
   */
  replaceAll(lists: Record<string, Partial<SshSavedCommand>[]>): void {
    const checked = Object.entries(lists).map(([serverId, input]) => {
      if (!Array.isArray(input) || input.length > MAX_COMMANDS) throw new Error(`Invalid list of saved commands for server ${serverId}.`);
      const seen = new Set<string>();
      const list = input.map((item) => {
        const command = typeof item?.command === 'string' ? item.command.trim() : '';
        if (!command || /[\r\n]/.test(command) || command.length > MAX_SAVED_COMMAND_LENGTH) {
          throw new Error(`Invalid saved command: ${JSON.stringify(String(item?.command ?? '').slice(0, 60))}.`);
        }
        const name = (typeof item.name === 'string' ? item.name.trim() : '').slice(0, MAX_NAME_LENGTH) || command.slice(0, 60);
        let id = typeof item.id === 'string' && item.id ? item.id : randomUUID();
        if (seen.has(id)) id = randomUUID();
        seen.add(id);
        return { id, name, command };
      });
      return [serverId, list] as const;
    });
    if (!checked.length) return;
    const data = this.read();
    for (const [serverId, list] of checked) data.servers[serverId] = list;
    this.store.write(data);
  }

  /** Whether the user changed the list of this server (otherwise it shows the defaults). */
  isCustomized(serverId: string): boolean {
    return serverId in this.read().servers;
  }

  /** Removes a command. Returns the updated list. */
  delete(serverId: string, id: string): SshSavedCommand[] {
    return this.write(
      serverId,
      this.list(serverId).filter((c) => c.id !== id),
    );
  }

  /** Forgets every saved command of a deleted server. */
  clear(serverId: string): void {
    const data = this.read();
    if (!(serverId in data.servers)) return;
    delete data.servers[serverId];
    this.store.write(data);
  }

  /** Encrypts a file written by an older version. Returns `true` when it was rewritten. */
  encryptAtRest(): boolean {
    return this.store.encryptIfPlain();
  }

  private read(): SshCommandsFile {
    const data = this.store.read();
    return { version: 1, servers: data && typeof data.servers === 'object' && data.servers ? data.servers : {} };
  }

  private write(serverId: string, list: SshSavedCommand[]): SshSavedCommand[] {
    const data = this.read();
    data.servers[serverId] = list;
    this.store.write(data);
    return list.map((c) => ({ ...c }));
  }
}
