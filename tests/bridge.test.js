/*
 * Assistant bridge tests: the shared rules (src/shared/bridge.ts: masking, changes, input) and
 * the local-channel service of the main process (electron/bridge/BridgeService.ts, pipe.ts).
 * Usage: node bridge.test.js <compiled-dir>
 */
const Module = require('module');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const compiled = path.resolve(process.argv[2]);
const originalLoad = Module._load;
Module._load = function (request) {
  if (request === 'electron') return { safeStorage: { isEncryptionAvailable: () => false } };
  return originalLoad.apply(this, arguments);
};

const B = require(path.join(compiled, 'src/shared/bridge.js'));
const { BridgeService } = require(path.join(compiled, 'electron/bridge/BridgeService.js'));
const { bridgePipePath } = require(path.join(compiled, 'electron/bridge/pipe.js'));

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 6).join(' | ')]);
  }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nest-bridge-'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

let counter = 0;
const createId = () => `id${++counter}`;
const NOW = '2026-11-13T12:00:00.000Z';
const options = (collections = ['c1']) => ({ createId, now: NOW, collectionExists: (id) => id === null || collections.includes(id) });

/** A saved request with secrets everywhere. */
function savedRequest() {
  return {
    id: 'r1',
    name: 'Users',
    collectionId: 'c1',
    method: 'POST',
    url: 'https://admin:hunter2@api.example.com/users?page=2&api_key=K-123&token=T-9',
    params: [
      { id: 'p1', key: 'page', value: '2', enabled: true },
      { id: 'p2', key: 'api_key', value: 'K-123', enabled: true },
      { id: 'p3', key: 'token', value: 'T-9', enabled: true },
      { id: 'p4', key: 'debug', value: '1', enabled: false },
    ],
    headers: [
      { id: 'h1', key: 'Authorization', value: 'Bearer abc.def', enabled: true },
      { id: 'h2', key: 'Content-Type', value: 'application/json', enabled: true },
      { id: 'h3', key: 'X-API-Key', value: 'xyz', enabled: true },
      { id: 'h4', key: 'Cookie', value: 'sid=1', enabled: false },
    ],
    body: {
      mode: 'json',
      raw: '{\n  "user": "ana",\n  "password": "s3cr3t",\n  "nested": { "client_secret": "cs-1" }\n}',
      form: [{ id: 'f1', key: 'password', value: 'formpw', enabled: true }],
    },
    auth: { type: 'bearer', token: 'tok-1', username: 'ana', password: 'basicpw' },
    settings: { timeoutMs: 30000, followRedirects: true },
    createdAt: NOW,
    updatedAt: NOW,
  };
}

const SECRETS = ['hunter2', 'K-123', 'T-9', 'abc.def', 'xyz', 'sid=1', 's3cr3t', 'cs-1', 'formpw', 'tok-1', 'basicpw'];

(async () => {
  /* ------------------------------- Masking -------------------------------- */

  await test('maskRequest hides every secret and keeps everything else', async () => {
    const masked = B.maskRequest(savedRequest());
    const text = JSON.stringify(masked);
    for (const secret of SECRETS) assert.ok(!text.includes(secret), `"${secret}" leaked`);
    assert.equal(masked.url, 'https://admin:***@api.example.com/users?page=2&api_key=***&token=***');
    assert.deepEqual(masked.params.map((p) => p.value), ['2', '***', '***', '1']);
    assert.deepEqual(masked.headers.map((h) => h.value), ['***', 'application/json', '***', '***']);
    assert.match(masked.body.raw, /"user": "ana"/);
    assert.match(masked.body.raw, /"password": "\*\*\*"/);
    assert.match(masked.body.raw, /"client_secret": "\*\*\*"/);
    assert.equal(masked.auth.token, '***');
    assert.equal(masked.auth.username, 'ana');
    assert.equal(masked.auth.password, '***');
    assert.equal(savedRequest().auth.token, 'tok-1', 'the original is not changed');
    assert.equal(B.maskRawBody('<login><user>ana</user><ns:password a="1">pw</ns:password></login>'), '<login><user>ana</user><ns:password a="1">***</ns:password></login>');
    assert.equal(B.maskUrl('https://x.com/a?q=1'), 'https://x.com/a?q=1');
    assert.equal(B.maskUrl('{{base}}/a?access_token={{tok}}#h'), '{{base}}/a?access_token=***#***', 'the fragment could be the end of the secret');
    assert.equal(B.maskUrl('http://h:9000/mem?token=rA9$T!n#2galkis!&bay'), 'http://h:9000/mem?token=***#***');
    assert.equal(B.maskUrl('https://x.com/a?q=1#section'), 'https://x.com/a?q=1#section', 'fragments of URLs without secrets are kept');
    const hashed = { ...savedRequest(), url: 'http://h:9000/mem?token=rA9$T!n#2galkis!&bay', params: [] };
    assert.equal(B.applyRequestPatch(hashed, { url: B.maskUrl(hashed.url) }, options()).url, hashed.url, 'masked fragment restored');
    assert.equal(B.applyRequestPatch(hashed, { url: 'http://h:9000/mem?token=***#new' }, options()).url, 'http://h:9000/mem?token=rA9$T!n#new');
    const empty = B.maskRequest({ ...savedRequest(), auth: { type: 'none', token: '', username: '', password: '' } });
    assert.equal(empty.auth.token, '', 'empty values stay empty');
  });

  await test('changes: *** keeps the saved secrets, new values replace them', async () => {
    const original = savedRequest();
    const masked = B.maskRequest(original);
    // Send back everything as read, with a few real edits.
    const edited = {
      ...masked,
      name: 'Users v2',
      headers: [...masked.headers, { key: 'X-Trace', value: 'on' }],
      auth: { ...masked.auth, password: 'new-basic' },
    };
    const next = B.applyRequestPatch(original, edited, options());
    assert.equal(next.name, 'Users v2');
    assert.equal(next.url, original.url);
    assert.deepEqual(next.params, original.params);
    assert.deepEqual(next.headers.slice(0, 4), original.headers);
    assert.equal(next.headers[4].key, 'X-Trace');
    assert.ok(next.headers[4].id, 'new rows get an id');
    assert.equal(next.body.raw, original.body.raw);
    assert.deepEqual(next.body.form, original.body.form);
    assert.equal(next.auth.token, 'tok-1');
    assert.equal(next.auth.password, 'new-basic');
    assert.equal(next.updatedAt, NOW);
    assert.equal(next.id, 'r1');
    assert.equal(next.createdAt, original.createdAt);
  });

  await test('changes: *** with nothing saved is refused, never stored', async () => {
    const original = savedRequest();
    assert.throws(() => B.applyRequestPatch(original, { headers: [{ key: 'X-New-Token', value: '***' }] }, options()), /no saved value to keep/);
    assert.throws(() => B.applyRequestPatch(original, { url: 'https://api.example.com/users?secret=***' }, options()), /parameter "secret"/);
    assert.throws(() => B.applyRequestPatch(original, { body: { raw: '{"token": "***"}' } }, options()), /body "token"/);
    const blank = B.blankRequest('n1', NOW);
    assert.throws(() => B.applyRequestPatch(blank, { auth: { type: 'bearer', token: '***' } }, options()), /auth.token/);
  });

  await test('changes: the URL and the query parameters stay in sync', async () => {
    const original = savedRequest();
    const byUrl = B.applyRequestPatch(original, { url: 'https://api.example.com/users?page=3&api_key=***&q=ana' }, options());
    assert.equal(byUrl.url, 'https://api.example.com/users?page=3&api_key=K-123&q=ana');
    assert.deepEqual(byUrl.params.map((p) => [p.key, p.value, p.enabled]), [['page', '3', true], ['api_key', 'K-123', true], ['q', 'ana', true], ['debug', '1', false]]);
    assert.equal(byUrl.params[0].id, 'p1', 'ids of matching parameters are kept');
    const byParams = B.applyRequestPatch(original, { params: [{ key: 'page', value: '9' }, { key: 'off', value: 'x', enabled: false }] }, options());
    assert.equal(byParams.url, 'https://admin:hunter2@api.example.com/users?page=9');
  });

  await test('changes: fields are checked; headers may be an object', async () => {
    const original = savedRequest();
    assert.throws(() => B.applyRequestPatch(original, { colour: 'red' }, options()), /Unknown field "colour"/);
    assert.throws(() => B.applyRequestPatch(original, { method: 'FETCH' }, options()), /method must be one of/);
    assert.throws(() => B.applyRequestPatch(original, { collectionId: 'nope' }, options()), /No collection with id "nope"/);
    assert.throws(() => B.applyRequestPatch(original, { body: { mode: 'yaml' } }, options()), /body.mode/);
    assert.throws(() => B.applyRequestPatch(original, { settings: { timeoutMs: -1 } }, options()), /timeoutMs/);
    const next = B.applyRequestPatch(B.blankRequest('n1', NOW), { method: 'query', headers: { Accept: 'application/json', 'X-Count': 2 }, collectionId: null }, options());
    assert.equal(next.method, 'QUERY');
    assert.deepEqual(next.headers.map((h) => [h.key, h.value, h.enabled]), [['Accept', 'application/json', true], ['X-Count', '2', true]]);
    assert.equal(next.collectionId, null);
    // Fields returned by http.requests.get are accepted back and ignored.
    B.applyRequestPatch(original, { id: 'zzz', createdAt: 'x', updatedAt: 'y', collection: 'Shop', open: true, unsavedChanges: false }, options());
  });

  /* ---------------------------- Command files ----------------------------- */

  await test('command files: parsed, with safe ids and clear errors', async () => {
    assert.deepEqual(B.parseBridgeRequest('{"id":"a-1","command":" help "}', 'file'), { id: 'a-1', command: 'help', args: {} });
    assert.equal(B.parseBridgeRequest('{"id":"../../etc/passwd","command":"help"}', 'my file!').id, 'my_file_');
    assert.equal(B.parseBridgeRequest('﻿{"command":"help"}', 'x').id, 'x');
    for (const [text, pattern] of [
      ['{nope', /not valid JSON/],
      ['[1]', /JSON object/],
      ['{"id":"q"}', /"command" is required/],
      ['{"command":"help","args":[1]}', /"args" must be an object/],
    ]) {
      assert.throws(() => B.parseBridgeRequest(text, 'f'), (error) => pattern.test(error.message) && typeof error.id === 'string');
    }
    assert.equal(B.sanitizeBridgeId('..\\..\\x'), 'x');
  });

  await test('areas: commands allowed by the settings', async () => {
    assert.equal(B.DEFAULT_BRIDGE_SETTINGS.enabled, true, 'the bridge starts on');
    const all = B.allowedCommands(B.DEFAULT_BRIDGE_SETTINGS);
    assert.ok(all.includes('help') && all.includes('db.connections.create') && all.includes('ssh.tabs.run'));
    assert.ok(!all.some((c) => /connections\.(list|get|update|delete)/.test(c)), 'no command reads or changes saved connections');
    assert.deepEqual(B.allowedCommands({ enabled: false, scopes: { http: true, database: true, ssh: true } }), []);
    const noSsh = B.allowedCommands({ enabled: true, scopes: { http: true, database: true, ssh: false, terminal: true } });
    assert.ok(!noSsh.some((c) => c.startsWith('ssh.')) && noSsh.includes('help') && noSsh.includes('terminal.tabs.run'));
    const noTerminal = B.allowedCommands({ enabled: true, scopes: { http: true, database: true, ssh: true, terminal: false } });
    assert.ok(!noTerminal.some((c) => c.startsWith('terminal.')) && noTerminal.includes('ssh.tabs.run'));
    assert.equal(B.commandScope('terminal.tabs.open'), 'terminal');
    assert.equal(B.commandTimeoutMs('terminal.tabs.open', { admin: true }), 130000);
    assert.equal(B.commandScope('db.tabs.get'), 'database');
    assert.equal(B.commandScope('help'), null);
    assert.equal(B.commandScope('toString'), undefined);
    assert.deepEqual(B.normalizeBridgeSettings({ enabled: 'yes', scopes: { ssh: false } }), { enabled: true, scopes: { http: true, database: true, ssh: false, terminal: true } });
  });

  /* ---------------------------- Terminal input ---------------------------- */

  await test('terminal input: text, named keys and Enter', async () => {
    assert.equal(B.terminalInput({ text: 'ls', enter: true }), 'ls\r');
    assert.equal(B.terminalInput({ keys: ['ctrl+c', 'up', 'Enter'] }), '\x03\x1b[A\r');
    assert.equal(B.terminalInput({ keys: 'q' === 'q' ? 'Ctrl+D' : '' }), '\x04');
    assert.throws(() => B.terminalInput({}), /Nothing to type/);
    assert.throws(() => B.terminalInput({ keys: 'hyper+x' }), /Unknown key/);
  });

  await test('terminal text: escapes removed, rows joined, output split from the prompt', async () => {
    assert.equal(B.terminalText('\x1b[01;34mdir\x1b[0m  file\r\nprogress 10%\rprogress 100%\r\n\x1b]0;title\x07ok'), 'dir  file\nprogress 100%\nok');
    assert.deepEqual(B.joinTerminalRows([{ text: 'abc', wrapped: false }, { text: 'def  ', wrapped: true }, { text: 'x ', wrapped: false }]), ['abcdef', 'x']);
    assert.deepEqual(B.splitRunLines(['ana@srv:~$ ls -lhS', 'big.iso', 'small.txt', '', 'ana@srv:~$']), { output: 'big.iso\nsmall.txt', prompt: 'ana@srv:~$' });
    assert.deepEqual(B.splitRunLines(['ana@srv:~$ sleep 9']), { output: '', prompt: 'ana@srv:~$ sleep 9' });
  });

  await test('database values become JSON', async () => {
    const value = B.toJsonValue([10n, new Date('2026-01-02T03:04:05Z'), new Uint8Array(5), { a: NaN }, 'x'.repeat(25000), null, undefined, true]);
    assert.equal(value[0], '10');
    assert.equal(value[1], '2026-01-02T03:04:05.000Z');
    assert.deepEqual(value[2], { binary: true, bytes: 5 });
    assert.deepEqual(value[3], { a: 'NaN' });
    assert.match(value[4], /… \(25000 characters\)$/);
    assert.deepEqual(value.slice(5), [null, null, true]);
    assert.doesNotThrow(() => JSON.stringify(value));
  });

  /* ---------------------------- BridgeService ----------------------------- */

  /** A service whose "renderer" runs `handlers[command](args)`, on a channel of its own. */
  function service({ handlers = {}, ready = true, settings, ...rest } = {}) {
    const dir = tmp();
    const sent = [];
    const events = [];
    const settingsFile = path.join(dir, 'bridge-settings.json');
    if (settings) fs.writeFileSync(settingsFile, JSON.stringify(settings));
    const pipe = bridgePipePath(dir);
    let svc;
    svc = new BridgeService({
      pipePath: pipe,
      settingsFile,
      version: '9.9.9',
      sendToRenderer: (event) => {
        if (!ready) return false;
        sent.push(event);
        const handler = handlers[event.command];
        if (handler) {
          setImmediate(async () => {
            try {
              svc.handleReply(event.requestId, { ok: true, data: await handler(event.args) });
            } catch (error) {
              svc.handleReply(event.requestId, { ok: false, error: error.message });
            }
          });
        }
        return true;
      },
      notify: (event) => events.push(event),
      ...rest,
    });
    return { svc, dir, pipe, settingsFile, sent, events };
  }

  /** Sends raw lines on one connection and resolves with the first `count` answers. */
  function exchange(pipe, lines, count = lines.length, timeout = 5000) {
    return new Promise((resolve, reject) => {
      const socket = net.connect(pipe);
      const answers = [];
      let buffer = '';
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error(`only ${answers.length} of ${count} answers`));
      }, timeout);
      socket.setEncoding('utf8');
      socket.once('connect', () => {
        for (const line of lines) socket.write(typeof line === 'string' ? line : `${JSON.stringify(line)}\n`);
      });
      socket.on('data', (chunk) => {
        buffer += chunk;
        let i;
        while ((i = buffer.indexOf('\n')) >= 0) {
          answers.push(JSON.parse(buffer.slice(0, i)));
          buffer = buffer.slice(i + 1);
        }
        if (answers.length >= count) {
          clearTimeout(timer);
          socket.destroy();
          resolve(answers);
        }
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
  }
  const ask = async (pipe, message, timeout) => (await exchange(pipe, [message], 1, timeout))[0];

  const quiet = async (fn) => {
    const log = console.log;
    const warn = console.warn;
    console.log = console.warn = () => undefined;
    try {
      return await fn();
    } finally {
      console.log = log;
      console.warn = warn;
    }
  };

  await test('channel: one per user and key; the CLI computes the same one', async () => {
    const cli = require(path.join(__dirname, '..', 'scripts', 'bridge.js'));
    for (const platform of ['win32', 'linux', 'darwin']) {
      assert.equal(cli.bridgePipePath('/p/bridge', platform, '/t'), bridgePipePath('/p/bridge', platform, '/t'), platform);
    }
    assert.match(bridgePipePath('C:\\Users\\a\\bridge', 'win32'), /^\\\\\.\\pipe\\nest-bridge-[0-9a-f]{16}$/);
    assert.equal(bridgePipePath('C:\\X\\bridge', 'win32'), bridgePipePath('c:\\x\\bridge', 'win32'), 'Windows paths ignore case');
    assert.match(bridgePipePath('/home/a/bridge', 'linux', '/tmp'), /^\/tmp\/nest-bridge-[0-9a-f]{16}\.sock$/);
    assert.notEqual(bridgePipePath('/a', 'linux'), bridgePipePath('/b', 'linux'));
  });

  await test('service: on by default; commands go to the renderer and are answered on the channel', async () => {
    const t = service({ handlers: { 'http.requests.list': (args) => ({ total: 1, query: args.query }) } });
    await quiet(() => t.svc.start());
    try {
      assert.equal(t.svc.status().enabled, true);
      assert.equal(t.svc.status().listening, true);
      if (process.platform !== 'win32') assert.equal(fs.statSync(t.pipe).mode & 0o777, 0o600, 'only this user');
      const reply = await ask(t.pipe, { id: 'q1', command: 'http.requests.list', args: { query: 'users' } });
      assert.equal(reply.ok, true);
      assert.equal(reply.id, 'q1');
      assert.deepEqual(reply.data, { total: 1, query: 'users' });
      assert.equal(reply.command, 'http.requests.list');
      assert.deepEqual(t.sent.map((e) => [e.type, e.command]), [['bridge-request', 'http.requests.list']]);
      const activity = t.events.find((e) => e.type === 'bridge-activity');
      assert.equal(activity.activity.command, 'http.requests.list');
      assert.equal(activity.activity.ok, true);
      assert.deepEqual(fs.readdirSync(t.dir), [], 'nothing is written to disk');
      // Several commands on one connection are answered in order.
      const answers = await exchange(t.pipe, [{ id: 'a', command: 'help' }, { id: 'b', command: 'http.requests.list', args: { query: 'x' } }, { id: 'c', command: 'help' }]);
      assert.deepEqual(answers.map((a) => a.id), ['a', 'b', 'c']);
    } finally {
      await quiet(() => t.svc.stop());
    }
    assert.equal(t.svc.status().listening, false);
    await assert.rejects(ask(t.pipe, { command: 'help' }, 1000), 'closed once stopped');
  });

  await test('discovery: /help and a guide for clients that know nothing about Nest', async () => {
    assert.equal(B.normalizeCommand('/help'), 'help');
    assert.equal(B.normalizeCommand(' ? '), 'help');
    assert.equal(B.normalizeCommand('/http.requests.list'), 'http.requests.list');
    const guide = B.bridgeGuide({ enabled: true, scopes: { http: true, database: false, ssh: true } }, '1.2.3');
    assert.match(guide, /`http\.requests\.update`/);
    assert.ok(!guide.includes('`db.tabs.get`'), 'only the commands allowed now');
    assert.match(guide, /Database: off/);
    assert.match(B.bridgeGuide({ enabled: false, scopes: { http: true, database: true, ssh: true } }, '1'), /None: the extension is off/);
    const t = service();
    await quiet(() => t.svc.start());
    try {
      const help = await ask(t.pipe, { command: '/help' });
      assert.equal(help.ok, true);
      assert.equal(help.command, 'help');
      assert.ok(help.data.examples.length > 3);
      assert.ok(help.data.commands.some((c) => c.name === 'ssh.tabs.run'));
    } finally {
      await quiet(() => t.svc.stop());
    }
  });

  await test('service: off, areas off and unknown commands are refused before the renderer', async () => {
    const t = service({ handlers: { 'ssh.tabs.list': () => ({ tabs: [] }) } });
    await quiet(() => t.svc.start());
    try {
      await quiet(() => t.svc.configure({ scopes: { ssh: false } }));
      assert.match((await ask(t.pipe, { command: 'ssh.tabs.list' })).error, /SSH area of the extension is off/);
      assert.match((await ask(t.pipe, { command: 'db.connections.list' })).error, /Unknown command "db.connections.list"/);
      const help = (await ask(t.pipe, { command: 'help' })).data;
      assert.equal(help.version, '9.9.9');
      assert.ok(!help.commands.some((c) => c.name.startsWith('ssh.')), 'help lists only allowed commands');
      await quiet(() => t.svc.configure({ enabled: false }));
      assert.match((await ask(t.pipe, { command: 'help' })).error, /extension is off/);
      assert.equal(t.sent.length, 0, 'the renderer never received a refused command');
      assert.ok(t.events.filter((e) => e.type === 'bridge-status').length >= 2);
    } finally {
      await quiet(() => t.svc.stop());
    }
    // The choice is saved.
    const again = service({ settings: JSON.parse(fs.readFileSync(t.settingsFile, 'utf8')) });
    assert.deepEqual(again.svc.status().scopes, { http: true, database: true, ssh: false, terminal: true });
    assert.equal(again.svc.status().enabled, false);
  });

  await test('service: broken messages, huge messages, slow or missing renderer', async () => {
    const t = service({ handlers: { 'db.tabs.list': () => new Promise(() => undefined) }, replyTimeoutMs: 300 });
    await quiet(() => t.svc.start());
    try {
      assert.match((await ask(t.pipe, '{"command": \n')).error, /not valid JSON/);
      const evil = await ask(t.pipe, { id: '../../escape', command: 'help' });
      assert.equal(evil.ok, true);
      assert.ok(!evil.id.includes('/'), 'ids are made safe');
      assert.match((await ask(t.pipe, { command: 'db.tabs.list' })).error, /did not answer within/);
      const big = await ask(t.pipe, `{"command":"help","pad":"${'x'.repeat(1024 * 1024 + 10)}`);
      assert.match(big.error, /larger than 1 MB/);
    } finally {
      await quiet(() => t.svc.stop());
    }
    const notReady = service({ ready: false });
    await quiet(() => notReady.svc.start());
    try {
      assert.match((await ask(notReady.pipe, { command: 'http.collections.list' })).error, /window is not ready/);
    } finally {
      await quiet(() => notReady.svc.stop());
    }
  });

  await test('service: a reload or closing Nest fails the running commands; a second Nest does not take over', async () => {
    const t = service({ handlers: { 'ssh.tabs.run': () => new Promise(() => undefined) } });
    await quiet(() => t.svc.start());
    try {
      const running = ask(t.pipe, { id: 'run', command: 'ssh.tabs.run', args: { id: 't', command: 'sleep 100' } });
      while (!t.sent.length) await delay(20);
      t.svc.rendererReset();
      assert.match((await running).error, /reloaded/);
      // Another Nest with the same channel leaves the first one alone.
      const second = new BridgeService({ pipePath: t.pipe, settingsFile: path.join(t.dir, 'other.json'), version: '1', sendToRenderer: () => true, notify: () => undefined });
      await quiet(() => second.start());
      assert.equal(second.status().listening, false);
      assert.equal((await ask(t.pipe, { command: 'help' })).data.version, '9.9.9', 'the first Nest still answers');
      await quiet(() => second.stop());
    } finally {
      await quiet(() => t.svc.stop());
    }
    if (process.platform !== 'win32') {
      // A socket file left by a Nest that crashed is replaced.
      fs.writeFileSync(t.pipe, '');
      const next = service();
      const svc = new BridgeService({ pipePath: t.pipe, settingsFile: next.settingsFile, version: '2', sendToRenderer: () => true, notify: () => undefined });
      await quiet(() => svc.start());
      try {
        assert.equal(svc.status().listening, true);
        assert.equal((await ask(t.pipe, { command: 'help' })).data.version, '2');
      } finally {
        await quiet(() => svc.stop());
      }
    }
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
