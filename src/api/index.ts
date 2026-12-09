/**
 * Typed facade over the IPC bridge, grouped by feature.
 *
 * Components and composables call `api.db.tables(...)` instead of raw channel names.
 */
import type {
  SavedTerminalTabs,
  BridgeReply,
  BridgeScope,
  ColumnDefinition,
  ConnectionConfig,
  FileDialogOptions,
  HttpSendPayload,
  PageRequest,
  RequestStore,
  RowChangeSet,
  SshServerConfig,
  TableRef,
  TerminalSize,
  TransferSelection,
} from '@/shared/types';
import { invoke } from './bridge';

export const api = {
  app: {
    info: () => invoke('app:info'),
  },

  connections: {
    list: () => invoke('connections:list'),
    save: (connection: ConnectionConfig) => invoke('connections:save', connection),
    remove: (id: string) => invoke('connections:delete', id),
    test: (connection: ConnectionConfig) => invoke('connections:test', connection),
  },

  db: {
    connect: (id: string) => invoke('db:connect', id),
    disconnect: (id: string) => invoke('db:disconnect', id),
    schemas: (id: string) => invoke('db:schemas', id),
    tables: (id: string, schema: string) => invoke('db:tables', id, schema),
    columns: (id: string, ref: TableRef) => invoke('db:columns', id, ref),
    rows: (id: string, ref: TableRef, page: PageRequest) => invoke('db:rows', id, ref, page),
    query: (id: string, sql: string) => invoke('db:query', id, sql),
    applyChanges: (id: string, ref: TableRef, changes: RowChangeSet) => invoke('db:applyChanges', id, ref, changes),
    createTable: (id: string, ref: TableRef, columns: ColumnDefinition[]) => invoke('db:createTable', id, ref, columns),
    dropTable: (id: string, ref: TableRef, kind: 'table' | 'view') => invoke('db:dropTable', id, ref, kind),
    addColumn: (id: string, ref: TableRef, column: ColumnDefinition) => invoke('db:addColumn', id, ref, column),
    renameColumn: (id: string, ref: TableRef, from: string, to: string) => invoke('db:renameColumn', id, ref, from, to),
    dropColumn: (id: string, ref: TableRef, column: string) => invoke('db:dropColumn', id, ref, column),
  },

  dialog: {
    openFile: (options: FileDialogOptions) => invoke('dialog:openFile', options),
    saveFile: (options: FileDialogOptions) => invoke('dialog:saveFile', options),
    openImage: (title?: string) => invoke('dialog:openImage', title),
  },

  http: {
    send: (payload: HttpSendPayload) => invoke('http:send', payload),
    cancel: (executionId: string) => invoke('http:cancel', executionId),
  },

  ssh: {
    list: () => invoke('ssh:list'),
    save: (server: SshServerConfig) => invoke('ssh:save', server),
    remove: (id: string) => invoke('ssh:delete', id),
    test: (server: SshServerConfig) => invoke('ssh:test', server),
    connect: (serverId: string, sessionId: string, size: TerminalSize) => invoke('ssh:connect', serverId, sessionId, size),
    write: (sessionId: string, data: string) => invoke('ssh:write', sessionId, data),
    resize: (sessionId: string, size: TerminalSize) => invoke('ssh:resize', sessionId, size),
    disconnect: (sessionId: string) => invoke('ssh:disconnect', sessionId),
    localProfiles: () => invoke('terminal:profiles'),
    loadTabs: () => invoke('terminal:loadTabs'),
    saveTabs: (state: SavedTerminalTabs) => invoke('terminal:saveTabs', state),
    forgetHostKey: (server: SshServerConfig) => invoke('ssh:forgetHostKey', server),
    pickKeyFile: () => invoke('ssh:pickKeyFile'),
    checkKey: (privateKey: string, passphrase?: string) => invoke('ssh:checkKey', privateKey, passphrase),
    history: (serverId: string) => invoke('ssh:history', serverId),
    addHistory: (serverId: string, command: string) => invoke('ssh:addHistory', serverId, command),
    clearHistory: (serverId: string, command?: string) => invoke('ssh:clearHistory', serverId, command),
    commands: (serverId: string) => invoke('ssh:commands', serverId),
    saveCommand: (serverId: string, command: { id?: string; name: string; command: string }) =>
      invoke('ssh:saveCommand', serverId, command),
    deleteCommand: (serverId: string, id: string) => invoke('ssh:deleteCommand', serverId, id),
  },

  requests: {
    load: () => invoke('requests:load'),
    save: (store: RequestStore) => invoke('requests:save', store),
  },

  transfer: {
    items: () => invoke('transfer:items'),
    exportFile: (selection: TransferSelection, password: string | null) => invoke('transfer:export', selection, password),
    importText: (text: string, password: string | null) => invoke('transfer:import', text, password),
  },

  bridge: {
    status: () => invoke('bridge:status'),
    configure: (changes: { enabled?: boolean; scopes?: Partial<Record<BridgeScope, boolean>> }) => invoke('bridge:configure', changes),
    reply: (requestId: string, reply: BridgeReply) => invoke('bridge:reply', requestId, reply),
    saveClaudeExtension: () => invoke('bridge:saveClaudeExtension'),
  },

  imports: {
    json: (text: string, source: string) => invoke('import:json', text, source),
    file: (filePath: string) => invoke('import:file', filePath),
    inboxPath: () => invoke('import:inboxPath'),
    openInbox: () => invoke('import:openInbox'),
  },
};
