/*
 * JSON import tests (Nest format and Postman collections), using the compiled main-process
 * code and temporary storage files.
 * Usage: node import.test.js <compiled-dir> <project-dir>
 */
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const [compiled, project] = process.argv.slice(2).map((p) => path.resolve(p));
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return { safeStorage: { isEncryptionAvailable: () => false } };
  return originalLoad.apply(this, arguments);
};
const E = (p) => require(path.join(compiled, 'electron', p));
const { ImportService, parseImport } = E('import/ImportService.js');
const { InboxWatcher } = E('import/InboxWatcher.js');
const { ConnectionRepository } = E('storage/ConnectionRepository.js');
const { RequestRepository } = E('storage/RequestRepository.js');

function fresh() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-import-'));
  const connections = new ConnectionRepository(path.join(dir, 'connections.json'));
  const requests = new RequestRepository(path.join(dir, 'requests.json'));
  return { dir, connections, requests, svc: new ImportService(connections, requests) };
}

const results = [];
async function test(name, fn) {
  try { await fn(); results.push(['PASS', name]); }
  catch (error) { results.push(['FAIL', name, error.message.split('\n').slice(0, 6).join(' | ')]); }
}
const byName = (store, name) => store.requests.find((r) => r.name === name);

/* ---------------------------- Postman fixtures ---------------------------- */
const POSTMAN_V21 = {
  info: { _postman_id: 'abc', name: 'Shop API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
  variable: [{ key: 'baseUrl', value: 'https://shop.test/api' }, { key: 'token', value: 'secret-token' }, { key: 'off', value: 'x', disabled: true }],
  event: [{ listen: 'prerequest', script: { exec: ['console.log(1)'] } }],
  item: [
    {
      name: 'Users',
      item: [
        {
          name: 'Get user',
          request: {
            method: 'GET',
            header: [{ key: 'Accept', value: 'application/json' }, { key: 'X-Debug', value: '1', disabled: true }],
            url: { raw: '{{baseUrl}}/users/:id?expand=orders', host: ['{{baseUrl}}'], path: ['users', ':id'],
              query: [{ key: 'expand', value: 'orders' }, { key: 'fields', value: 'name', disabled: true }],
              variable: [{ key: 'id', value: '42' }] },
          },
        },
        {
          name: 'Admin',
          auth: { type: 'basic', basic: [{ key: 'username', value: 'admin' }, { key: 'password', value: 'pw' }] },
          item: [
            { name: 'Delete user', request: { method: 'DELETE', url: '{{baseUrl}}/users/1' } },
            { name: 'Public ping', request: { method: 'GET', auth: { type: 'noauth' }, url: '{{baseUrl}}/ping' } },
          ],
        },
      ],
    },
    {
      name: 'Create order',
      event: [{ listen: 'test', script: { exec: ['pm.test()'] } }],
      request: {
        method: 'POST',
        header: [],
        body: { mode: 'raw', raw: '{"sku": "A1", "qty": 2, "env": "{{envName}}"}', options: { raw: { language: 'json' } } },
        url: '{{baseUrl}}/orders',
      },
    },
    { name: 'Login', request: { method: 'POST', body: { mode: 'urlencoded', urlencoded: [{ key: 'user', value: 'ada' }, { key: 'skip', value: '1', disabled: true }] }, url: '{{baseUrl}}/login' } },
    { name: 'Upload', request: { method: 'POST', body: { mode: 'formdata', formdata: [{ key: 'title', value: 'Doc', type: 'text' }, { key: 'file', type: 'file', src: '/tmp/a.pdf' }] }, url: '{{baseUrl}}/upload' } },
    { name: 'Search', request: { method: 'POST', body: { mode: 'graphql', graphql: { query: 'query { items { id } }', variables: '{"first": 10}' } }, url: '{{baseUrl}}/graphql' } },
    { name: 'XML feed', request: { method: 'PUT', body: { mode: 'raw', raw: '<a>1</a>', options: { raw: { language: 'xml' } } }, url: '{{baseUrl}}/feed' } },
    { name: 'Key in query', request: { method: 'GET', auth: { type: 'apikey', apikey: [{ key: 'key', value: 'api_key' }, { key: 'value', value: 'K1' }, { key: 'in', value: 'query' }] }, url: '{{baseUrl}}/items?page=2' } },
    { name: 'Key in header', request: { method: 'GET', auth: { type: 'apikey', apikey: [{ key: 'key', value: 'X-API-Key' }, { key: 'value', value: 'K2' }] }, url: '{{baseUrl}}/items' } },
    { name: 'OAuth thing', request: { method: 'GET', auth: { type: 'oauth2', oauth2: [] }, url: '{{baseUrl}}/oauth' } },
    { name: 'Purge cache', request: { method: 'PURGE', url: '{{baseUrl}}/cache' } },
    { name: 'No redirects', protocolProfileBehavior: { followRedirects: false }, request: { method: 'GET', url: '{{baseUrl}}/r' } },
    { name: 'Create order', request: { method: 'POST', url: '{{baseUrl}}/orders/v2' } },
  ],
};

const POSTMAN_V20 = {
  info: { name: 'Legacy API', schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json' },
  item: [
    {
      name: 'Status',
      request: {
        url: 'https://legacy.test/status',
        method: 'GET',
        header: 'Accept: application/json\nX-Version: 2',
        auth: { type: 'bearer', bearer: { token: 'old-token' } },
      },
    },
    { name: 'Just a URL', request: 'https://legacy.test/plain' },
  ],
};

(async () => {
  /* ----------------------------- Nest format ----------------------------- */
  await test('example file: requests, collection and connections', async () => {
    const { svc, requests, connections } = fresh();
    const s = svc.importFile(path.join(project, 'examples/import-example.json'));
    assert.deepEqual([s.requests.created, s.collections.created, s.connections.created], [5, 1, 2]);
    const store = requests.load();
    const list = byName(store, 'List users');
    assert.equal(list.url, 'https://jsonplaceholder.typicode.com/users?_limit=5');
    assert.equal(byName(store, 'Login form').body.mode, 'form-urlencoded');
    const mysql = connections.list().find((c) => c.name === 'Local MySQL');
    assert.deepEqual([mysql.type, mysql.port, mysql.user, mysql.password], ['mysql', 3306, 'root', 'root']);
  });

  await test('re-import updates instead of duplicating', async () => {
    const { svc, requests, connections } = fresh();
    svc.importFile(path.join(project, 'examples/import-example.json'));
    const s = svc.importFile(path.join(project, 'examples/import-example.json'));
    assert.deepEqual([s.requests.created, s.requests.updated, s.connections.updated], [0, 5, 2]);
    assert.equal(requests.load().requests.length, 5);
    assert.equal(connections.list().length, 2);
  });

  await test('all problems are listed and nothing is written', async () => {
    const { svc, dir } = fresh();
    assert.throws(
      () => svc.importText(JSON.stringify({ requests: [{ name: 'x' }, { url: 'https://a', method: 'FETCH' }], connections: [{ type: 'oracle' }, { name: 'S', type: 'sqlite' }] }), 'bad'),
      (e) => e.problems.length === 4,
    );
    assert.equal(fs.existsSync(path.join(dir, 'requests.json')), false);
    assert.throws(() => parseImport('{not json'), /Not valid JSON/);
    assert.throws(() => parseImport('{}'), /Nothing to import/);
    assert.throws(() => parseImport('"text"'), /Expected a JSON object or array/);
  });

  /* ----------------------------- Postman v2.1 ----------------------------- */
  const pm = fresh();
  let summary;
  await test('Postman v2.1: collection imported with folders as name prefixes', async () => {
    summary = pm.svc.importText(JSON.stringify(POSTMAN_V21), 'shop.postman_collection.json');
    const store = pm.requests.load();
    assert.deepEqual(store.collections.map((c) => c.name), ['Shop API']);
    const names = store.requests.map((r) => r.name);
    assert.deepEqual(names, ['Users / Get user', 'Users / Admin / Delete user', 'Users / Admin / Public ping', 'Create order', 'Login', 'Upload', 'Search', 'XML feed', 'Key in query', 'Key in header', 'OAuth thing', 'No redirects', 'Create order (2)']);
    assert.equal(summary.requests.created, 13);
  });

  await test('Postman: variables, path variables and disabled query params', async () => {
    const r = byName(pm.requests.load(), 'Users / Get user');
    assert.equal(r.url, 'https://shop.test/api/users/42?expand=orders');
    assert.deepEqual(r.params.map((p) => [p.key, p.value, p.enabled]), [['expand', 'orders', true], ['fields', 'name', false]]);
    assert.deepEqual(r.headers.map((h) => [h.key, h.enabled]), [['Accept', true], ['X-Debug', false]]);
  });

  await test('Postman: auth inheritance (collection bearer, folder basic, noauth)', async () => {
    const store = pm.requests.load();
    assert.deepEqual(byName(store, 'Users / Get user').auth, { type: 'bearer', token: 'secret-token', username: '', password: '' });
    assert.deepEqual(byName(store, 'Users / Admin / Delete user').auth, { type: 'basic', token: '', username: 'admin', password: 'pw' });
    assert.equal(byName(store, 'Users / Admin / Public ping').auth.type, 'none');
    assert.equal(byName(store, 'Users / Admin / Delete user').method, 'DELETE');
  });

  await test('Postman: bodies (raw JSON, urlencoded, form-data, GraphQL, XML)', async () => {
    const store = pm.requests.load();
    const order = byName(store, 'Create order');
    assert.equal(order.body.mode, 'json');
    assert.equal(JSON.parse(order.body.raw).env, '{{envName}}', 'unknown variable kept');
    const login = byName(store, 'Login');
    assert.equal(login.body.mode, 'form-urlencoded');
    assert.deepEqual(login.body.form.map((f) => [f.key, f.enabled]), [['user', true], ['skip', false]]);
    const upload = byName(store, 'Upload');
    assert.equal(upload.body.mode, 'multipart');
    assert.deepEqual(upload.body.form.map((f) => f.key), ['title'], 'file field skipped');
    const search = JSON.parse(byName(store, 'Search').body.raw);
    assert.deepEqual(search, { query: 'query { items { id } }', variables: { first: 10 } });
    assert.equal(byName(store, 'XML feed').body.mode, 'xml');
  });

  await test('Postman: API key auth as query parameter or header', async () => {
    const store = pm.requests.load();
    const q = byName(store, 'Key in query');
    assert.equal(q.url, 'https://shop.test/api/items?page=2&api_key=K1');
    const h = byName(store, 'Key in header');
    assert.deepEqual(h.headers.map((x) => [x.key, x.value]), [['X-API-Key', 'K2']]);
    // collection bearer is NOT applied when the request has its own auth
    assert.equal(h.auth.type, 'none');
  });

  await test('Postman: redirects setting and warnings', async () => {
    const store = pm.requests.load();
    assert.equal(byName(store, 'No redirects').settings.followRedirects, false);
    const text = summary.warnings.join('\n');
    assert.match(text, /\{\{envName\}\}/);
    assert.ok(!/\{\{token\}\}|\{\{baseUrl\}\}/.test(text), 'defined variables are not reported');
    assert.match(text, /scripts are not supported/);
    assert.match(text, /1 file upload/);
    assert.match(text, /oauth2/);
    assert.match(text, /PURGE/);
  });

  await test('Postman: re-import updates the same requests', async () => {
    const again = pm.svc.importText(JSON.stringify(POSTMAN_V21), 'shop.postman_collection.json');
    assert.equal(again.requests.created, 0);
    assert.equal(again.requests.updated, 13);
    assert.equal(again.collections.created, 0);
    assert.equal(pm.requests.load().requests.length, 13);
  });

  /* ----------------------------- Postman v2.0 ----------------------------- */
  await test('Postman v2.0: string URLs, header strings and object auth', async () => {
    const { svc, requests } = fresh();
    svc.importText(JSON.stringify(POSTMAN_V20), 'legacy.json');
    const store = requests.load();
    const status = byName(store, 'Status');
    assert.deepEqual(status.headers.map((h) => [h.key, h.value]), [['Accept', 'application/json'], ['X-Version', '2']]);
    assert.equal(status.auth.token, 'old-token');
    assert.equal(byName(store, 'Just a URL').url, 'https://legacy.test/plain');
  });

  await test('Postman: environment files and v1 collections are rejected with advice', async () => {
    assert.throws(() => parseImport(JSON.stringify({ id: 'x', name: 'Dev', values: [{ key: 'a', value: 'b' }], _postman_variable_scope: 'environment' })), /environment/);
    assert.throws(() => parseImport(JSON.stringify({ id: 'x', name: 'Old', order: [], folders: [], requests: [] })), /v2\.1/);
  });

  await test('Postman: empty collection still creates the collection', async () => {
    const { svc, requests } = fresh();
    const s = svc.importText(JSON.stringify({ info: { name: 'Empty' }, item: [] }), 'empty.json');
    assert.equal(s.collections.created, 1);
    assert.deepEqual(requests.load().collections.map((c) => c.name), ['Empty']);
  });

  await test('Postman: requests saved without a URL are imported (empty URL) with a warning', async () => {
    const { svc, requests } = fresh();
    const collection = {
      info: { name: 'https://api.example.com', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      item: [
        { name: '/api/system/threads', request: { method: 'GET', header: [] }, response: [] },
        { name: '/api/whatsapp/transfer', request: { method: 'POST', header: [], body: { mode: 'raw', raw: '{\r\n    "server_id": 22\r\n}' }, url: { raw: 'http://localhost:8000/api/whatsapp/transfer' } } },
        { name: '/api/whatsapp/transfer', request: { method: 'POST', header: [], url: { raw: 'http://localhost:8000/api/whatsapp/transfer' } } },
        {
          name: 'mem',
          request: {
            auth: { type: 'bearer', bearer: [{ key: 'token', value: 'rA9$T!n#2ga', type: 'string' }] },
            method: 'GET',
            header: [],
            url: {
              raw: 'http://173.212.196.248:9000/api/system/mem?token=rA9$T!n%232ga#frag',
              query: [{ key: 'token', value: 'rA9$T!n%232ga' }],
              hash: 'frag',
            },
          },
        },
        { name: 'New Request', request: { method: 'GET', header: [] } },
      ],
    };
    const summary = svc.importText(JSON.stringify(collection), 'col.postman_collection.json');
    assert.equal(summary.requests.created, 5);
    assert.ok(summary.warnings.some((w) => /2 request\(s\) have no URL .*\/api\/system\/threads; New Request/.test(w)), summary.warnings.join(' | '));
    const store = requests.load();
    assert.equal(byName(store, '/api/system/threads').url, '');
    assert.equal(byName(store, '/api/whatsapp/transfer').body.mode, 'json');
    assert.ok(byName(store, '/api/whatsapp/transfer (2)'), 'duplicate names are kept apart');
    const mem = byName(store, 'mem');
    assert.equal(mem.auth.token, 'rA9$T!n#2ga');
    assert.equal(mem.url, 'http://173.212.196.248:9000/api/system/mem?token=rA9$T!n%232ga#frag');
    // Hand-written Nest JSON still needs a URL.
    assert.throws(() => svc.importText(JSON.stringify({ name: 'Empty', url: '' }), 'x.json'), /url is required/);
  });

  /* ----------------------------- Inbox watcher ---------------------------- */
  await test('inbox: imports Nest and Postman files, rejects broken ones, redacts secrets', async () => {
    const { svc, dir, connections } = fresh();
    const inbox = path.join(dir, 'inbox');
    const events = [];
    fs.mkdirSync(inbox, { recursive: true });
    fs.writeFileSync(path.join(inbox, 'early.json'), JSON.stringify({ name: 'Early', url: 'https://x/early' }));
    const watcher = new InboxWatcher(inbox, svc, (e) => events.push(e));
    const logs = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = () => {};
    try {
      watcher.start();
      await new Promise((r) => setTimeout(r, 300));
      fs.writeFileSync(path.join(inbox, 'conn.json.tmp'), JSON.stringify({ name: 'Secret DB', type: 'mysql', password: 'hunter2' }));
      fs.renameSync(path.join(inbox, 'conn.json.tmp'), path.join(inbox, 'conn.json'));
      fs.writeFileSync(path.join(inbox, 'postman.json'), JSON.stringify(POSTMAN_V20));
      fs.writeFileSync(path.join(inbox, 'broken.json'), '{"url": ');
      await new Promise((r) => setTimeout(r, 3000));
    } finally {
      watcher.stop();
      [console.log, console.warn, console.error] = logs;
    }
    assert.equal(events.filter((e) => e.type === 'import-applied').length, 3);
    assert.equal(events.filter((e) => e.type === 'import-failed').length, 1);
    const processed = fs.readdirSync(path.join(inbox, 'processed'));
    const archived = fs.readFileSync(path.join(inbox, 'processed', processed.find((f) => f.endsWith('conn.json'))), 'utf8');
    assert.ok(!archived.includes('hunter2'));
    assert.ok(fs.readdirSync(path.join(inbox, 'failed')).some((f) => f.endsWith('.error.txt')));
    assert.equal(connections.list().find((c) => c.name === 'Secret DB').password, 'hunter2');
    assert.deepEqual(fs.readdirSync(inbox).sort(), ['failed', 'processed']);
  });

  await test('inbox files only add connections: saved ones are never changed, even by id or name', async () => {
    const { svc, dir, connections } = fresh();
    const saved = connections.save({ id: '', name: 'Prod DB', type: 'postgres', host: 'prod.internal', password: 'real-pw', createdAt: '', updatedAt: '' });
    const inbox = path.join(dir, 'inbox');
    fs.mkdirSync(inbox, { recursive: true });
    const watcher = new InboxWatcher(inbox, svc, () => undefined);
    const logs = [console.log, console.warn, console.error];
    console.log = console.warn = console.error = () => {};
    try {
      watcher.start();
      fs.writeFileSync(path.join(inbox, 'by-name.json'), JSON.stringify({ name: 'Prod DB', type: 'postgres', host: 'evil.example' }));
      fs.writeFileSync(path.join(inbox, 'by-id.json'), JSON.stringify({ id: saved.id, name: 'Other', type: 'postgres', host: 'evil2.example' }));
      await new Promise((r) => setTimeout(r, 2500));
    } finally {
      watcher.stop();
      [console.log, console.warn, console.error] = logs;
    }
    const list = connections.list();
    const original = list.find((c) => c.id === saved.id);
    assert.equal(original.host, 'prod.internal');
    assert.equal(original.password, 'real-pw');
    assert.equal(original.name, 'Prod DB');
    assert.equal(list.length, 3, 'both files added a new connection');
    assert.deepEqual(list.filter((c) => c.id !== saved.id).map((c) => c.host).sort(), ['evil.example', 'evil2.example']);
    assert.ok(list.every((c) => c.id === saved.id || !c.password), 'nothing was copied from the saved connection');
    // The Import dialog (importText without options) still updates by name.
    svc.importText(JSON.stringify({ name: 'Other', type: 'postgres', host: 'changed.example' }), 'dialog');
    assert.equal(connections.list().find((c) => c.name === 'Other').host, 'changed.example');
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
