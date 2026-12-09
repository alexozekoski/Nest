/*
 * In-page fake of the Electron bridge (window.nest) with state and a call log.
 * Injected with page.addInitScript, so it must be self-contained. Tests read
 * window.__calls, set window.__fail[channel] to simulate errors and use window.__listeners
 * to push main-process events.
 */
module.exports = function installMock(preset) {
  const now = '2026-01-01T00:00:00.000Z';
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const state = {
    connections: preset.connections || [],
    schemas: preset.schemas || { postgres: ['public', 'sales'], sqlite: ['main'], mysql: ['shop'] },
    tables: preset.tables || {},
    columns: preset.columns || {},
    rows: preset.rows || {},
    tableStats: preset.tableStats || {},
    requests: preset.requests || { collections: [], requests: [] },
    sshServers: preset.sshServers || [],
    sshHistory: preset.sshHistory || {},
    sshSessions: {},
    sshCommands: preset.sshCommands || {},
    terminalTabs: preset.terminalTabs || null,
    bridge: { enabled: true, scopes: { http: true, database: true, ssh: true, terminal: true }, listening: true },
    bridgeReplies: {},
    counter: 0,
  };
  const DEFAULT_COMMANDS = [{ id: 'default-files-by-size', name: 'Files by size', command: 'ls -lhS' }];
  window.__state = state;
  window.__calls = [];
  window.__fail = {};
  window.__listeners = [];
  window.__clipboard = '';
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: async (t) => { window.__clipboard = t; }, readText: async () => window.__clipboard },
  });

  const statementResult = (sql) => {
    const kw = (sql.trim().match(/^[a-z]+/i) || ['SQL'])[0].toUpperCase();
    if (kw === 'SELECT' || kw === 'WITH') return { columns: ['id', 'name'], rows: [[1, 'Ada'], [2, 'Alan']], affectedRows: null, command: kw, durationMs: 2, truncated: false };
    return { columns: [], rows: [], affectedRows: 1, command: kw, durationMs: 1, truncated: false };
  };

  /* Fake remote shell: echoes keys, keeps the typed line, answers Enter with "output of <line>". */
  const emit = (event) => setTimeout(() => window.__listeners.forEach((l) => l(event)), 2);
  const PROMPT = 'ana@web:~$ ';
  const shellInput = (sessionId, data) => {
    const session = state.sshSessions[sessionId];
    if (!session) return;
    let out = '';
    for (const ch of data) {
      if (ch === '\r') {
        const line = session.line;
        session.line = '';
        if (line.trim() === 'exit') {
          emit({ type: 'ssh-data', sessionId, data: out + '\r\nlogout\r\n' });
          delete state.sshSessions[sessionId];
          emit({ type: 'ssh-closed', sessionId });
          return;
        }
        out += '\r\n' + (line.trim() ? `output of ${line.trim()}\r\n` : '') + (session.prompt || PROMPT);
      } else if (ch === '\x15' || (ch === '\x1b' && session.prompt)) {
        // Ctrl+U clears the line in bash; Escape does in Command Prompt / PowerShell.
        session.line = '';
        out += '\r' + (session.prompt || PROMPT) + '\x1b[K';
      } else if (ch === '\x7f') {
        if (session.line) {
          session.line = session.line.slice(0, -1);
          out += '\b\x1b[K';
        }
      } else if (ch >= ' ') {
        session.line += ch;
        out += ch;
      }
    }
    if (out) emit({ type: 'ssh-data', sessionId, data: out });
  };

  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const respond = (status, contentType, body, encoding = 'utf8', extraHeaders = []) => ({
    status, statusText: status === 200 ? 'OK' : status === 404 ? 'Not Found' : 'Error',
    headers: [['content-type', contentType], ...extraHeaders], body, bodyEncoding: encoding, contentType,
    sizeBytes: body.length, durationMs: 42, url: 'https://x', redirected: false,
  });

  /* Bridge: tests call window.__bridge(command, args) as if the main process had read a command file. */
  const bridgeWaiters = {};
  window.__bridge = (command, args = {}) =>
    new Promise((resolve) => {
      const requestId = `br${++state.counter}`;
      bridgeWaiters[requestId] = resolve;
      emit({ type: 'bridge-request', requestId, command, args });
    });

  const handlers = {
    'app:info': () => ({ name: 'Nest', version: '0.1.0', platform: 'win32', electron: '45.3.1', node: '22.20.0', chrome: '142', userDataPath: 'C:\\Users\\x\\AppData\\Roaming\\Nest' }),
    'connections:list': () => clone(state.connections),
    'connections:save': (c) => {
      const saved = { ...c, id: c.id || `conn${++state.counter}`, createdAt: c.createdAt || now, updatedAt: now };
      const i = state.connections.findIndex((x) => x.id === saved.id);
      if (i >= 0) state.connections[i] = saved; else state.connections.push(saved);
      return clone(saved);
    },
    'connections:delete': (id) => { state.connections = state.connections.filter((c) => c.id !== id); },
    'connections:test': (c) => { if (c.host === 'bad') throw new Error('connect ECONNREFUSED 127.0.0.1:5432'); return 'PostgreSQL 16.1'; },
    'db:connect': (id) => { const c = state.connections.find((x) => x.id === id); if (!c) throw new Error('Connection not found.'); if (c.host === 'down') throw new Error('connect ETIMEDOUT'); return 'PostgreSQL 16.1'; },
    'db:disconnect': () => undefined,
    'db:schemas': (id) => state.schemas[state.connections.find((x) => x.id === id).type],
    'db:tables': (id, schema) => clone(state.tables[schema] || []).map((t) => ({ ...t, ...(state.tableStats[t.name] || {}) })),
    'db:columns': (id, ref) => clone(state.columns[ref.table] || []),
    'db:rows': (id, ref, page) => {
      let rows = clone(state.rows[ref.table] || []);
      const cols = state.columns[ref.table] || [];
      if (page.orderBy) {
        const i = cols.findIndex((c) => c.name === page.orderBy.column);
        rows.sort((a, b) => (a[i] > b[i] ? 1 : -1) * (page.orderBy.direction === 'desc' ? -1 : 1));
      }
      return { columns: clone(cols), rows: rows.slice(page.offset, page.offset + page.limit), totalRows: rows.length, offset: page.offset, limit: page.limit };
    },
    'db:query': (id, sql) => {
      if (/boom/i.test(sql)) throw new Error('syntax error at or near "boom"');
      return sql.split(';').map((s) => s.trim()).filter(Boolean).map(statementResult);
    },
    'db:applyChanges': (id, ref, changes) => ({ inserted: changes.inserts.length, updated: changes.updates.length, deleted: changes.deletes.length }),
    'db:createTable': (id, ref, columns) => {
      (state.tables[ref.schema] = state.tables[ref.schema] || []).push({ name: ref.table, type: 'table' });
      state.columns[ref.table] = columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, defaultValue: c.defaultValue ?? null, primaryKey: !!c.primaryKey }));
      state.rows[ref.table] = [];
    },
    'db:dropTable': (id, ref) => { state.tables[ref.schema] = (state.tables[ref.schema] || []).filter((t) => t.name !== ref.table); },
    'db:addColumn': (id, ref, col) => { state.columns[ref.table].push({ name: col.name, type: col.type, nullable: col.nullable, defaultValue: col.defaultValue ?? null, primaryKey: false }); (state.rows[ref.table] || []).forEach((r) => r.push(null)); },
    'db:renameColumn': (id, ref, from, to) => { state.columns[ref.table].find((c) => c.name === from).name = to; },
    'db:dropColumn': (id, ref, name) => { const i = state.columns[ref.table].findIndex((c) => c.name === name); state.columns[ref.table].splice(i, 1); (state.rows[ref.table] || []).forEach((r) => r.splice(i, 1)); },
    'dialog:openFile': () => 'C:\\data\\picked.db',
    'dialog:saveFile': () => 'C:\\data\\new.db',
    'http:send': (p) => {
      const url = p.url;
      if (url.includes('/fail')) throw new Error('Connection refused: nothing is listening at that address.');
      if (url.includes('/xml')) return respond(200, 'application/xml', '<root><item id="1">A</item><item id="2">B</item></root>');
      if (url.includes('/html')) return respond(200, 'text/html; charset=utf-8', '<html><body><h1>Hello</h1></body></html>');
      if (url.includes('/img')) return respond(200, 'image/png', PNG, 'base64');
      if (url.includes('/bin')) return respond(200, 'application/octet-stream', 'AAEC', 'base64');
      if (url.includes('/404')) return respond(404, 'application/json', '{"error":"missing"}');
      return respond(200, 'application/json', JSON.stringify({ ok: true, items: [1, 2, 3] }), 'utf8', [['x-test', 'yes']]);
    },
    'http:cancel': () => undefined,
    'requests:load': () => clone(state.requests),
    'requests:save': (s) => { state.requests = clone(s); },
    'import:json': (text, source) => {
      let data;
      try { data = JSON.parse(text); } catch (e) { throw new Error('The JSON could not be imported:\n- Not valid JSON: ' + e.message); }
      const warnings = data.info ? ['Pre-request and test scripts are not supported and were skipped.'] : [];
      return { source, connections: { created: 0, updated: 0 }, collections: { created: data.info ? 1 : 0 }, requests: { created: 1, updated: 0 }, requestIds: [], connectionIds: [], warnings };
    },
    'import:file': () => { throw new Error('not used'); },
    'import:inboxPath': () => 'C:\\project\\inbox',
    'import:openInbox': () => undefined,
    'dialog:openImage': () => ({ name: 'logo.png', dataUrl: `data:image/png;base64,${PNG}` }),

    'ssh:list': () => clone(state.sshServers),
    'ssh:save': (s) => {
      const saved = { ...s, id: s.id || `ssh${++state.counter}`, port: Number(s.port) || 22, createdAt: s.createdAt || now, updatedAt: now };
      const i = state.sshServers.findIndex((x) => x.id === saved.id);
      if (i >= 0) state.sshServers[i] = saved; else state.sshServers.push(saved);
      return clone(saved);
    },
    'ssh:delete': (id) => { state.sshServers = state.sshServers.filter((s) => s.id !== id); delete state.sshHistory[id]; },
    'ssh:test': (s) => { if (s.host === 'bad') throw new Error('Connection refused by bad:22. Is the SSH server running, and is the port right?'); return `Logged in to ${s.host}:${s.port} as ${s.username}. Host key ssh-ed25519 SHA256:abc (not seen before).`; },
    'terminal:loadTabs': () => clone(state.terminalTabs || { tabs: [], activeId: null }),
    'terminal:saveTabs': (saved) => { state.terminalTabs = clone(saved); },
    'terminal:profiles': () => [
      { id: 'local:cmd', shell: 'cmd', admin: false, name: 'Command Prompt', command: 'cmd.exe' },
      { id: 'local:cmd:admin', shell: 'cmd', admin: true, name: 'Command Prompt (Administrator)', command: 'cmd.exe' },
      { id: 'local:powershell', shell: 'powershell', admin: false, name: 'PowerShell', command: 'powershell.exe -NoLogo' },
      { id: 'local:powershell:admin', shell: 'powershell', admin: true, name: 'PowerShell (Administrator)', command: 'powershell.exe -NoLogo' },
    ],
    'ssh:connect': (serverId, sessionId) => {
      if (serverId.startsWith('local:')) {
        if (state.denyAdmin && serverId.endsWith(':admin')) throw new Error('Windows did not get permission: the administrator console was cancelled.');
        const prompt = serverId.startsWith('local:powershell') ? 'PS C:\\Users\\ana> ' : (serverId.endsWith(':admin') ? 'C:\\Windows\\system32>' : 'C:\\Users\\ana>');
        state.sshSessions[sessionId] = { serverId, line: '', prompt };
        emit({ type: 'ssh-data', sessionId, data: `Microsoft Windows [Version 10.0.26100]\r\n\r\n${prompt}` });
        return { sessionId, serverId, fingerprint: '', keyType: '', newHostKey: false };
      }
      const server = state.sshServers.find((s) => s.id === serverId);
      if (!server) throw new Error('This SSH server no longer exists.');
      if (server.host === 'bad') throw new Error('Connection refused by bad:22. Is the SSH server running, and is the port right?');
      state.sshSessions[sessionId] = { serverId, line: '' };
      emit({ type: 'ssh-data', sessionId, data: `Welcome to Ubuntu 24.04 LTS\r\n${PROMPT}` });
      return { sessionId, serverId, fingerprint: 'SHA256:abc', keyType: 'ssh-ed25519', newHostKey: true };
    },
    'ssh:write': (sessionId, data) => shellInput(sessionId, data),
    'ssh:resize': () => undefined,
    'ssh:disconnect': (sessionId) => { if (state.sshSessions[sessionId]) { delete state.sshSessions[sessionId]; emit({ type: 'ssh-closed', sessionId }); } },
    'ssh:forgetHostKey': () => true,
    'ssh:pickKeyFile': () => ({ path: 'C:\\Users\\ana\\.ssh\\id_ed25519', content: '-----BEGIN OPENSSH PRIVATE KEY-----\nFROMFILE\n-----END OPENSSH PRIVATE KEY-----\n' }),
    'ssh:checkKey': (key, passphrase) => {
      if (/^ssh-/.test(key.trim())) throw new Error('This is a public key. Use the private key instead.');
      if (!/BEGIN OPENSSH PRIVATE KEY/.test(key)) throw new Error('Unrecognized private key (Unsupported key format).');
      if (/ENCRYPTED/.test(key) && !passphrase) throw new Error('This private key is protected by a passphrase: enter it in the Passphrase field.');
      return { type: 'ssh-ed25519', comment: 'ana@laptop' };
    },
    'ssh:history': (id) => clone(state.sshHistory[id] || []),
    'ssh:addHistory': (id, command) => {
      state.sshHistory[id] = [...(state.sshHistory[id] || []).filter((c) => c !== command), command];
      return clone(state.sshHistory[id]);
    },
    'ssh:clearHistory': (id, command) => {
      state.sshHistory[id] = command === undefined ? [] : (state.sshHistory[id] || []).filter((c) => c !== command);
      return clone(state.sshHistory[id]);
    },
    'ssh:commands': (id) => clone(state.sshCommands[id] || DEFAULT_COMMANDS),
    'ssh:saveCommand': (id, c) => {
      if (!c.command.trim()) throw new Error('Enter the command to save.');
      const list = clone(state.sshCommands[id] || DEFAULT_COMMANDS);
      const i = c.id ? list.findIndex((x) => x.id === c.id) : -1;
      const item = { id: c.id || `cmd${++state.counter}`, name: c.name.trim() || c.command.trim(), command: c.command.trim() };
      if (i >= 0) list[i] = item; else list.push(item);
      state.sshCommands[id] = list;
      return clone(list);
    },
    'ssh:deleteCommand': (id, commandId) => {
      state.sshCommands[id] = (state.sshCommands[id] || DEFAULT_COMMANDS).filter((c) => c.id !== commandId);
      return clone(state.sshCommands[id]);
    },

    'bridge:status': () => clone(state.bridge),
    'bridge:configure': (changes) => {
      if (typeof changes.enabled === 'boolean') state.bridge.enabled = changes.enabled;
      Object.assign(state.bridge.scopes, changes.scopes || {});
      return clone(state.bridge);
    },
    'bridge:reply': (requestId, reply) => {
      state.bridgeReplies[requestId] = reply;
      if (bridgeWaiters[requestId]) bridgeWaiters[requestId](clone(reply));
    },
    'bridge:saveClaudeExtension': () => ({ filePath: 'C:\\Users\\ana\\Downloads\\nest.mcpb', cleaned: [] }),

    'transfer:items': () => ({
      collections: state.requests.collections.map((c) => ({ id: c.id, name: c.name, requests: state.requests.requests.filter((r) => r.collectionId === c.id).length })),
      ungroupedRequests: state.requests.requests.filter((r) => !r.collectionId).length,
      connections: state.connections.map((c) => ({ id: c.id, name: c.name, type: c.type })),
      sshServers: state.sshServers.map((s) => ({ id: s.id, name: s.name, address: `${s.username}@${s.host}` })),
    }),
    'transfer:export': (selection, password) => {
      if (password && password.length < 8) throw new Error('The password needs at least 8 characters.');
      return 'C:\\Users\\ana\\Documents\\nest-export-2026-11-13.nest';
    },
    'transfer:import': (text, password) => {
      if (JSON.parse(text).protection === 'password' && password !== 'right-password') throw new Error('Wrong password, or the file is damaged.');
      state.connections.push({ id: 'imported1', name: 'Imported DB', type: 'postgres', host: 'db.example', port: 5432, createdAt: now, updatedAt: now });
      state.sshServers.push({ id: 'importedS', name: 'Imported server', host: 'imp.example', port: 22, username: 'root', auth: 'password', createdAt: now, updatedAt: now });
      return {
        exportedAt: now,
        collections: { created: 0, updated: 0 },
        requests: { created: 0, updated: 0 },
        connections: { created: 1, updated: 0 },
        sshServers: { created: 1, updated: 0 },
        connectionIds: ['imported1'],
        sshServerIds: ['importedS'],
      };
    },
  };

  window.nest = {
    platform: 'win32',
    invoke: async (channel, ...args) => {
      window.__calls.push([channel, JSON.parse(JSON.stringify(args, (k, v) => (v instanceof Uint8Array ? Array.from(v) : v)))]);
      await new Promise((r) => setTimeout(r, 5));
      if (window.__fail[channel]) return { ok: false, error: window.__fail[channel] };
      const handler = handlers[channel];
      if (!handler) return { ok: false, error: 'not mocked: ' + channel };
      try { return { ok: true, data: handler(...args) }; } catch (e) { return { ok: false, error: e.message }; }
    },
    onEvent: (listener) => { window.__listeners.push(listener); return () => {}; },
  };
};
