/**
 * Nest connector for Claude: a Model Context Protocol (MCP) server over stdio.
 *
 * The Claude desktop app starts this file (with Nest's own executable in Node mode, see
 * ClaudeConnector.ts) and talks JSON-RPC over stdin/stdout. Every tool call is passed to the
 * running Nest over its local channel (`NEST_PIPE`: a named pipe on Windows, a Unix socket
 * elsewhere), so the extension settings and rules apply: saved database connections and SSH
 * credentials are out of reach. No network port is opened, nothing is written to disk.
 *
 * Runs without Electron APIs: only Node built-ins and the shared bridge rules.
 */
import net from 'node:net';
import readline from 'node:readline';
import { BRIDGE_COMMANDS, commandTimeoutMs } from '../../src/shared/bridge';

const SERVER_VERSION = '1.0.0';
const DEFAULT_PROTOCOL = '2024-11-05';
const ANSWER_TIMEOUT_MS = 75_000;

type Json = Record<string, unknown>;
type Schema = Json;

const text = (description: string): Schema => ({ type: 'string', description });
const int = (description: string): Schema => ({ type: 'integer', description });
const pairs = (description: string): Schema => ({
  description: `${description} Either [{ "key", "value", "enabled"? }] or { "Name": "value" }.`,
  anyOf: [
    { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string' }, enabled: { type: 'boolean' } }, required: ['key'] } },
    { type: 'object', additionalProperties: { type: 'string' } },
  ],
});
const requestFields: Json = {
  name: text('Request name.'),
  collectionId: { type: ['string', 'null'], description: 'Collection id, or null for no collection.' },
  method: text('GET, POST, PUT, PATCH, DELETE, QUERY, HEAD or OPTIONS.'),
  url: text('Full URL. Query parameters in it are kept in sync with "params".'),
  params: pairs('Query parameters.'),
  headers: pairs('Headers.'),
  body: {
    type: 'object',
    description: 'Body: { "mode": "none|json|text|xml|form-urlencoded|multipart", "raw": "<text>", "form": [...] }. JSON bodies go as text in "raw".',
  },
  auth: { type: 'object', description: 'Auth: { "type": "none|bearer|basic", "token", "username", "password" }. Only the fields sent change.' },
  settings: { type: 'object', description: '{ "timeoutMs": 30000, "followRedirects": true }' },
};

/** Input schema of each bridge command (tool `nest_<command with _>`). */
const SCHEMAS: Record<string, { properties: Json; required?: string[] }> = {
  help: { properties: {} },
  'http.collections.list': { properties: {} },
  'http.collections.create': { properties: { name: text('Collection name.') }, required: ['name'] },
  'http.collections.update': { properties: { id: text('Collection id.'), name: text('New name.') }, required: ['id', 'name'] },
  'http.collections.delete': { properties: { id: text('Collection id. Its requests are deleted too: ask the user first.') }, required: ['id'] },
  'http.requests.list': {
    properties: {
      collectionId: { type: ['string', 'null'], description: 'Only this collection; null for requests outside collections.' },
      query: text('Text to find in the name, method or URL.'),
      limit: int('Most requests to return (default 500).'),
    },
  },
  'http.requests.get': { properties: { id: text('Request id.') }, required: ['id'] },
  'http.requests.create': { properties: { ...requestFields, open: { type: 'boolean', description: 'Open it in a tab.' } } },
  'http.requests.update': { properties: { id: text('Request id.'), ...requestFields }, required: ['id'] },
  'http.requests.delete': { properties: { id: text('Request id. Ask the user first: secrets cannot be recreated.') }, required: ['id'] },
  'db.tabs.list': { properties: {} },
  'db.tabs.get': { properties: { id: text('Tab id.'), maxRows: int('Most rows per grid (default 200, max 1000).') }, required: ['id'] },
  'db.connections.create': {
    properties: {
      type: text('postgres, mysql or sqlite.'),
      name: text('Connection name.'),
      host: text('Host (network engines).'),
      port: int('Port (default 5432 / 3306).'),
      user: text('User name.'),
      password: text('Password.'),
      database: text('Default database.'),
      ssl: { type: 'boolean', description: 'Use TLS.' },
      filePath: text('Absolute path of the SQLite file.'),
      color: text('Hex color, e.g. #3b82f6.'),
      test: { type: 'boolean', description: 'Test the connection first; nothing is saved if it fails.' },
    },
    required: ['type'],
  },
  'ssh.servers.list': { properties: {} },
  'ssh.servers.create': {
    properties: {
      host: text('Host name or IP address.'),
      username: text('User to log in as.'),
      name: text('Server name (default user@host).'),
      port: int('Port (default 22).'),
      password: text('Password (or give privateKey).'),
      privateKey: text('Private key text (OpenSSH, PEM or PuTTY .ppk), instead of a password.'),
      passphrase: text('Passphrase of an encrypted private key.'),
      color: text('Hex color, e.g. #3b82f6.'),
      test: { type: 'boolean', description: 'Log in once first; nothing is saved if it fails.' },
      open: { type: 'boolean', description: 'Also open a terminal tab on it.' },
    },
    required: ['host', 'username'],
  },
  'ssh.tabs.open': { properties: { serverId: text('Saved server id (see nest_ssh_servers_list).') }, required: ['serverId'] },
  'ssh.tabs.reconnect': { properties: { id: text('Terminal tab id.') }, required: ['id'] },
  'ssh.tabs.close': { properties: { id: text('Terminal tab id.') }, required: ['id'] },
  'ssh.tabs.list': { properties: {} },
  'ssh.tabs.read': { properties: { id: text('Terminal tab id.'), lines: int('Last lines to read (default 100, max 2000).') }, required: ['id'] },
  'ssh.tabs.write': {
    properties: {
      id: text('Terminal tab id.'),
      text: text('Text to type.'),
      keys: { description: 'Key name or list: enter, tab, escape, backspace, up, down, left, right, ctrl+c…', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      enter: { type: 'boolean', description: 'Press Enter at the end.' },
    },
    required: ['id'],
  },
  'ssh.tabs.run': {
    properties: {
      id: text('Terminal tab id.'),
      command: text('One line of shell to run at the prompt.'),
      timeoutMs: int('Most time to wait for output (default 10000, max 60000).'),
      quietMs: int('Stop after this long without output (default 800).'),
    },
    required: ['id', 'command'],
  },
  'terminal.shells': { properties: {} },
  'terminal.tabs.open': {
    properties: {
      shell: text('cmd or powershell on Windows; shell on macOS / Linux. Default: the first one.'),
      admin: { type: 'boolean', description: 'Open as administrator: the user must approve it (Windows prompt, or the sudo password).' },
    },
  },
  'terminal.tabs.list': { properties: {} },
  'terminal.tabs.read': { properties: { id: text('Console tab id.'), lines: int('Last lines to read (default 100, max 2000).') }, required: ['id'] },
  'terminal.tabs.write': {
    properties: {
      id: text('Console tab id.'),
      text: text('Text to type.'),
      keys: { description: 'Key name or list: enter, tab, escape, backspace, up, down, left, right, ctrl+c…', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
      enter: { type: 'boolean', description: 'Press Enter at the end.' },
    },
    required: ['id'],
  },
  'terminal.tabs.run': {
    properties: {
      id: text('Console tab id.'),
      command: text('One line to run at the console prompt.'),
      timeoutMs: int('Most time to wait for output (default 10000, max 60000).'),
      quietMs: int('Stop after this long without output (default 800).'),
    },
    required: ['id', 'command'],
  },
  'terminal.tabs.reconnect': { properties: { id: text('Console tab id.') }, required: ['id'] },
  'terminal.tabs.close': { properties: { id: text('Console tab id.') }, required: ['id'] },
};

const toolName = (command: string) => `nest_${command.replace(/\./g, '_')}`;
const TOOLS = Object.entries(BRIDGE_COMMANDS).map(([command, info]) => {
  const schema = SCHEMAS[command] ?? { properties: {} };
  return {
    command,
    name: toolName(command),
    description: `Nest app (HTTP client, database client, SSH terminal). ${info.description}`,
    inputSchema: { type: 'object', properties: schema.properties, ...(schema.required ? { required: schema.required } : {}) },
  };
});

function pipePath(): string {
  const pipe = process.env.NEST_PIPE;
  if (!pipe) throw new Error('NEST_PIPE is not set: save the extension again in Nest (Extension dialog) and reinstall it.');
  return pipe;
}

let nextId = 0;

/** Sends one command to the running Nest over its local channel and waits for the answer. */
export function callBridge(command: string, args: Json, pipe = pipePath(), timeoutMs = ANSWER_TIMEOUT_MS): Promise<unknown> {
  const id = `mcp-${process.pid}-${++nextId}`;
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipe);
    let buffer = '';
    let settled = false;
    const finish = (error: Error | null, data?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(data);
    };
    const timer = setTimeout(() => finish(new Error(`Nest did not answer within ${Math.round(timeoutMs / 1000)} seconds.`)), timeoutMs);
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(`${JSON.stringify({ id, command, args })}\n`));
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      let reply: Json;
      try {
        reply = JSON.parse(buffer.slice(0, newline));
      } catch {
        finish(new Error('Nest sent an answer that is not valid JSON.'));
        return;
      }
      if (reply.ok) finish(null, reply.data);
      else finish(new Error(String(reply.error ?? 'Nest answered with an error.')));
    });
    socket.once('error', (error: NodeJS.ErrnoException) => {
      const closed = ['ENOENT', 'ECONNREFUSED', 'EPIPE', 'ECONNRESET'].includes(error.code ?? '');
      finish(new Error(closed ? 'Nest is not running. Ask the user to open Nest.' : `Cannot reach Nest: ${error.message}`));
    });
    socket.once('close', () => finish(new Error('Nest closed the connection before answering.')));
  });
}

/** Handles one JSON-RPC message; returns the response, or null for notifications. */
export async function handleMessage(message: Json): Promise<Json | null> {
  const id = message.id;
  const isRequest = id !== undefined && id !== null;
  const reply = (result: unknown): Json => ({ jsonrpc: '2.0', id, result });
  const fail = (code: number, msg: string): Json => ({ jsonrpc: '2.0', id, error: { code, message: msg } });
  const params = (message.params ?? {}) as Json;

  switch (message.method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof params.protocolVersion === 'string' ? params.protocolVersion : DEFAULT_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'nest', version: SERVER_VERSION },
        instructions:
          'Tools for the Nest desktop app while it runs: saved HTTP requests (with their real values), ' +
          'what open database tabs show (saved connections are never readable), SSH (list servers without credentials, add a server, open terminals, read, type, run) and consoles of this computer (Command Prompt, PowerShell, shell; administrator after the user approves). ' +
          'Call nest_help first to see what is allowed right now. Ask the user before deleting anything.',
      });
    case 'ping':
      return isRequest ? reply({}) : null;
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === params.name);
      if (!tool) return fail(-32602, `Unknown tool: ${String(params.name)}`);
      const args = params.arguments && typeof params.arguments === 'object' ? (params.arguments as Json) : {};
      try {
        const data = await callBridge(tool.command, args, undefined, Math.max(ANSWER_TIMEOUT_MS, commandTimeoutMs(tool.command, args) + 10_000));
        return reply({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
      } catch (error) {
        return reply({ content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }], isError: true });
      }
    }
    default:
      return isRequest ? fail(-32601, `Method not found: ${String(message.method)}`) : null;
  }
}

function main(): void {
  const send = (message: Json) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const lines = readline.createInterface({ input: process.stdin });
  const pending = new Set<Promise<void>>();
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let message: Json;
    try {
      message = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    const work = handleMessage(message).then((response) => {
      if (response) send(response);
    });
    pending.add(work);
    void work.finally(() => pending.delete(work));
  });
  // Calls still running when the client closes stdin are answered before exiting.
  lines.on('close', () => void Promise.allSettled([...pending]).then(() => process.exit(0)));
  process.stderr.write(`[nest-mcp] Ready (Nest channel: ${process.env.NEST_PIPE ?? 'not set'}).\n`);
}

// Claude may load this file through its own launcher (so `require.main` is not this module):
// start unless a test loads it as a library.
if (process.env.NEST_MCP_LIBRARY !== '1') main();
