/*
 * Storage tests: encryption at rest, legacy formats, data migration from the old app name,
 * image thumbnails, secret redaction of inbox archives and private key files.
 * Usage: node storage.test.js <compiled-dir>
 */
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const compiled = path.resolve(process.argv[2]);

let keychainAvailable = true;
const fakeSafeStorage = {
  isEncryptionAvailable: () => keychainAvailable,
  encryptString: (s) => Buffer.from('ENC:' + Buffer.from(s).toString('hex')),
  decryptString: (b) => {
    const text = b.toString();
    if (!text.startsWith('ENC:')) throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
    return Buffer.from(text.slice(4), 'hex').toString();
  },
};
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return { safeStorage: fakeSafeStorage, app: {}, ipcMain: { handle() {} }, dialog: {}, shell: {}, BrowserWindow: {} };
  return originalLoad.apply(this, arguments);
};

const E = (p) => require(path.join(compiled, 'electron', p));
const { JsonFileStore } = E('storage/JsonFileStore.js');
const { createSafeStorageCipher } = E('storage/StoreCipher.js');
const { ConnectionRepository } = E('storage/ConnectionRepository.js');
const { RequestRepository } = E('storage/RequestRepository.js');
const { migrateLegacyData } = E('storage/migrateLegacyData.js');
const { readImageFile, sanitizeThumbnail } = E('storage/images.js');
const { redactSecrets } = E('import/ImportService.js');
const { readPrivateKeyFile } = E('ipc/registerIpcHandlers.js');
const { writeFileAtomic, renameWithRetry } = E('storage/atomicWrite.js');

const results = [];
async function test(name, fn) {
  try {
    keychainAvailable = true;
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 4).join(' | ')]);
  }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nest-storage-'));
const quiet = async (fn) => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = warn;
  }
};

(async () => {
  const cipher = createSafeStorageCipher();

  await test('encrypted envelope is written and read back', async () => {
    const file = path.join(tmp(), 'data.json');
    const store = new JsonFileStore(file, () => ({ items: [] }), cipher);
    store.write({ items: ['top secret'] });
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(raw.format, 'nest-encrypted');
    assert.equal(raw.version, 1);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('top secret'));
    assert.deepEqual(store.read(), { items: ['top secret'] });
    assert.equal(fs.existsSync(`${file}.tmp`), false);
  });

  await test('without a keychain the file is plain JSON', async () => {
    keychainAvailable = false;
    const file = path.join(tmp(), 'data.json');
    const store = new JsonFileStore(file, () => ({}), cipher);
    store.write({ a: 1 });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1 });
    assert.equal(store.encryptIfPlain(), false);
  });

  await test('an encrypted file with no keychain available gives a clear error', async () => {
    const file = path.join(tmp(), 'data.json');
    new JsonFileStore(file, () => ({}), cipher).write({ a: 1 });
    keychainAvailable = false;
    assert.throws(() => new JsonFileStore(file, () => ({}), cipher).read(), /encrypted, but the system keychain is not available/);
  });

  await test('legacy plain file is read and encrypted on request', async () => {
    const file = path.join(tmp(), 'data.json');
    fs.writeFileSync(file, JSON.stringify({ token: 'abc-token' }));
    const store = new JsonFileStore(file, () => ({}), cipher);
    assert.deepEqual(store.read(), { token: 'abc-token' });
    assert.equal(store.encryptIfPlain(), true);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('abc-token'));
    assert.deepEqual(store.read(), { token: 'abc-token' });
    assert.equal(store.encryptIfPlain(), false, 'second call is a no-op');
  });

  await test('a file from another user/machine is kept as a backup and replaced by defaults', async () => {
    const dir = tmp();
    const file = path.join(dir, 'data.json');
    fs.writeFileSync(file, JSON.stringify({ format: 'nest-encrypted', version: 1, data: Buffer.from('garbage').toString('base64') }));
    const store = new JsonFileStore(file, () => ({ empty: true }), cipher);
    assert.deepEqual(await quiet(() => store.read()), { empty: true });
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('data.json.undecryptable-')));
  });

  await test('missing file gives defaults; corrupt file is backed up', async () => {
    const dir = tmp();
    const store = new JsonFileStore(path.join(dir, 'x.json'), () => ({ n: 0 }), cipher);
    assert.deepEqual(store.read(), { n: 0 });
    fs.writeFileSync(path.join(dir, 'x.json'), '{ nope');
    assert.deepEqual(await quiet(() => store.read()), { n: 0 });
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('x.json.corrupt-')));
  });

  await test('connections from older versions (password encrypted field by field) are migrated', async () => {
    const file = path.join(tmp(), 'connections.json');
    const legacyPassword = fakeSafeStorage.encryptString('old-secret').toString('base64');
    fs.writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        connections: [
          { id: '1', name: 'Prod DB', type: 'postgres', host: 'db.prod', password: legacyPassword, passwordEncrypted: true, createdAt: 'a', updatedAt: 'b' },
          { id: '2', name: 'Plain', type: 'mysql', host: 'db.dev', password: 'plain-pass', createdAt: 'a', updatedAt: 'b' },
        ],
      }),
    );
    const repo = new ConnectionRepository(file, cipher);
    assert.equal(repo.get('1').password, 'old-secret');
    assert.equal(repo.encryptAtRest(), true);
    const raw = fs.readFileSync(file, 'utf8');
    assert.equal(JSON.parse(raw).format, 'nest-encrypted');
    for (const secret of ['old-secret', 'plain-pass', 'db.prod', 'Prod DB']) assert.ok(!raw.includes(secret), secret);
    const list = repo.list();
    assert.deepEqual(list.map((c) => c.password), ['old-secret', 'plain-pass']);
    assert.equal('passwordEncrypted' in list[0], false);
    assert.equal(repo.encryptAtRest(), false);
  });

  await test('a legacy encrypted password that cannot be decrypted becomes empty', async () => {
    const file = path.join(tmp(), 'connections.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, connections: [{ id: '1', name: 'X', type: 'mysql', password: 'bm9wZQ==', passwordEncrypted: true }] }));
    assert.equal(new ConnectionRepository(file, cipher).get('1').password, '');
  });

  await test('requests file: legacy plain file encrypted at startup', async () => {
    const file = path.join(tmp(), 'requests.json');
    fs.writeFileSync(file, JSON.stringify({ version: 1, collections: [], requests: [{ id: 'r', headers: [{ key: 'Authorization', value: 'Bearer XYZ' }] }] }));
    const repo = new RequestRepository(file, cipher);
    assert.equal(repo.encryptAtRest(), true);
    assert.ok(!fs.readFileSync(file, 'utf8').includes('Bearer XYZ'));
    assert.equal(repo.load().requests[0].headers[0].value, 'Bearer XYZ');
  });

  await test('data of the previous app name is copied with its encryption key, never overwritten', async () => {
    const appData = tmp();
    const drove = path.join(appData, 'Drove');
    const conduit = path.join(appData, 'Conduit');
    const nest = path.join(appData, 'Nest');
    fs.mkdirSync(drove);
    fs.mkdirSync(conduit);
    fs.writeFileSync(path.join(drove, 'Local State'), '{"os_crypt":{"encrypted_key":"DROVE"}}');
    fs.writeFileSync(path.join(drove, 'connections.json'), '{"drove":1}');
    fs.writeFileSync(path.join(drove, 'ssh-servers.json'), '{"drove":2}');
    fs.writeFileSync(path.join(conduit, 'requests.json'), '{"conduit":true}');
    fs.mkdirSync(nest);
    fs.writeFileSync(path.join(nest, 'SingletonLock'), ''); // created by Electron before the migration runs
    assert.deepEqual(migrateLegacyData(nest, appData), ['Local State', 'connections.json', 'ssh-servers.json']);
    assert.equal(fs.readFileSync(path.join(nest, 'Local State'), 'utf8'), '{"os_crypt":{"encrypted_key":"DROVE"}}');
    assert.equal(fs.existsSync(path.join(nest, 'requests.json')), false, 'only the newest previous folder is used');
    assert.ok(fs.existsSync(path.join(drove, 'connections.json')), 'old folder kept as a backup');
    assert.deepEqual(migrateLegacyData(nest, appData), [], 'second run copies nothing');

    // An existing key is never replaced; missing data files are still copied.
    const other = path.join(appData, 'Other');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'Local State'), 'mine');
    fs.writeFileSync(path.join(other, 'connections.json'), 'mine');
    assert.deepEqual(migrateLegacyData(other, appData), ['ssh-servers.json']);
    assert.equal(fs.readFileSync(path.join(other, 'Local State'), 'utf8'), 'mine');
    assert.equal(fs.readFileSync(path.join(other, 'connections.json'), 'utf8'), 'mine');

    // Only Conduit present: its files (and key) are used.
    const appData2 = tmp();
    fs.mkdirSync(path.join(appData2, 'Conduit'));
    fs.writeFileSync(path.join(appData2, 'Conduit', 'requests.json'), '{}');
    assert.deepEqual(migrateLegacyData(path.join(appData2, 'Nest'), appData2), ['requests.json']);
    assert.deepEqual(migrateLegacyData(path.join(appData, 'Fresh'), path.join(appData, 'none')), []);
  });

  await test('files encrypted under the previous name (drove-encrypted) are still read', async () => {
    const file = path.join(tmp(), 'data.json');
    const data = fakeSafeStorage.encryptString(JSON.stringify({ kept: true })).toString('base64');
    fs.writeFileSync(file, JSON.stringify({ format: 'drove-encrypted', version: 1, data }));
    const store = new JsonFileStore(file, () => ({}), cipher);
    assert.deepEqual(store.read(), { kept: true });
    assert.equal(store.encryptIfPlain(), false, 'not mistaken for a plain file');
    store.write({ kept: 2 });
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).format, 'nest-encrypted');
  });

  await test('images: picked files become data URLs; type and size are checked', async () => {
    const dir = tmp();
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(path.join(dir, 'Logo.PNG'), png);
    fs.writeFileSync(path.join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'hi');
    fs.writeFileSync(path.join(dir, 'empty.png'), '');
    fs.writeFileSync(path.join(dir, 'huge.jpg'), Buffer.alloc(5 * 1024 * 1024 + 1));
    const picked = readImageFile(path.join(dir, 'Logo.PNG'));
    assert.equal(picked.name, 'Logo.PNG');
    assert.equal(picked.dataUrl, `data:image/png;base64,${png.toString('base64')}`);
    assert.match(readImageFile(path.join(dir, 'icon.svg')).dataUrl, /^data:image\/svg\+xml;base64,/);
    assert.throws(() => readImageFile(path.join(dir, 'notes.txt')), /Unsupported image type/);
    assert.throws(() => readImageFile(path.join(dir, 'empty.png')), /empty/);
    assert.throws(() => readImageFile(path.join(dir, 'huge.jpg')), /too large/);
    assert.equal(sanitizeThumbnail(picked.dataUrl), picked.dataUrl);
    assert.equal(sanitizeThumbnail('data:image/svg+xml;base64,PHN2Zy8+'), undefined);
    assert.equal(sanitizeThumbnail('data:image/png;base64,abc"onerror="x'), undefined);
    assert.equal(sanitizeThumbnail(42), undefined);
  });

  await test('inbox archives: passwords, tokens, API keys and secret headers are redacted', async () => {
    const input = {
      name: 'API',
      url: 'https://api.example.com/items?api_key=K123&page=2',
      headers: [
        { key: 'Authorization', value: 'Bearer abc.def' },
        { key: 'Content-Type', value: 'application/json' },
        { key: 'X-API-Key', value: 'k-999' },
      ],
      headerMap: { Cookie: 'sid=1', Accept: 'text/html' },
      auth: { type: 'bearer', token: 'tok-1', username: 'ana', password: 'pw-1' },
      connection: { url: 'postgres://admin:dbpass@db:5432/app', password: 'pw-2' },
      variable: [{ key: 'accessToken', value: 'var-tok' }, { key: 'baseUrl', value: 'https://x' }],
      postmanAuth: {
        type: 'apikey',
        apikey: [
          { key: 'key', value: 'X-Key' },
          { key: 'value', value: 'apikey-secret' },
          { key: 'in', value: 'header' },
        ],
      },
      bearer: { type: 'bearer', bearer: [{ key: 'token', value: 'pm-token' }] },
      empty: { password: '' },
    };
    const text = redactSecrets(JSON.stringify(input));
    for (const secret of ['K123', 'abc.def', 'k-999', 'sid=1', 'tok-1', 'pw-1', 'dbpass', 'pw-2', 'var-tok', 'apikey-secret', 'pm-token']) {
      assert.ok(!text.includes(secret), `${secret} should be redacted`);
    }
    const out = JSON.parse(text);
    assert.equal(out.headers[1].value, 'application/json');
    assert.equal(out.headerMap.Accept, 'text/html');
    assert.equal(out.auth.username, 'ana');
    assert.equal(out.postmanAuth.apikey[0].value, 'X-Key');
    assert.equal(out.postmanAuth.apikey[2].value, 'header');
    assert.equal(out.variable[1].value, 'https://x');
    assert.match(out.url, /page=2/);
    assert.equal(out.empty.password, '');
    assert.equal(redactSecrets('{ not json'), '{ not json');
  });

  await test('private key files: public keys and other files are rejected', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'id_ed25519'), '-----BEGIN OPENSSH PRIVATE KEY-----\nAAA\n-----END OPENSSH PRIVATE KEY-----\n');
    fs.writeFileSync(path.join(dir, 'id_ed25519.pub'), 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIA me@pc\n');
    fs.writeFileSync(path.join(dir, 'key.ppk'), 'PuTTY-User-Key-File-3: ssh-ed25519\nEncryption: none\n');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello');
    fs.writeFileSync(path.join(dir, 'big'), Buffer.alloc(70 * 1024, 65));
    assert.match(readPrivateKeyFile(path.join(dir, 'id_ed25519')).content, /BEGIN OPENSSH PRIVATE KEY/);
    assert.ok(readPrivateKeyFile(path.join(dir, 'key.ppk')).content.startsWith('PuTTY'));
    assert.throws(() => readPrivateKeyFile(path.join(dir, 'id_ed25519.pub')), /public key/);
    assert.throws(() => readPrivateKeyFile(path.join(dir, 'notes.txt')), /does not look like a private key/);
    assert.throws(() => readPrivateKeyFile(path.join(dir, 'big')), /too large/);
  });

  await test('writes keep the previous version in .bak; a damaged file is restored from it', async () => {
    const dir = tmp();
    const file = path.join(dir, 'data.json');
    const store = new JsonFileStore(file, () => ({ v: 0 }), cipher);
    store.write({ v: 1 });
    assert.equal(fs.existsSync(`${file}.bak`), false, 'nothing to back up on the first write');
    store.write({ v: 2 });
    assert.equal(JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')).format, 'nest-encrypted', 'the backup is encrypted');
    fs.writeFileSync(file, ''); // e.g. emptied by a disk or sync-tool problem
    assert.deepEqual(await quiet(() => store.read()), { v: 1 });
    assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('data.json.corrupt-')));
    assert.deepEqual(store.read(), { v: 1 }, 'the file itself was put back');
    store.write({ v: 3 }); // backup: v1, file: v3
    fs.writeFileSync(file, '{"format": "nest-enc'); // cut in the middle
    store.write({ v: 4 });
    const backup = new JsonFileStore(`${file}.bak`, () => null, cipher).read();
    assert.deepEqual(backup, { v: 1 }, 'a damaged file never replaces a good backup');
    assert.deepEqual(store.read(), { v: 4 });
  });

  await test('a plain file from an older version is never copied to the backup', async () => {
    const file = path.join(tmp(), 'data.json');
    fs.writeFileSync(file, JSON.stringify({ token: 'plain-secret' }));
    const store = new JsonFileStore(file, () => ({}), cipher);
    assert.equal(store.encryptIfPlain(), true);
    assert.equal(fs.existsSync(`${file}.bak`), false);
    store.write({ token: 'next' });
    assert.ok(!fs.readFileSync(`${file}.bak`, 'utf8').includes('plain-secret'));
  });

  await test('atomic writes: retried while the file is locked; a lasting lock fails and changes nothing', async () => {
    const dir = tmp();
    const file = path.join(dir, 'locked.json');
    fs.writeFileSync(file, 'old');
    const realRename = fs.renameSync;
    let failures = 2;
    fs.renameSync = (...args) => {
      if (failures-- > 0) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return realRename(...args);
    };
    try {
      writeFileAtomic(file, 'new');
      assert.equal(fs.readFileSync(file, 'utf8'), 'new');
      failures = Infinity;
      assert.throws(() => writeFileAtomic(file, 'newer'), /Could not save locked\.json \(EBUSY\).*not changed/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'new', 'never written in place');
      assert.deepEqual(fs.readdirSync(dir), ['locked.json'], 'the temporary file was removed');
      failures = Infinity;
      fs.renameSync = () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      };
      assert.throws(() => renameWithRetry('a', 'b', [1, 1]), /ENOENT/, 'other errors are not retried');
    } finally {
      fs.renameSync = realRename;
    }
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
