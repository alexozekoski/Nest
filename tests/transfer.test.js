/*
 * .nest export / import tests (electron/transfer): encryption with Nest's built-in key or an
 * optional password, round trip of HTTP requests, database connections and SSH servers (private
 * keys, saved commands, host keys), and refusal of wrong passwords, damaged or crafted files.
 * Usage: node transfer.test.js <compiled-dir>
 */
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const compiled = path.resolve(process.argv[2]);
const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (s) => Buffer.from('ENC:' + Buffer.from(s).toString('hex')),
  decryptString: (b) => Buffer.from(b.toString().slice(4), 'hex').toString(),
};
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return { safeStorage: fakeSafeStorage };
  return originalLoad.apply(this, arguments);
};

const E = (p) => require(path.join(compiled, 'electron', p));
const { createSafeStorageCipher } = E('storage/StoreCipher.js');
const { ConnectionRepository } = E('storage/ConnectionRepository.js');
const { RequestRepository } = E('storage/RequestRepository.js');
const { SshServerRepository } = E('storage/SshServerRepository.js');
const { SshCommandRepository } = E('storage/SshCommandRepository.js');
const { KnownHosts } = E('ssh/KnownHosts.js');
const { TransferService } = E('transfer/TransferService.js');
const { decryptArchive, encryptArchive, archiveProtection } = E('transfer/nestArchive.js');

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 6).join(' | ')]);
  }
}

/** A Nest installation: its own data folder and repositories. */
function install() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-transfer-'));
  const cipher = createSafeStorageCipher();
  const repos = {
    connections: new ConnectionRepository(path.join(dir, 'connections.json'), cipher),
    requests: new RequestRepository(path.join(dir, 'requests.json'), cipher),
    sshServers: new SshServerRepository(path.join(dir, 'ssh-servers.json'), cipher),
    sshCommands: new SshCommandRepository(path.join(dir, 'ssh-commands.json'), cipher),
    knownHosts: new KnownHosts(path.join(dir, 'ssh-known-hosts.json'), cipher),
  };
  return { dir, ...repos, transfer: new TransferService({ ...repos, appVersion: '1.2.3' }) };
}

const NOW = '2026-11-13T12:00:00.000Z';

/** A selection with every item of the chosen areas. */
function pick(t, { http = false, database = false, ssh = false } = {}) {
  const items = t.transfer.items();
  return {
    collectionIds: http ? items.collections.map((c) => c.id) : [],
    ungroupedRequests: http,
    connectionIds: database ? items.connections.map((c) => c.id) : [],
    sshServerIds: ssh ? items.sshServers.map((s) => s.id) : [],
  };
}
const ALL = { http: true, database: true, ssh: true };
const PASSWORD = 'correct horse battery';

function seed(a) {
  a.requests.save({
    collections: [{ id: 'col1', name: 'Shop', createdAt: NOW }],
    requests: [
      {
        id: 'req1', name: 'Orders', collectionId: 'col1', method: 'GET', url: 'https://shop.example/orders?api_key=SECRET-KEY',
        params: [{ id: 'p1', key: 'api_key', value: 'SECRET-KEY', enabled: true }],
        headers: [{ id: 'h1', key: 'Authorization', value: 'Bearer SECRET-TOKEN', enabled: true }],
        body: { mode: 'none', raw: '', form: [] }, auth: { type: 'none', token: '', username: '', password: '' },
        settings: { timeoutMs: 30000, followRedirects: true }, createdAt: NOW, updatedAt: NOW,
      },
    ],
  });
  a.connections.save({ id: 'db1', name: 'Prod', type: 'postgres', host: 'db.example', port: 5432, user: 'app', password: 'SECRET-DB-PW', createdAt: NOW, updatedAt: NOW });
  a.sshServers.save({
    id: 'srv1', name: 'Web', host: 'web.example', port: 22, username: 'deploy', auth: 'key',
    privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\nSECRET-KEY-BODY\n-----END OPENSSH PRIVATE KEY-----', passphrase: 'SECRET-PASSPHRASE',
    createdAt: NOW, updatedAt: NOW,
  });
  a.sshServers.save({ id: 'srv2', name: 'Db box', host: 'db-box', port: 2222, username: 'root', auth: 'password', password: 'SECRET-SSH-PW', createdAt: NOW, updatedAt: NOW });
  a.sshCommands.save('srv1', { name: 'Logs', command: 'tail -n 100 /var/log/app.log' });
  a.knownHosts.add('web.example', 22, 'SHA256:webkey', 'ssh-ed25519');
}

const SECRETS = ['SECRET-KEY', 'SECRET-TOKEN', 'SECRET-DB-PW', 'SECRET-KEY-BODY', 'SECRET-PASSPHRASE', 'SECRET-SSH-PW', 'tail -n 100', 'shop.example', 'db.example'];

(async () => {
  await test('export: an encrypted .nest file, with no password by default; nothing readable inside', async () => {
    const a = install();
    seed(a);
    const items = a.transfer.items();
    assert.deepEqual(items.collections, [{ id: 'col1', name: 'Shop', requests: 1 }]);
    assert.equal(items.ungroupedRequests, 0);
    assert.deepEqual(items.connections, [{ id: 'db1', name: 'Prod', type: 'postgres' }]);
    assert.deepEqual(items.sshServers.map((s) => s.address), ['deploy@web.example', 'root@db-box:2222']);
    assert.ok(!JSON.stringify(items).includes('SECRET'), 'the item list has no secrets');
    for (const password of [undefined, PASSWORD]) {
      const text = a.transfer.exportText(pick(a, ALL), password);
      const file = JSON.parse(text);
      assert.equal(file.format, 'nest-export');
      assert.equal(file.version, 1);
      assert.equal(file.protection, password ? 'password' : 'app');
      assert.equal(file.cipher.name, 'aes-256-gcm');
      assert.equal(Boolean(file.key.scrypt), Boolean(password));
      for (const secret of SECRETS) assert.ok(!text.includes(secret), `"${secret}" is readable`);
      assert.equal(archiveProtection(text), password ? 'password' : 'app');
    }
    assert.equal(archiveProtection('{"requests": []}'), null);
    assert.throws(() => a.transfer.exportText(pick(a, { http: true }), 'short'), /at least 8 characters/);
    assert.throws(() => a.transfer.exportText(pick(a)), /at least one item/);
    assert.notEqual(a.transfer.exportText(pick(a, { http: true })), a.transfer.exportText(pick(a, { http: true })), 'a fresh salt and IV every time');
  });

  await test('import on another installation: everything comes back, secrets included', async () => {
    const a = install();
    seed(a);
    const text = a.transfer.exportText(pick(a, ALL));
    const b = install();
    b.knownHosts.add('db-box', 2222, 'SHA256:local-key', 'ssh-rsa'); // already trusted here
    const summary = b.transfer.importText(text);
    assert.deepEqual(summary.requests, { created: 1, updated: 0 });
    assert.deepEqual(summary.collections, { created: 1, updated: 0 });
    assert.deepEqual(summary.connections, { created: 1, updated: 0 });
    assert.deepEqual(summary.sshServers, { created: 2, updated: 0 });
    assert.deepEqual(summary.connectionIds, ['db1']);
    assert.deepEqual(summary.sshServerIds, ['srv1', 'srv2']);
    assert.ok(summary.exportedAt);
    assert.deepEqual(b.requests.load(), a.requests.load());
    const conn = b.connections.get('db1');
    assert.equal(conn.password, 'SECRET-DB-PW');
    assert.equal(conn.host, 'db.example');
    assert.equal(b.sshServers.get('srv1').passphrase, 'SECRET-PASSPHRASE');
    assert.match(b.sshServers.get('srv1').privateKey, /SECRET-KEY-BODY/);
    assert.equal(b.sshServers.get('srv2').password, 'SECRET-SSH-PW');
    assert.deepEqual(b.sshCommands.list('srv1').map((c) => c.command), ['ls -lhS', 'tail -n 100 /var/log/app.log']);
    assert.deepEqual(b.sshCommands.list('srv2').map((c) => c.command), ['ls -lhS'], 'servers without changes keep the defaults');
    assert.equal(b.knownHosts.get('web.example', 22).fingerprint, 'SHA256:webkey', 'trusted host keys come along');
    assert.equal(b.knownHosts.get('db-box', 2222).fingerprint, 'SHA256:local-key', 'a host key trusted here is never replaced');
    for (const file of fs.readdirSync(b.dir)) {
      const content = fs.readFileSync(path.join(b.dir, file), 'utf8');
      for (const secret of SECRETS) assert.ok(!content.includes(secret), `${file} stores "${secret}" in clear text`);
    }
  });

  await test('importing again replaces the same items instead of duplicating them', async () => {
    const a = install();
    seed(a);
    const b = install();
    b.transfer.importText(a.transfer.exportText(pick(a, ALL), PASSWORD), PASSWORD);
    a.connections.save({ ...a.connections.get('db1'), host: 'db2.example' });
    b.connections.save({ id: 'local', name: 'Local only', type: 'sqlite', filePath: '/tmp/x.db', createdAt: NOW, updatedAt: NOW });
    const summary = b.transfer.importText(a.transfer.exportText(pick(a, ALL), PASSWORD), PASSWORD);
    assert.deepEqual(summary.connections, { created: 0, updated: 1 });
    assert.deepEqual(summary.requests, { created: 0, updated: 1 });
    assert.equal(b.connections.list().length, 2, 'the connection that only exists here is kept');
    assert.equal(b.connections.get('db1').host, 'db2.example');
    assert.equal(b.requests.load().requests.length, 1);
  });

  await test('single items: one collection, one connection or one SSH server', async () => {
    const a = install();
    seed(a);
    const store = a.requests.load();
    store.collections.push({ id: 'col2', name: 'Admin', createdAt: NOW });
    store.requests.push({ ...store.requests[0], id: 'req2', name: 'Users', collectionId: 'col2' });
    store.requests.push({ ...store.requests[0], id: 'req3', name: 'Loose', collectionId: null });
    a.requests.save(store);
    a.connections.save({ id: 'db2', name: 'Staging', type: 'mysql', host: 'stg', password: 'x', createdAt: NOW, updatedAt: NOW });
    const none = { collectionIds: [], ungroupedRequests: false, connectionIds: [], sshServerIds: [] };

    let b = install();
    let summary = b.transfer.importText(a.transfer.exportText({ ...none, collectionIds: ['col2'] }));
    assert.deepEqual(b.requests.load().collections.map((c) => c.name), ['Admin']);
    assert.deepEqual(b.requests.load().requests.map((r) => r.name), ['Users'], 'only the requests of that collection');
    assert.deepEqual([summary.connections.created, summary.sshServers.created], [0, 0]);

    b = install();
    b.transfer.importText(a.transfer.exportText({ ...none, ungroupedRequests: true }));
    assert.deepEqual(b.requests.load().requests.map((r) => r.name), ['Loose']);

    b = install();
    summary = b.transfer.importText(a.transfer.exportText({ ...none, connectionIds: ['db2'] }));
    assert.deepEqual(b.connections.list().map((c) => c.name), ['Staging']);
    assert.equal(b.requests.load().requests.length, 0);

    b = install();
    b.transfer.importText(a.transfer.exportText({ ...none, sshServerIds: ['srv1'] }));
    assert.deepEqual(b.sshServers.list().map((s) => s.name), ['Web']);
    assert.match(b.sshServers.get('srv1').privateKey, /SECRET-KEY-BODY/, 'the private key comes along');
    assert.equal(b.knownHosts.get('web.example', 22).fingerprint, 'SHA256:webkey');
    assert.deepEqual(b.sshCommands.list('srv1').map((c) => c.command), ['ls -lhS', 'tail -n 100 /var/log/app.log']);

    b = install();
    b.transfer.importText(a.transfer.exportText({ ...none, connectionIds: ['db1', 'db2'], sshServerIds: ['srv2'] }));
    assert.deepEqual(b.connections.list().map((c) => c.id).sort(), ['db1', 'db2']);
    assert.deepEqual(b.sshServers.list().map((s) => s.id), ['srv2']);

    assert.throws(() => a.transfer.exportText({ ...none, connectionIds: ['gone'] }), /no longer exists/);
    assert.throws(() => a.transfer.exportText({ ...none, connectionIds: 'db1' }), /Invalid export selection/);
    assert.match(a.transfer.suggestedFileName({ ...none, connectionIds: ['db2'] }), /^nest-Staging-\d{4}-\d{2}-\d{2}\.nest$/);
    assert.match(a.transfer.suggestedFileName({ ...none, sshServerIds: ['srv1', 'srv2'] }), /^nest-export-/);
  });

  await test('only the chosen areas are exported and imported', async () => {
    const a = install();
    seed(a);
    const b = install();
    const summary = b.transfer.importText(a.transfer.exportText(pick(a, { database: true }), PASSWORD), PASSWORD);
    assert.deepEqual(summary.connections, { created: 1, updated: 0 });
    assert.equal(b.requests.load().requests.length, 0);
    assert.equal(b.sshServers.list().length, 0);
  });

  await test('a file exported with a password needs it; wrong passwords, damaged or crafted files change nothing', async () => {
    const a = install();
    seed(a);
    const text = a.transfer.exportText(pick(a, ALL), PASSWORD);
    const b = install();
    assert.throws(() => b.transfer.importText(text), /protected with a password/);
    assert.throws(() => b.transfer.importText(text, 'wrong password!'), /Wrong password, or the file is damaged/);
    const appFile = JSON.parse(a.transfer.exportText(pick(a, { http: true })));
    const appData = Buffer.from(appFile.data, 'base64');
    appData[3] ^= 1;
    assert.throws(() => b.transfer.importText(JSON.stringify({ ...appFile, data: appData.toString('base64') })), /damaged/);
    assert.throws(() => b.transfer.importText(JSON.stringify({ ...appFile, protection: 'password', key: { ...appFile.key, scrypt: { N: 1024, r: 8, p: 1 } } }), 'x'), /Wrong password, or the file is damaged/, 'the protection cannot be switched');
    assert.throws(() => b.transfer.importText(JSON.stringify({ ...appFile, key: { ...appFile.key, id: 99 } })), /newer version of Nest/);
    const file = JSON.parse(text);
    const data = Buffer.from(file.data, 'base64');
    data[10] ^= 1;
    assert.throws(() => b.transfer.importText(JSON.stringify({ ...file, data: data.toString('base64') }), PASSWORD), /Wrong password, or the file is damaged/);
    const iv = Buffer.from(file.cipher.iv, 'base64');
    iv[0] ^= 1;
    assert.throws(() => b.transfer.importText(JSON.stringify({ ...file, cipher: { ...file.cipher, iv: iv.toString('base64') } }), PASSWORD), /Wrong password, or the file is damaged/, 'the header is checked too');
    assert.throws(() => b.transfer.importText(JSON.stringify({ ...file, key: { ...file.key, scrypt: { N: 2 ** 30, r: 8, p: 1 } } }), PASSWORD), /damaged/, 'no huge scrypt cost');
    assert.throws(() => b.transfer.importText(JSON.stringify({ ...file, version: 2 }), PASSWORD), /newer version of Nest/);
    assert.throws(() => b.transfer.importText('{"requests": []}', PASSWORD), /not a Nest export file/);
    assert.throws(() => b.transfer.importText(text, ''), /protected with a password/);
    // Valid encryption but invalid content: nothing is written.
    const bad = encryptArchive({ app: 'Nest', exportedAt: NOW, database: { connections: [{ id: 'x', name: 'X', type: 'oracle' }] }, ssh: { servers: [] } });
    assert.throws(() => b.transfer.importText(bad), /unknown type/);
    assert.deepEqual(fs.readdirSync(b.dir), [], 'no file was written');
    assert.deepEqual(decryptArchive(encryptArchive({ hi: 'ünïcødé' }, 'pässwörd-1'), 'pässwörd-1'), { hi: 'ünïcødé' });
    assert.deepEqual(decryptArchive(encryptArchive({ hi: 1 })), { hi: 1 });
  });

  await test('requests whose collection is not in the file move out of collections', async () => {
    const b = install();
    const text = encryptArchive({ app: 'Nest', exportedAt: NOW, http: { collections: [], requests: [{ id: 'r', name: 'Lost', collectionId: 'gone', method: 'post', url: 'https://x' }] } }, PASSWORD);
    b.transfer.importText(text, PASSWORD);
    const [request] = b.requests.load().requests;
    assert.equal(request.collectionId, null);
    assert.equal(request.method, 'POST');
    assert.deepEqual(request.headers, []);
    assert.equal(request.body.mode, 'none');
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
