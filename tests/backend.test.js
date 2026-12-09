/*
 * Backend integration tests: runs the compiled main-process IPC handlers with a fake
 * `electron` module and the real database/storage code (sql.js for SQLite).
 * Usage: node backend.test.js <compiled-dir> <project-dir>
 */
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert/strict');

const [compiled, project] = process.argv.slice(2).map((p) => path.resolve(p));
// Let the compiled code resolve the project's node_modules (pg, mysql2, sql.js).
process.env.NODE_PATH = path.join(project, 'node_modules');
Module._initPaths();

const handlers = new Map();
const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('ENC:' + Buffer.from(s).toString('hex')),
  decryptString: (b) => Buffer.from(b.toString().slice(4), 'hex').toString(),
};
const electron = {
  app: { getName: () => 'Nest', getVersion: () => '0.1.0', getPath: () => os.tmpdir(), getAppPath: () => project },
  ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
  dialog: {},
  shell: { openPath: async () => '' },
  safeStorage: fakeSafeStorage,
};
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return electron;
  return originalLoad.apply(this, arguments);
};

const E = (p) => require(path.join(compiled, 'electron', p));
const { registerIpcHandlers } = E('ipc/registerIpcHandlers.js');
const { ConnectionRepository } = E('storage/ConnectionRepository.js');
const { RequestRepository } = E('storage/RequestRepository.js');
const { ConnectionManager } = E('database/ConnectionManager.js');
const { HttpClient } = E('http/HttpClient.js');
const { ImportService } = E('import/ImportService.js');
const { createSafeStorageCipher } = E('storage/StoreCipher.js');
const { SshServerRepository } = E('storage/SshServerRepository.js');
const { SshHistoryRepository } = E('storage/SshHistoryRepository.js');
const { SshCommandRepository } = E('storage/SshCommandRepository.js');
const { BridgeService } = E('bridge/BridgeService.js');
const { TransferService } = E('transfer/TransferService.js');
const { KnownHosts } = E('ssh/KnownHosts.js');
const { SshManager } = E('ssh/SshManager.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-backend-'));
const cipher = createSafeStorageCipher();
const connections = new ConnectionRepository(path.join(dir, 'connections.json'), cipher);
const requests = new RequestRepository(path.join(dir, 'requests.json'), cipher);
const databases = new ConnectionManager((id) => connections.get(id));
const sshServers = new SshServerRepository(path.join(dir, 'ssh-servers.json'), cipher);
const sshHistory = new SshHistoryRepository(path.join(dir, 'ssh-history.json'), cipher);
const sshCommands = new SshCommandRepository(path.join(dir, 'ssh-commands.json'), cipher);
const bridge = new BridgeService({
  dir: path.join(dir, 'bridge'),
  settingsFile: path.join(dir, 'bridge-settings.json'),
  version: '0.0.0-test',
  sendToRenderer: () => false,
  notify: () => undefined,
});
// The SSH protocol itself is covered by ssh.test.js; here a stub module that only parses keys.
const fakeSsh2 = {
  Client: class {},
  utils: { parseKey: (key) => (/BEGIN OPENSSH PRIVATE KEY/.test(key) ? { type: 'ssh-ed25519', comment: 'me' } : new Error('Unsupported key format')) },
};
const knownHosts = new KnownHosts(path.join(dir, 'ssh-known-hosts.json'), cipher);
const ssh = new SshManager(sshServers, knownHosts, () => {}, () => fakeSsh2);
registerIpcHandlers({
  connections,
  requests,
  databases,
  http: new HttpClient(),
  imports: new ImportService(connections, requests),
  sshServers,
  sshHistory,
  sshCommands,
  ssh,
  bridge,
  claudeExtension: { compiledDir: compiled },
  transfer: new TransferService({ connections, requests, sshServers, sshCommands, knownHosts, appVersion: '0.1.0' }),
  inboxDir: path.join(dir, 'inbox'),
  devServerUrl: 'http://127.0.0.1:9080',
});
const raw = (file) => fs.readFileSync(path.join(dir, file), 'utf8');

const trusted = { senderFrame: { url: 'file:///app/dist/index.html' } };
async function call(channel, ...args) {
  const fn = handlers.get(channel);
  if (!fn) throw new Error('no handler ' + channel);
  return fn(trusted, ...args);
}
async function ok(channel, ...args) {
  const res = await call(channel, ...args);
  if (!res.ok) throw new Error(`${channel} failed: ${res.error}`);
  return res.data;
}
/** Runs `fn` with console.warn silenced (expected storage warnings). */
async function quietly(fn) {
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
}

async function fails(channel, args, pattern) {
  const res = await call(channel, ...args);
  assert.equal(res.ok, false, `${channel} should fail`);
  if (pattern) assert.match(res.error, pattern);
  return res.error;
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 4).join(' | ')]);
  }
}

(async () => {
  const dbFile = path.join(dir, 'nested', 'folder', 'test.db');
  let id;
  const T = { schema: 'main', table: 'we"ird table' };
  const NOPK = { schema: 'main', table: 'nopk' };

  await test('all IPC channels registered', async () => {
    const expected = ['app:info', 'connections:list', 'connections:save', 'connections:delete', 'connections:test', 'db:connect', 'db:disconnect', 'db:schemas', 'db:tables', 'db:columns', 'db:rows', 'db:query', 'db:applyChanges', 'db:createTable', 'db:dropTable', 'db:addColumn', 'db:renameColumn', 'db:dropColumn', 'dialog:openFile', 'dialog:saveFile', 'dialog:openImage', 'http:send', 'http:cancel', 'requests:load', 'requests:save', 'import:json', 'import:file', 'import:inboxPath', 'import:openInbox',
      'ssh:list', 'ssh:save', 'ssh:delete', 'ssh:test', 'ssh:connect', 'ssh:write', 'ssh:resize', 'ssh:disconnect', 'terminal:profiles', 'terminal:loadTabs', 'terminal:saveTabs', 'ssh:forgetHostKey', 'ssh:pickKeyFile', 'ssh:checkKey', 'ssh:history', 'ssh:addHistory', 'ssh:clearHistory',
      'ssh:commands', 'ssh:saveCommand', 'ssh:deleteCommand', 'bridge:status', 'bridge:configure', 'bridge:reply', 'bridge:saveClaudeExtension',
      'transfer:items', 'transfer:export', 'transfer:import'];
    assert.deepEqual([...handlers.keys()].sort(), expected.sort());
    // The preload only lets the renderer call channels with an allowed prefix.
    const preload = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.ts'), 'utf8');
    const prefixes = [...preload.match(/ALLOWED_PREFIXES = \[([^\]]*)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const blocked = [...handlers.keys()].filter((channel) => !prefixes.some((prefix) => channel.startsWith(prefix)));
    assert.deepEqual(blocked, [], 'every channel is allowed by the preload');
  });

  await test('untrusted sender is rejected', async () => {
    const res = await handlers.get('connections:list')({ senderFrame: { url: 'https://evil.example' } });
    assert.deepEqual(res, { ok: false, error: 'Untrusted IPC sender.' });
    const dev = await handlers.get('connections:list')({ senderFrame: { url: 'http://127.0.0.1:9080/' } });
    assert.equal(dev.ok, true);
  });

  await test('test connection: missing SQLite file is reported, not created', async () => {
    const msg = await ok('connections:test', { id: '', name: 'x', type: 'sqlite', filePath: dbFile, createdAt: '', updatedAt: '' });
    assert.match(msg, /does not exist yet/);
    assert.equal(fs.existsSync(dbFile), false);
  });

  await test('saved connections are encrypted at rest (whole file)', async () => {
    const saved = await ok('connections:save', { id: '', name: '  ', type: 'sqlite', filePath: dbFile, password: 'p@ss', createdAt: '', updatedAt: '' });
    id = saved.id;
    assert.ok(id);
    assert.equal(saved.name, 'Untitled connection');
    const file = JSON.parse(raw('connections.json'));
    assert.equal(file.format, 'nest-encrypted');
    for (const secret of ['p@ss', 'Untitled connection', 'test.db', id]) assert.ok(!raw('connections.json').includes(secret), secret);
    assert.equal((await ok('connections:list'))[0].password, 'p@ss');
  });

  await test('connection thumbnail: small raster data URL kept, anything else dropped', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const a = await ok('connections:save', { id: '', name: 'Logo', type: 'sqlite', filePath: dbFile, logo: png, createdAt: '', updatedAt: '' });
    assert.equal(a.logo, png);
    for (const bad of ['data:image/svg+xml;base64,PHN2Zy8+', 'javascript:alert(1)', `data:image/png;base64,${'A'.repeat(300000)}`]) {
      const b = await ok('connections:save', { ...a, logo: bad });
      assert.equal(b.logo, undefined, bad.slice(0, 30));
    }
    await ok('connections:delete', a.id);
  });

  await test('db:rows before connecting gives a clear error', async () => {
    await fails('db:rows', [id, T, { offset: 0, limit: 10 }], /not open/);
  });

  await test('connect creates the file and folders', async () => {
    const version = await ok('db:connect', id);
    assert.match(version, /^SQLite 3\.\d+/);
    assert.ok(fs.existsSync(dbFile));
    assert.deepEqual(await ok('db:schemas', id), ['main']);
  });

  await test('create table with special characters', async () => {
    await ok('db:createTable', id, T, [
      { name: 'id', type: 'INTEGER', nullable: false, primaryKey: true },
      { name: 'na"me', type: 'TEXT', nullable: false },
      { name: 'note', type: 'TEXT', nullable: true, defaultValue: "'none'" },
      { name: 'data', type: 'BLOB', nullable: true },
      { name: 'flag', type: 'BOOLEAN', nullable: true },
    ]);
    const tables = await ok('db:tables', id, 'main');
    assert.ok(tables.some((t) => t.name === T.table && t.type === 'table'));
    const cols = await ok('db:columns', id, T);
    assert.deepEqual(cols.map((c) => [c.name, c.primaryKey, c.nullable]), [['id', true, false], ['na"me', false, false], ['note', false, true], ['data', false, true], ['flag', false, true]]);
    assert.equal(cols[2].defaultValue, "'none'");
  });

  await test('failing insert rolls back the whole change set', async () => {
    const err = await fails('db:applyChanges', [id, T, { inserts: [{ 'na"me': 'Ada' }, {}], updates: [], deletes: [] }], /NOT NULL/i);
    const page = await ok('db:rows', id, T, { offset: 0, limit: 10 });
    assert.equal(page.totalRows, 0, 'rolled back: ' + err);
  });

  await test('insert, defaults, booleans and blobs', async () => {
    const blob = new Uint8Array([0, 1, 2, 255]);
    const summary = await ok('db:applyChanges', id, T, {
      inserts: [{ 'na"me': 'Ada', flag: true }, { 'na"me': 'Bob', note: null, data: blob }, { 'na"me': 'Cy', flag: false }],
      updates: [],
      deletes: [],
    });
    assert.deepEqual(summary, { inserted: 3, updated: 0, deleted: 0 });
    const page = await ok('db:rows', id, T, { offset: 0, limit: 10, orderBy: { column: 'na"me', direction: 'desc' } });
    assert.equal(page.totalRows, 3);
    assert.deepEqual(page.rows.map((r) => r[1]), ['Cy', 'Bob', 'Ada']);
    const ada = page.rows.find((r) => r[1] === 'Ada');
    assert.equal(ada[2], 'none');
    assert.equal(ada[4], 1);
    const bob = page.rows.find((r) => r[1] === 'Bob');
    assert.equal(bob[2], null);
    assert.ok(bob[3] instanceof Uint8Array && bob[3][3] === 255);
  });

  await test('table list shows exact row counts and on-disk sizes', async () => {
    const tables = await ok('db:tables', id, 'main');
    const t = tables.find((x) => x.name === T.table);
    assert.equal(t.rowCount, 3);
    assert.equal(t.rowCountExact, true);
    assert.ok(t.sizeBytes > 0 && t.sizeBytes % 4096 === 0, `size ${t.sizeBytes}`);
    // grows when data is added (and is read from the file on disk)
    const big = 'x'.repeat(20000);
    await ok('db:applyChanges', id, T, { inserts: Array.from({ length: 20 }, (_, i) => ({ 'na"me': `bulk ${i}`, note: big })), updates: [], deletes: [] });
    const after = (await ok('db:tables', id, 'main')).find((x) => x.name === T.table);
    assert.equal(after.rowCount, 23);
    assert.ok(after.sizeBytes > t.sizeBytes + 20 * 20000, `size grew to ${after.sizeBytes}`);
    await ok('db:applyChanges', id, T, { inserts: [], updates: [], deletes: Array.from({ length: 20 }, (_, i) => ({ id: 4 + i })) });
  });

  await test('pagination clamps limit and offset', async () => {
    const page = await ok('db:rows', id, T, { offset: -5, limit: 1 });
    assert.equal(page.offset, 0);
    assert.equal(page.rows.length, 1);
    const far = await ok('db:rows', id, T, { offset: 100, limit: 50 });
    assert.equal(far.rows.length, 0);
    assert.equal(far.totalRows, 3);
  });

  await test('update by primary key and stale-row detection', async () => {
    await ok('db:applyChanges', id, T, { inserts: [], updates: [{ key: { id: 1 }, values: { 'na"me': 'Ada L.' } }], deletes: [] });
    await fails('db:applyChanges', [id, T, { inserts: [], updates: [{ key: { id: 999 }, values: { note: 'x' } }], deletes: [] }], /no longer matches/);
    const rows = (await ok('db:rows', id, T, { offset: 0, limit: 10 })).rows;
    assert.equal(rows.find((r) => r[0] === 1)[1], 'Ada L.');
  });

  await test('changes persist to disk and survive reconnect', async () => {
    await ok('db:disconnect', id);
    await ok('db:connect', id);
    const page = await ok('db:rows', id, T, { offset: 0, limit: 10 });
    assert.equal(page.totalRows, 3);
  });

  await test('table without primary key: duplicates are protected', async () => {
    await ok('db:createTable', id, NOPK, [{ name: 'a', type: 'TEXT', nullable: true }, { name: 'b', type: 'INTEGER', nullable: true }]);
    await ok('db:applyChanges', id, NOPK, { inserts: [{ a: 'x', b: 1 }, { a: 'x', b: 1 }, { a: null, b: 2 }], updates: [], deletes: [] });
    await fails('db:applyChanges', [id, NOPK, { inserts: [], updates: [{ key: { a: 'x', b: 1 }, values: { b: 5 } }], deletes: [] }], /would affect 2 rows/);
    // NULL in the key matches with IS NULL
    await ok('db:applyChanges', id, NOPK, { inserts: [], updates: [], deletes: [{ a: null, b: 2 }] });
    const page = await ok('db:rows', id, NOPK, { offset: 0, limit: 10 });
    assert.deepEqual(page.rows, [['x', 1], ['x', 1]]);
  });

  await test('structure: add, rename and drop columns', async () => {
    await ok('db:addColumn', id, T, { name: 'age', type: 'INTEGER', nullable: true, defaultValue: '0' });
    await ok('db:renameColumn', id, T, 'age', 'years');
    let cols = await ok('db:columns', id, T);
    assert.ok(cols.some((c) => c.name === 'years' && c.defaultValue === '0'));
    await ok('db:dropColumn', id, T, 'years');
    cols = await ok('db:columns', id, T);
    assert.ok(!cols.some((c) => c.name === 'years'));
    await fails('db:addColumn', [id, T, { name: 'x', type: 'INT; DROP TABLE nopk', nullable: true }], /cannot contain/);
    await fails('db:renameColumn', [id, T, 'note', '   '], /required/);
  });

  await test('SQL editor: multi-statement script with result per statement', async () => {
    const res = await ok('db:query', id, `-- comment\nINSERT INTO nopk VALUES ('y', 3);\nSELECT a, b FROM nopk ORDER BY b;\nUPDATE nopk SET b = b + 10 WHERE a = 'x';`);
    assert.deepEqual(res.map((r) => r.command), ['INSERT', 'SELECT', 'UPDATE']);
    assert.equal(res[0].affectedRows, 1);
    assert.deepEqual(res[1].columns, ['a', 'b']);
    assert.equal(res[1].rows.length, 3);
    assert.equal(res[2].affectedRows, 2);
  });

  await test('SQL editor: syntax error is returned as an error message', async () => {
    const err = await fails('db:query', [id, 'SELEC * FROM nopk'], /syntax error/i);
    assert.ok(err.length < 500);
  });

  await test('SQL editor: error mid-script keeps earlier changes persisted', async () => {
    await fails('db:query', [id, "INSERT INTO nopk VALUES ('z', 4); SELECT * FROM missing_table;"], /no such table/);
    await ok('db:disconnect', id);
    await ok('db:connect', id);
    const rows = (await ok('db:query', id, "SELECT count(*) FROM nopk WHERE a = 'z'"))[0].rows;
    assert.equal(rows[0][0], 1);
  });

  await test('SQL editor: INSERT ... RETURNING is persisted', async () => {
    const res = await ok('db:query', id, "INSERT INTO nopk VALUES ('ret', 7) RETURNING a, b;");
    assert.deepEqual(res[0].rows, [['ret', 7]]);
    await ok('db:disconnect', id);
    await ok('db:connect', id);
    const rows = (await ok('db:query', id, "SELECT count(*) FROM nopk WHERE a = 'ret'"))[0].rows;
    assert.equal(rows[0][0], 1, 'RETURNING insert was lost after reconnect');
  });

  await test('SQL editor: explicit BEGIN ... COMMIT across runs', async () => {
    await ok('db:query', id, "BEGIN; INSERT INTO nopk VALUES ('tx', 8);");
    const res = await ok('db:query', id, 'COMMIT;');
    assert.equal(res[0].command, 'COMMIT');
    await ok('db:disconnect', id);
    await ok('db:connect', id);
    const rows = (await ok('db:query', id, "SELECT count(*) FROM nopk WHERE a = 'tx'"))[0].rows;
    assert.equal(rows[0][0], 1);
  });

  await test('SQL editor: ROLLBACK discards and grid edits inside an open transaction are refused', async () => {
    await ok('db:query', id, "BEGIN; INSERT INTO nopk VALUES ('rolled', 9);");
    await fails('db:applyChanges', [id, NOPK, { inserts: [{ a: 'grid', b: 1 }], updates: [], deletes: [] }], /transaction/i);
    await ok('db:query', id, 'ROLLBACK;');
    const rows = (await ok('db:query', id, "SELECT count(*) FROM nopk WHERE a IN ('rolled', 'grid')"))[0].rows;
    assert.equal(rows[0][0], 0);
  });

  await test('SQL editor: uncommitted transaction is discarded on disconnect', async () => {
    await ok('db:query', id, "BEGIN; INSERT INTO nopk VALUES ('pending', 10);");
    await ok('db:disconnect', id);
    await ok('db:connect', id);
    const rows = (await ok('db:query', id, "SELECT count(*) FROM nopk WHERE a = 'pending'"))[0].rows;
    assert.equal(rows[0][0], 0);
    // The connection is usable again.
    await ok('db:applyChanges', id, NOPK, { inserts: [{ a: 'after', b: 11 }], updates: [], deletes: [] });
  });

  await test('SQL editor: empty and comment-only scripts', async () => {
    assert.deepEqual(await ok('db:query', id, '-- nothing here'), []);
    assert.deepEqual(await ok('db:query', id, '   '), []);
  });

  await test('SQL editor: large result is truncated at 5000 rows', async () => {
    const res = await ok('db:query', id, 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 6000) SELECT x FROM n;');
    assert.equal(res[0].rows.length, 5000);
    assert.equal(res[0].truncated, true);
  });

  await test('views are listed and can be dropped', async () => {
    await ok('db:query', id, 'CREATE VIEW v_nopk AS SELECT * FROM nopk;');
    const tables = await ok('db:tables', id, 'main');
    assert.ok(tables.some((t) => t.name === 'v_nopk' && t.type === 'view'));
    await ok('db:dropTable', id, { schema: 'main', table: 'v_nopk' }, 'view');
    assert.ok(!(await ok('db:tables', id, 'main')).some((t) => t.name === 'v_nopk'));
  });

  await test('drop table', async () => {
    await ok('db:dropTable', id, NOPK, 'table');
    assert.ok(!(await ok('db:tables', id, 'main')).some((t) => t.name === 'nopk'));
  });

  await test('a file that is not a SQLite database is rejected on connect', async () => {
    const bogus = path.join(dir, 'not-a-db.db');
    fs.writeFileSync(bogus, 'hello, I am a text file and definitely not SQLite '.repeat(10));
    const saved = await ok('connections:save', { id: '', name: 'bogus', type: 'sqlite', filePath: bogus, createdAt: '', updatedAt: '' });
    await fails('db:connect', [saved.id], /not a database/i);
    assert.match(fs.readFileSync(bogus, 'utf8'), /^hello/, 'file must be left untouched');
  });

  await test('unknown connection id', async () => {
    await fails('db:connect', ['does-not-exist'], /not found/i);
  });

  await test('editing a connection keeps its id and creation date', async () => {
    const before = (await ok('connections:list')).find((c) => c.id === id);
    const after = await ok('connections:save', { ...before, name: 'Renamed' });
    assert.equal(after.id, id);
    assert.equal(after.createdAt, before.createdAt);
    assert.equal(after.name, 'Renamed');
    assert.equal((await ok('connections:list')).filter((c) => c.id === id).length, 1);
  });

  await test('deleting a connection closes its session', async () => {
    await ok('connections:delete', id);
    await fails('db:rows', [id, T, { offset: 0, limit: 10 }], /not open/);
    assert.ok(!(await ok('connections:list')).some((c) => c.id === id));
  });

  await test('requests store roundtrip, encrypted so tokens are not readable on disk', async () => {
    const auth = { type: 'bearer', token: 'tok-SECRET-123', username: '', password: '' };
    const store = { collections: [{ id: 'c', name: 'C', createdAt: 'x' }], requests: [{ id: 'r', name: 'Private API', auth }] };
    await ok('requests:save', store);
    assert.deepEqual(await ok('requests:load'), store);
    assert.equal(JSON.parse(raw('requests.json')).format, 'nest-encrypted');
    assert.ok(!raw('requests.json').includes('tok-SECRET-123') && !raw('requests.json').includes('Private API'));
  });

  await test('SSH servers through IPC: encrypted, normalized, delete clears history', async () => {
    const key = '-----BEGIN OPENSSH PRIVATE KEY-----\r\nb3BlbnNzaC1rZXktdjEAAAA\r\n-----END OPENSSH PRIVATE KEY-----\r\n\r\n';
    const saved = await ok('ssh:save', { id: '', name: '', host: ' web.example.com ', port: '', username: 'deploy', auth: 'key', password: 'unused', privateKey: key, passphrase: 'pp', createdAt: '', updatedAt: '' });
    assert.equal(saved.name, 'deploy@web.example.com');
    assert.equal(saved.host, 'web.example.com');
    assert.equal(saved.port, 22);
    assert.equal(saved.password, undefined);
    assert.equal(saved.privateKey, '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA\n-----END OPENSSH PRIVATE KEY-----\n');
    for (const secret of ['BEGIN OPENSSH', 'web.example.com', 'deploy']) assert.ok(!raw('ssh-servers.json').includes(secret), secret);
    assert.deepEqual((await ok('ssh:checkKey', key)), { type: 'ssh-ed25519', comment: 'me' });
    await fails('ssh:checkKey', ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA me@pc'], /public key/);
    await fails('ssh:save', [{ ...saved, port: 70000 }], /Port must be/);
    assert.deepEqual(await ok('ssh:addHistory', saved.id, 'uptime'), ['uptime']);
    assert.deepEqual(await ok('ssh:history', saved.id), ['uptime']);
    await ok('ssh:delete', saved.id);
    assert.deepEqual(await ok('ssh:list'), []);
    assert.deepEqual(await ok('ssh:history', saved.id), []);
    await fails('ssh:connect', [saved.id, 's1', { cols: 80, rows: 24 }], /no longer exists/);
  });

  await test('damaged connections.json is set aside and restored from its backup', async () => {
    await ok('connections:save', { id: '', name: 'Kept', type: 'postgres', host: 'db', password: 'pw', createdAt: '', updatedAt: '' });
    await ok('connections:save', { id: '', name: 'Kept 2', type: 'postgres', host: 'db2', createdAt: '', updatedAt: '' });
    const before = await ok('connections:list');
    fs.writeFileSync(path.join(dir, 'connections.json'), '{ broken');
    const restored = await quietly(() => ok('connections:list'));
    // The backup is the version before the last save.
    assert.deepEqual(restored, before.filter((c) => c.name !== 'Kept 2'));
    assert.ok(restored.some((c) => c.name === 'Kept' && c.password === 'pw'));
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('connections.json.corrupt-')));
    assert.ok(!raw('connections.json.bak').includes('pw'), 'the backup is encrypted too');
    assert.doesNotThrow(() => JSON.parse(raw('connections.json')), 'the file was put back in place');
  });

  await test('damaged file and damaged backup give an empty list, not a crash', async () => {
    fs.writeFileSync(path.join(dir, 'connections.json'), '{ broken');
    fs.writeFileSync(path.join(dir, 'connections.json.bak'), '');
    assert.deepEqual(await quietly(() => ok('connections:list')), []);
  });

  await test('saved SSH commands: default list, add, edit, delete, encrypted, cleared with the server', async () => {
    assert.deepEqual(await ok('ssh:commands', 'srvX'), [{ id: 'default-files-by-size', name: 'Files by size', command: 'ls -lhS' }]);
    let list = await ok('ssh:saveCommand', 'srvX', { name: 'Disk', command: 'df -h  ' });
    assert.deepEqual(list.map((c) => [c.name, c.command]), [['Files by size', 'ls -lhS'], ['Disk', 'df -h']]);
    list = await ok('ssh:saveCommand', 'srvX', { id: list[1].id, name: '', command: 'mysql -pS3cret -e "show databases"' });
    assert.equal(list[1].name, 'mysql -pS3cret -e "show databases"', 'an empty name uses the command');
    assert.ok(!raw('ssh-commands.json').includes('S3cret'), 'saved encrypted');
    list = await ok('ssh:deleteCommand', 'srvX', 'default-files-by-size');
    assert.deepEqual(list.map((c) => c.command), ['mysql -pS3cret -e "show databases"']);
    assert.equal((await ok('ssh:commands', 'srvX')).length, 1, 'a changed list no longer shows the defaults');
    await fails('ssh:saveCommand', ['srvX', { name: 'x', command: '  ' }], /Enter the command/);
    await fails('ssh:saveCommand', ['srvX', { name: 'x', command: 'a\nb' }], /one line/);
    sshCommands.clear('srvX');
    assert.equal((await ok('ssh:commands', 'srvX'))[0].id, 'default-files-by-size');
  });

  await test('import via IPC and error envelope', async () => {
    const summary = await ok('import:json', JSON.stringify({ name: 'Ping', url: 'https://example.com' }), '');
    assert.equal(summary.source, 'pasted JSON');
    const err = await fails('import:json', ['[1, 2]', 'x'], /expected an object/);
    assert.ok(err.includes('[0]') && err.includes('[1]'));
    assert.equal(await ok('import:inboxPath'), path.join(dir, 'inbox'));
  });

  await test('http:send through IPC against a local server', async () => {
    const server = http.createServer((req, res) => res.end(JSON.stringify({ ok: true, method: req.method })));
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const res = await ok('http:send', {
        executionId: 'e1', method: 'GET', url: `127.0.0.1:${server.address().port}/x`, headers: [],
        body: { mode: 'none', raw: '', form: [] }, auth: { type: 'none', token: '', username: '', password: '' },
        settings: { timeoutMs: 5000, followRedirects: true },
      });
      assert.equal(res.status, 200);
      assert.equal(JSON.parse(res.body).method, 'GET');
    } finally {
      server.close();
    }
  });

  await databases.disconnectAll();
  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
