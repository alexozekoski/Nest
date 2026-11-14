import { blankRequest, isRecord } from '../../src/shared/bridge';
import { DATABASE_TYPES, defaultAuth, defaultBody, defaultSettings } from '../../src/shared/defaults';
import type {
  ConnectionConfig,
  HttpRequestDefinition,
  RequestCollection,
  SshSavedCommand,
  SshServerConfig,
  TransferImportSummary,
  TransferItems,
  TransferSelection,
} from '../../src/shared/types';
import type { KnownHost, KnownHosts } from '../ssh/KnownHosts';
import type { ConnectionRepository } from '../storage/ConnectionRepository';
import type { RequestRepository } from '../storage/RequestRepository';
import type { SshCommandRepository } from '../storage/SshCommandRepository';
import { normalizeServer } from '../storage/SshServerRepository';
import type { SshServerRepository } from '../storage/SshServerRepository';
import { decryptArchive, encryptArchive, NEST_EXPORT_EXTENSION } from './nestArchive';

/** What a `.nest` file contains once decrypted. */
export interface NestExportContent {
  app: 'Nest';
  /** Version of Nest that exported it. */
  appVersion: string;
  exportedAt: string;
  http?: { collections: RequestCollection[]; requests: HttpRequestDefinition[] };
  database?: { connections: ConnectionConfig[] };
  ssh?: {
    /** Servers with their passwords, private keys and passphrases. */
    servers: SshServerConfig[];
    /** Saved commands of the servers whose list was changed (the others use the defaults). */
    commands: Record<string, SshSavedCommand[]>;
    /** Trusted host keys of the servers, keyed by `host:port`. */
    hostKeys?: Record<string, KnownHost>;
  };
}

export interface TransferServices {
  connections: ConnectionRepository;
  requests: RequestRepository;
  sshServers: SshServerRepository;
  sshCommands: SshCommandRepository;
  knownHosts: KnownHosts;
  appVersion: string;
}

const count = () => ({ created: 0, updated: 0 });

const hostId = (host: string, port: number) => `${host.trim().toLowerCase()}:${port}`;

/**
 * Exports HTTP requests, database connections and SSH servers (with their private keys, saved
 * commands and trusted host keys) to an encrypted `.nest` file, and imports such files.
 * Passwords, tokens and keys are included: the file is encrypted with Nest's built-in key, or
 * with an optional password chosen at export (see nestArchive.ts).
 *
 * Importing replaces the items that have the same id and adds the others. Everything is checked
 * before anything is written, so a bad file changes nothing.
 */
export class TransferService {
  constructor(private readonly services: TransferServices) {}

  /** Collections, connections and SSH servers that can be exported (names only, no secrets). */
  items(): TransferItems {
    const store = this.services.requests.load();
    const collectionIds = new Set(store.collections.map((c) => c.id));
    return {
      collections: store.collections.map((c) => ({ id: c.id, name: c.name, requests: store.requests.filter((r) => r.collectionId === c.id).length })),
      ungroupedRequests: store.requests.filter((r) => !r.collectionId || !collectionIds.has(r.collectionId)).length,
      connections: this.services.connections.list().map((c) => ({ id: c.id, name: c.name, type: c.type })),
      sshServers: this.services.sshServers.list().map((s) => ({ id: s.id, name: s.name, address: `${s.username ? `${s.username}@` : ''}${s.host}${s.port !== 22 ? `:${s.port}` : ''}` })),
    };
  }

  /** Text of a `.nest` file with the chosen items, protected by `password` when one is given. */
  exportText(selection: TransferSelection, password?: string | null): string {
    const chosen = checkSelection(selection);
    const content: NestExportContent = { app: 'Nest', appVersion: this.services.appVersion, exportedAt: new Date().toISOString() };

    if (chosen.collectionIds.size || selection.ungroupedRequests) {
      const store = this.services.requests.load();
      const known = new Set(store.collections.map((c) => c.id));
      const collections = store.collections.filter((c) => chosen.collectionIds.has(c.id));
      if (collections.length !== chosen.collectionIds.size) throw new Error('A chosen collection no longer exists. Open the Export dialog again.');
      const requests = store.requests.filter((r) =>
        r.collectionId && known.has(r.collectionId) ? chosen.collectionIds.has(r.collectionId) : selection.ungroupedRequests,
      );
      content.http = { collections, requests };
    }

    if (chosen.connectionIds.size) {
      const connections = this.services.connections.list().filter((c) => chosen.connectionIds.has(c.id));
      if (connections.length !== chosen.connectionIds.size) throw new Error('A chosen connection no longer exists. Open the Export dialog again.');
      content.database = { connections };
    }

    if (chosen.sshServerIds.size) {
      const servers = this.services.sshServers.list().filter((s) => chosen.sshServerIds.has(s.id));
      if (servers.length !== chosen.sshServerIds.size) throw new Error('A chosen SSH server no longer exists. Open the Export dialog again.');
      const commands: Record<string, SshSavedCommand[]> = {};
      const hostKeys: Record<string, KnownHost> = {};
      for (const server of servers) {
        if (this.services.sshCommands.isCustomized(server.id)) commands[server.id] = this.services.sshCommands.list(server.id);
        const known = this.services.knownHosts.get(server.host, server.port);
        if (known) hostKeys[hostId(server.host, server.port)] = known;
      }
      content.ssh = { servers, commands, hostKeys };
    }
    return encryptArchive(content, password);
  }

  /** `nest-<item name>-<date>.nest` for a single item, `nest-export-<date>.nest` otherwise. */
  suggestedFileName(selection: TransferSelection): string {
    const date = new Date().toISOString().slice(0, 10);
    const items = this.items();
    const names = [
      ...items.collections.filter((c) => selection.collectionIds.includes(c.id)).map((c) => c.name),
      ...(selection.ungroupedRequests ? ['requests'] : []),
      ...items.connections.filter((c) => selection.connectionIds.includes(c.id)).map((c) => c.name),
      ...items.sshServers.filter((s) => selection.sshServerIds.includes(s.id)).map((s) => s.name),
    ];
    const slug = names.length === 1 ? names[0].normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) : '';
    return `nest-${slug || 'export'}-${date}.${NEST_EXPORT_EXTENSION}`;
  }

  /** Imports the text of a `.nest` file (`password` only for files exported with one). */
  importText(text: string, password?: string | null): TransferImportSummary {
    const content = decryptArchive(text, password);
    if (!isRecord(content) || content.app !== 'Nest') throw new Error('This Nest export file is damaged.');
    const summary: TransferImportSummary = {
      exportedAt: typeof content.exportedAt === 'string' ? content.exportedAt : '',
      collections: count(),
      requests: count(),
      connections: count(),
      sshServers: count(),
      connectionIds: [],
      sshServerIds: [],
    };
    const now = new Date().toISOString();

    /* ---- Phase 1: check everything and build the new state in memory ---- */

    let requestStore: ReturnType<RequestRepository['load']> | null = null;
    if (content.http !== undefined) {
      const http = section(content.http, 'http', ['collections', 'requests']);
      requestStore = this.services.requests.load();
      for (const item of list(http.collections, 'http.collections')) {
        const collection: RequestCollection = { id: text_(item.id, 'collection id'), name: String(item.name ?? '').trim() || 'Imported', createdAt: String(item.createdAt ?? now) };
        upsert(requestStore.collections, collection, summary.collections);
      }
      const collectionIds = new Set(requestStore.collections.map((c) => c.id));
      for (const item of list(http.requests, 'http.requests')) {
        const request = normalizeRequest(item, now);
        if (request.collectionId && !collectionIds.has(request.collectionId)) request.collectionId = null;
        upsert(requestStore.requests, request, summary.requests);
      }
    }

    let connections: ConnectionConfig[] | null = null;
    if (content.database !== undefined) {
      const database = section(content.database, 'database', ['connections']);
      const existing = new Set(this.services.connections.list().map((c) => c.id));
      connections = list(database.connections, 'database.connections').map((item) => {
        const id = text_(item.id, 'connection id');
        if (!DATABASE_TYPES.includes(item.type as ConnectionConfig['type'])) throw new Error(`Connection "${String(item.name)}" has an unknown type.`);
        if (existing.has(id)) summary.connections.updated++;
        else summary.connections.created++;
        summary.connectionIds.push(id);
        return { ...(item as unknown as ConnectionConfig), id, name: String(item.name ?? '') };
      });
    }

    let servers: SshServerConfig[] | null = null;
    let commands: Record<string, Partial<SshSavedCommand>[]> = {};
    const hostKeys: { host: string; port: number; key: KnownHost }[] = [];
    if (content.ssh !== undefined) {
      const ssh = section(content.ssh, 'ssh', ['servers']);
      const existing = new Set(this.services.sshServers.list().map((s) => s.id));
      servers = list(ssh.servers, 'ssh.servers').map((item) => {
        const server = normalizeServer({ ...(item as unknown as SshServerConfig), id: text_(item.id, 'server id') });
        if (existing.has(server.id)) summary.sshServers.updated++;
        else summary.sshServers.created++;
        summary.sshServerIds.push(server.id);
        return server;
      });
      if (ssh.hostKeys !== undefined) {
        if (!isRecord(ssh.hostKeys)) throw new Error('This Nest export file is damaged (ssh.hostKeys).');
        for (const server of servers) {
          const key = ssh.hostKeys[hostId(server.host, server.port)];
          if (isRecord(key) && typeof key.fingerprint === 'string' && /^SHA256:/.test(key.fingerprint) && typeof key.keyType === 'string') {
            hostKeys.push({ host: server.host, port: server.port, key: { fingerprint: key.fingerprint, keyType: key.keyType, addedAt: String(key.addedAt ?? now) } });
          }
        }
      }
      if (ssh.commands !== undefined) {
        if (!isRecord(ssh.commands)) throw new Error('This Nest export file is damaged (ssh.commands).');
        const ids = new Set(servers.map((s) => s.id));
        commands = Object.fromEntries(
          Object.entries(ssh.commands).filter(([id]) => ids.has(id)) as [string, Partial<SshSavedCommand>[]][],
        );
      }
    }

    if (!requestStore && !connections && !servers) throw new Error('This Nest export file is empty.');

    /* ---- Phase 2: write ---- */

    if (requestStore) this.services.requests.save(requestStore);
    if (connections?.length) this.services.connections.saveAll(connections);
    if (servers?.length) this.services.sshServers.saveAll(servers);
    this.services.sshCommands.replaceAll(commands);
    // A host key already trusted on this computer is never replaced by one from a file.
    for (const { host, port, key } of hostKeys) {
      if (!this.services.knownHosts.get(host, port)) this.services.knownHosts.add(host, port, key.fingerprint, key.keyType);
    }
    return summary;
  }
}

/** Checks a selection received over IPC. */
function checkSelection(selection: TransferSelection): { collectionIds: Set<string>; connectionIds: Set<string>; sshServerIds: Set<string> } {
  const ids = (value: unknown, name: string): Set<string> => {
    if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) throw new Error(`Invalid export selection (${name}).`);
    return new Set(value as string[]);
  };
  if (!isRecord(selection)) throw new Error('Invalid export selection.');
  const chosen = {
    collectionIds: ids(selection.collectionIds, 'collections'),
    connectionIds: ids(selection.connectionIds, 'connections'),
    sshServerIds: ids(selection.sshServerIds, 'SSH servers'),
  };
  if (!chosen.collectionIds.size && !selection.ungroupedRequests && !chosen.connectionIds.size && !chosen.sshServerIds.size) {
    throw new Error('Choose at least one item to export.');
  }
  return chosen;
}

function section(value: unknown, name: string, required: string[]): Record<string, unknown> {
  if (!isRecord(value) || required.some((key) => !Array.isArray(value[key]))) throw new Error(`This Nest export file is damaged (${name}).`);
  return value;
}

function list(value: unknown, name: string): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.some((item) => !isRecord(item))) throw new Error(`This Nest export file is damaged (${name}).`);
  return value as Record<string, unknown>[];
}

function text_(value: unknown, what: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`This Nest export file is damaged (missing ${what}).`);
  return value;
}

/** Replaces the item with the same id, or adds it. */
function upsert<T extends { id: string }>(items: T[], item: T, counter: { created: number; updated: number }): void {
  const index = items.findIndex((existing) => existing.id === item.id);
  if (index >= 0) {
    items[index] = item;
    counter.updated++;
  } else {
    items.push(item);
    counter.created++;
  }
}

/** A request from a file, with every field present and of the right kind. */
function normalizeRequest(item: Record<string, unknown>, now: string): HttpRequestDefinition {
  const id = text_(item.id, 'request id');
  const base = blankRequest(id, now);
  const pairs = (value: unknown) =>
    Array.isArray(value)
      ? value.filter(isRecord).map((p, i) => ({
          id: typeof p.id === 'string' && p.id ? p.id : `${id}-${i}`,
          key: String(p.key ?? ''),
          value: String(p.value ?? ''),
          enabled: p.enabled !== false,
        }))
      : [];
  const body = isRecord(item.body) ? item.body : {};
  const auth = isRecord(item.auth) ? item.auth : {};
  const settings = isRecord(item.settings) ? item.settings : {};
  return {
    ...base,
    name: String(item.name ?? '').trim() || 'Untitled request',
    collectionId: typeof item.collectionId === 'string' && item.collectionId ? item.collectionId : null,
    method: typeof item.method === 'string' ? (item.method.toUpperCase() as HttpRequestDefinition['method']) : 'GET',
    url: String(item.url ?? ''),
    params: pairs(item.params),
    headers: pairs(item.headers),
    body: { ...defaultBody(), ...(body as object), form: pairs(body.form) } as HttpRequestDefinition['body'],
    auth: { ...defaultAuth(), ...(auth as object) } as HttpRequestDefinition['auth'],
    settings: { ...defaultSettings(), ...(settings as object) } as HttpRequestDefinition['settings'],
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : now,
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : now,
  };
}
