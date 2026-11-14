import { reactive, ref } from 'vue';
import { api } from '@/api';
import type { ConnectionConfig, TableInfo } from '@/shared/types';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

/** Key used to cache the table list of one schema. */
export const schemaKey = (connectionId: string, schema: string): string => `${connectionId}::${schema}`;

/* Module-level state: shared by every component that calls useConnections(). */
const connections = ref<ConnectionConfig[]>([]);
const status = reactive<Record<string, ConnectionStatus>>({});
const versions = reactive<Record<string, string>>({});
const schemas = reactive<Record<string, string[]>>({});
const tables = reactive<Record<string, TableInfo[]>>({});

function forgetSession(id: string): void {
  delete schemas[id];
  delete versions[id];
  for (const key of Object.keys(tables)) {
    if (key.startsWith(`${id}::`)) delete tables[key];
  }
}

async function load(): Promise<void> {
  connections.value = await api.connections.list();
}

function getConnection(id: string): ConnectionConfig | undefined {
  return connections.value.find((c) => c.id === id);
}

/** Creates or updates a connection. An open session is closed so new settings apply. */
async function save(config: ConnectionConfig): Promise<ConnectionConfig> {
  const saved = await api.connections.save(config);
  const index = connections.value.findIndex((c) => c.id === saved.id);
  if (index >= 0) {
    connections.value.splice(index, 1, saved);
    if (status[saved.id] === 'connected') await disconnect(saved.id);
  } else {
    connections.value.push(saved);
  }
  return saved;
}

async function remove(id: string): Promise<void> {
  await api.connections.remove(id);
  connections.value = connections.value.filter((c) => c.id !== id);
  delete status[id];
  forgetSession(id);
}

/** Connections being opened, so concurrent callers share one attempt. */
const pending = new Map<string, Promise<void>>();

function connect(id: string): Promise<void> {
  const running = pending.get(id);
  if (running) return running;

  const attempt = (async () => {
    status[id] = 'connecting';
    try {
      versions[id] = await api.db.connect(id);
      status[id] = 'connected';
      await loadSchemas(id);
    } catch (error) {
      status[id] = 'error';
      throw error;
    } finally {
      pending.delete(id);
    }
  })();
  pending.set(id, attempt);
  return attempt;
}

async function disconnect(id: string): Promise<void> {
  try {
    await api.db.disconnect(id);
  } finally {
    status[id] = 'disconnected';
    forgetSession(id);
  }
}

async function ensureConnected(id: string): Promise<void> {
  if (status[id] !== 'connected') await connect(id);
}

async function loadSchemas(id: string): Promise<string[]> {
  const list = await api.db.schemas(id);
  schemas[id] = list;
  return list;
}

async function loadTables(id: string, schema: string): Promise<TableInfo[]> {
  const list = await api.db.tables(id, schema);
  tables[schemaKey(id, schema)] = list;
  return list;
}

/**
 * Saved connections plus the state of their live sessions (status, schemas, tables).
 */
export function useConnections() {
  return {
    connections,
    status,
    versions,
    schemas,
    tables,
    load,
    getConnection,
    save,
    remove,
    connect,
    disconnect,
    ensureConnected,
    loadSchemas,
    loadTables,
  };
}
