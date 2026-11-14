/*
 * SSH tests: session manager (with a scripted fake of the `ssh2` package), host key checking,
 * encrypted server / history storage and shell prompt parsing.
 * Usage: node ssh.test.js <compiled-dir> [project-dir]
 */
const Module = require('module');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { Duplex, PassThrough } = require('stream');
const assert = require('assert/strict');

const [compiled, project] = process.argv.slice(2).map((p) => path.resolve(p));
if (project) {
  process.env.NODE_PATH = path.join(project, 'node_modules');
  Module._initPaths();
}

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
const { SshManager, loadSsh2, describeError } = E('ssh/SshManager.js');
const { KnownHosts, fingerprintOf, keyTypeOf } = E('ssh/KnownHosts.js');
const { SshServerRepository, normalizeServer } = E('storage/SshServerRepository.js');
const { SshHistoryRepository, MAX_HISTORY } = E('storage/SshHistoryRepository.js');
const { createSafeStorageCipher } = E('storage/StoreCipher.js');
const { commandFromLine, looksLikePrompt } = require(path.join(compiled, 'src/shared/shellHistory.js'));

/* ------------------------------------------------------------------ Fake ssh2 */

/** Host key in SSH wire format: string type, string key. */
function wireKey(type, seed) {
  const t = Buffer.from(type);
  const k = crypto.createHash('sha256').update(seed).digest();
  const out = Buffer.alloc(8 + t.length + k.length);
  out.writeUInt32BE(t.length, 0);
  t.copy(out, 4);
  out.writeUInt32BE(k.length, 4 + t.length);
  k.copy(out, 8 + t.length);
  return out;
}
const KEY_A = wireKey('ssh-ed25519', 'a');
const KEY_B = wireKey('ssh-ed25519', 'b');
const PRIVATE_KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjE=\n-----END OPENSSH PRIVATE KEY-----\n';
const ENCRYPTED_KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nENCRYPTED\n-----END OPENSSH PRIVATE KEY-----\n';

/**
 * Minimal stand-in for ssh2's Client. `scenario` scripts the server:
 * hostKey, auth(config, client) => boolean, connectError, banner, hang, onShell(channel, client), onInput(channel, text).
 */
function fakeSsh2(scenario) {
  const instances = [];
  class Channel extends Duplex {
    constructor() {
      super();
      this.stderr = new PassThrough();
      this.windows = [];
    }
    _read() {}
    _write(chunk, _enc, done) {
      scenario.onInput?.(this, chunk.toString());
      done();
    }
    setWindow(rows, cols) {
      this.windows.push({ rows, cols });
    }
    close() {
      this.emit('close');
    }
  }
  class Client extends EventEmitter {
    connect(config) {
      this.config = config;
      instances.push(this);
      if (config.privateKey && /ENCRYPTED/.test(config.privateKey) && !config.passphrase) {
        throw new Error('Encrypted private OpenSSH key detected, but no passphrase given');
      }
      setImmediate(() => {
        if (scenario.connectError) {
          this.emit('error', Object.assign(new Error(scenario.connectError.message || 'connect failed'), scenario.connectError));
          this.emit('close');
          return;
        }
        if (scenario.hang) return;
        if (!config.hostVerifier(scenario.hostKey)) {
          this.emit('error', Object.assign(new Error('Host denied (verification failed)'), { level: 'client-socket' }));
          this.emit('close');
          return;
        }
        if (scenario.banner) this.emit('banner', scenario.banner);
        if (!scenario.auth(config, this)) {
          this.emit('error', Object.assign(new Error('All configured authentication methods failed'), { level: 'client-authentication' }));
          this.emit('close');
          return;
        }
        this.emit('ready');
      });
      return this;
    }
    setNoDelay(value) {
      (this.noDelay = this.noDelay || []).push(value);
      return this;
    }
    shell(window, callback) {
      this.window = window;
      const channel = new Channel();
      this.channel = channel;
      setImmediate(() => {
        callback(undefined, channel);
        scenario.onShell?.(channel, this);
      });
      return this;
    }
    end() {
      if (!this.ended) {
        this.ended = true;
        setImmediate(() => {
          this.emit('end');
          this.emit('close');
        });
      }
      return this;
    }
  }
  const utils = {
    parseKey(data, passphrase) {
      if (!/BEGIN OPENSSH PRIVATE KEY/.test(data)) return new Error('Unsupported key format');
      if (/ENCRYPTED/.test(data)) {
        if (!passphrase) return new Error('Encrypted private OpenSSH key detected, but no passphrase given');
        if (passphrase !== 'right') return new Error('Failed to decrypt private key - bad passphrase?');
      }
      return { type: 'ssh-ed25519', comment: 'me@laptop' };
    },
  };
  return { Client, utils, instances };
}

/* ------------------------------------------------------------------ Harness */

const results = [];
async function test(name, fn) {
  try {
    await Promise.race([fn(), new Promise((_, reject) => setTimeout(() => reject(new Error('timed out')), 4000))]);
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 4).join(' | ')]);
  }
}
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const cipher = createSafeStorageCipher();

function setup(scenario, serverOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-ssh-'));
  const servers = new SshServerRepository(path.join(dir, 'ssh-servers.json'), cipher);
  const known = new KnownHosts(path.join(dir, 'ssh-known-hosts.json'), cipher);
  const events = [];
  const fake = fakeSsh2(scenario);
  const manager = new SshManager(servers, known, (e) => events.push(e), () => fake);
  const server = servers.save({ id: '', name: 'Box', host: 'Box.Local', port: 22, username: 'ana', auth: 'password', password: 'pw', createdAt: '', updatedAt: '', ...serverOverrides });
  const output = (sessionId) => events.filter((e) => e.type === 'ssh-data' && e.sessionId === sessionId).map((e) => e.data).join('');
  return { dir, servers, known, events, fake, manager, server, output };
}

const SHELL = {
  hostKey: KEY_A,
  auth: (config) => config.password === 'pw' || config.privateKey === PRIVATE_KEY || (config.privateKey === ENCRYPTED_KEY && config.passphrase === 'right'),
  banner: 'Welcome to Box\n',
  onShell: (channel) => channel.push('ana@box:~$ '),
  onInput: (channel, text) => channel.push(text === '\r' ? '\r\ndone\r\nana@box:~$ ' : text),
};

(async () => {
  await test('connect: banner, prompt, typing, resize and disconnect', async () => {
    const { manager, server, known, fake, events, output } = setup(SHELL);
    const info = await manager.connect(server.id, 's1', { cols: 100, rows: 30 });
    assert.equal(info.sessionId, 's1');
    assert.equal(info.newHostKey, true);
    assert.equal(info.keyType, 'ssh-ed25519');
    assert.match(info.fingerprint, /^SHA256:[A-Za-z0-9+/]{43}$/);
    assert.equal(known.get('box.local', 22).fingerprint, info.fingerprint, 'host key saved (host is case-insensitive)');
    assert.deepEqual(fake.instances[0].window, { term: 'xterm-256color', cols: 100, rows: 30, width: 0, height: 0 });
    assert.equal(fake.instances[0].config.tryKeyboard, true);
    assert.ok(fake.instances[0].noDelay.length >= 1 && fake.instances[0].noDelay.every((v) => v === true), "Nagle's algorithm disabled for interactive typing");
    await tick();
    manager.write('s1', 'ls');
    manager.write('s1', '\r');
    await tick();
    assert.equal(output('s1'), 'Welcome to Box\r\nana@box:~$ ls\r\ndone\r\nana@box:~$ ');
    manager.resize('s1', { cols: 120, rows: 40 });
    manager.resize('s1', { cols: -5, rows: 'x' });
    assert.deepEqual(fake.instances[0].channel.windows, [{ rows: 40, cols: 120 }, { rows: 24, cols: 1 }]);
    manager.disconnect('s1');
    await tick();
    assert.deepEqual(events.at(-1), { type: 'ssh-closed', sessionId: 's1' });
    assert.equal(manager.size, 0);
    manager.write('s1', 'ignored after close');
  });

  await test('output chunks of one tick are sent as one event; split UTF-8 is decoded', async () => {
    const { manager, server, events, output } = setup({
      ...SHELL,
      banner: undefined,
      onShell: (channel) => {
        channel.push('a');
        channel.push('b');
        channel.push(Buffer.from([0xc3]));
        setTimeout(() => channel.push(Buffer.from([0xa7, 0x21])), 2);
      },
    });
    await manager.connect(server.id, 's1', { cols: 80, rows: 24 });
    await tick(20);
    assert.equal(output('s1'), 'abç!');
    assert.equal(events.filter((e) => e.type === 'ssh-data').length, 2);
  });

  await test('changed host key is refused until it is forgotten', async () => {
    const ctx = setup(SHELL);
    const first = await ctx.manager.connect(ctx.server.id, 's1', { cols: 80, rows: 24 });
    ctx.manager.disconnect('s1');
    await tick();
    const changed = fakeSsh2({ ...SHELL, hostKey: KEY_B });
    const manager = new SshManager(ctx.servers, ctx.known, () => {}, () => changed);
    await assert.rejects(manager.connect(ctx.server.id, 's2', { cols: 80, rows: 24 }), (error) => {
      assert.match(error.message, /host key of Box\.Local:22 has changed/);
      assert.ok(error.message.includes(first.fingerprint) && error.message.includes(fingerprintOf(KEY_B)));
      return true;
    });
    assert.equal(manager.size, 0);
    assert.equal(ctx.known.get('box.local', 22).fingerprint, first.fingerprint, 'saved key unchanged');
    assert.equal(manager.forgetHostKey(ctx.server), true);
    assert.equal(manager.forgetHostKey(ctx.server), false);
    const again = await manager.connect(ctx.server.id, 's3', { cols: 80, rows: 24 });
    assert.equal(again.newHostKey, true);
    assert.equal(again.fingerprint, fingerprintOf(KEY_B));
    manager.disconnectAll();
  });

  await test('test(): logs in and out without saving the host key', async () => {
    const { manager, server, known } = setup(SHELL);
    const message = await manager.test(server);
    assert.match(message, /^Logged in to Box\.Local:22 as ana\. Host key ssh-ed25519 SHA256:.+ \(not seen before\)\.$/);
    assert.equal(known.get('box.local', 22), undefined);
    assert.equal(manager.size, 0);
  });

  await test('authentication and network errors are explained', async () => {
    const wrong = setup(SHELL, { password: 'nope' });
    await assert.rejects(wrong.manager.connect(wrong.server.id, 's1', { cols: 80, rows: 24 }), /Authentication failed for ana@Box\.Local: the server rejected the password/);
    assert.equal(wrong.manager.size, 0);
    for (const [code, pattern] of [
      ['ECONNREFUSED', /Connection refused by Box\.Local:22/],
      ['ENOTFOUND', /Host "Box\.Local" was not found/],
      ['ETIMEDOUT', /Timed out connecting to Box\.Local:22/],
      ['EHOSTUNREACH', /unreachable/],
    ]) {
      const ctx = setup({ ...SHELL, connectError: { code, message: `connect ${code}` } });
      await assert.rejects(ctx.manager.connect(ctx.server.id, 's1', { cols: 80, rows: 24 }), pattern);
    }
    assert.match(describeError(Object.assign(new Error('x'), { level: 'client-authentication' }), { host: 'h', port: 2, username: 'u', auth: 'key' }), /rejected the private key/);
  });

  await test('keyboard-interactive prompts are answered with the password', async () => {
    let answers;
    const ctx = setup({
      ...SHELL,
      auth: (_config, client) => {
        client.emit('keyboard-interactive', '', '', '', [{ prompt: 'Password: ', echo: false }], (a) => (answers = a));
        return answers?.[0] === 'pw';
      },
    });
    await ctx.manager.connect(ctx.server.id, 's1', { cols: 80, rows: 24 });
    assert.deepEqual(answers, ['pw']);
    ctx.manager.disconnectAll();
  });

  await test('private keys: valid, encrypted, wrong passphrase, public key', async () => {
    const ctx = setup(SHELL, { auth: 'key', privateKey: PRIVATE_KEY, password: 'ignored' });
    assert.equal(ctx.server.password, undefined, 'password dropped for key auth');
    await ctx.manager.connect(ctx.server.id, 's1', { cols: 80, rows: 24 });
    assert.equal(ctx.fake.instances[0].config.privateKey, PRIVATE_KEY);
    assert.equal(ctx.fake.instances[0].config.password, undefined);
    ctx.manager.disconnectAll();

    assert.deepEqual(ctx.manager.checkKey(PRIVATE_KEY), { type: 'ssh-ed25519', comment: 'me@laptop' });
    assert.throws(() => ctx.manager.checkKey(ENCRYPTED_KEY), /protected by a passphrase/);
    assert.throws(() => ctx.manager.checkKey(ENCRYPTED_KEY, 'bad'), /Wrong passphrase/);
    assert.deepEqual(ctx.manager.checkKey(ENCRYPTED_KEY, 'right').type, 'ssh-ed25519');
    assert.throws(() => ctx.manager.checkKey('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI me@pc'), /public key/);
    assert.throws(() => ctx.manager.checkKey('hello'), /Unrecognized private key/);
    assert.throws(() => ctx.manager.checkKey('   '), /Paste a private key/);

    const enc = setup(SHELL, { auth: 'key', privateKey: ENCRYPTED_KEY, passphrase: 'right' });
    await enc.manager.connect(enc.server.id, 's1', { cols: 80, rows: 24 });
    assert.equal(enc.fake.instances[0].config.passphrase, 'right');
    enc.manager.disconnectAll();

    const noPass = setup(SHELL, { auth: 'key', privateKey: ENCRYPTED_KEY });
    await assert.rejects(noPass.manager.connect(noPass.server.id, 's1', { cols: 80, rows: 24 }), /passphrase/);
    assert.equal(noPass.manager.size, 0);
  });

  await test('disconnecting while still connecting does not hang', async () => {
    const ctx = setup({ ...SHELL, hang: true });
    const pending = ctx.manager.connect(ctx.server.id, 's1', { cols: 80, rows: 24 });
    await tick();
    ctx.manager.disconnect('s1');
    await assert.rejects(pending, /closed before logging in/);
    assert.equal(ctx.manager.size, 0);
  });

  await test('a dropped connection ends the session with a reason', async () => {
    const ctx = setup({
      ...SHELL,
      onShell: (channel, client) =>
        setTimeout(() => {
          client.emit('error', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }));
          client.emit('close');
        }, 2),
    });
    await ctx.manager.connect(ctx.server.id, 's1', { cols: 80, rows: 24 });
    await tick(20);
    const closed = ctx.events.filter((e) => e.type === 'ssh-closed');
    assert.equal(closed.length, 1);
    assert.match(closed[0].reason, /connection to Box\.Local:22 was reset/);
  });

  await test('session ids, unknown servers, missing host and per-server disconnect', async () => {
    const ctx = setup(SHELL);
    await ctx.manager.connect(ctx.server.id, 'a', { cols: 80, rows: 24 });
    await assert.rejects(ctx.manager.connect(ctx.server.id, 'a', { cols: 80, rows: 24 }), /duplicate session id/);
    await assert.rejects(ctx.manager.connect(ctx.server.id, '', { cols: 80, rows: 24 }), /Invalid/);
    await assert.rejects(ctx.manager.connect('nope', 'b', { cols: 80, rows: 24 }), /no longer exists/);
    await ctx.manager.connect(ctx.server.id, 'c', { cols: 80, rows: 24 });
    assert.equal(ctx.manager.size, 2);
    ctx.manager.disconnectServer(ctx.server.id);
    await tick();
    assert.equal(ctx.manager.size, 0);
    const noHost = ctx.servers.save({ ...ctx.server, id: '', host: '  ' });
    await assert.rejects(ctx.manager.connect(noHost.id, 'd', { cols: 80, rows: 24 }), /Enter the server host/);
  });

  await test('servers are stored encrypted and normalized', async () => {
    const { servers, dir } = setup(SHELL);
    const key = servers.save({ id: '', name: ' Key box ', host: 'h', port: '2222', username: ' root ', auth: 'key', privateKey: `${PRIVATE_KEY}\r\n\r\n`, privateKeyFile: 'C:\\keys\\id', passphrase: 'pp', password: 'x' });
    assert.equal(key.name, 'Key box');
    assert.equal(key.port, 2222);
    assert.equal(key.username, 'root');
    assert.equal(key.privateKey, PRIVATE_KEY);
    assert.equal(key.privateKeyFile, 'C:\\keys\\id');
    const pw = servers.save({ ...key, auth: 'password', password: 'secret-pw' });
    assert.equal(pw.privateKey, undefined);
    assert.equal(pw.passphrase, undefined);
    assert.equal(pw.privateKeyFile, undefined);
    assert.equal(pw.createdAt, key.createdAt, 'creation date kept on update');
    const raw = fs.readFileSync(path.join(dir, 'ssh-servers.json'), 'utf8');
    for (const secret of ['secret-pw', 'BEGIN OPENSSH', 'Key box', 'C:\\keys']) assert.ok(!raw.includes(secret), secret);
    assert.throws(() => normalizeServer({ host: 'h', port: 0.5 }), /Port must be/);
    assert.throws(() => normalizeServer({ host: 'h', auth: 'key', privateKey: 'x'.repeat(70000) }), /too large/);
    assert.equal(normalizeServer({ host: '', username: '' }).name, 'Untitled server');
  });

  await test('command history: dedupe, ignorespace, limit, clear; encrypted on disk', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-history-'));
    const file = path.join(dir, 'ssh-history.json');
    const history = new SshHistoryRepository(file, cipher, 60_000);
    history.add('s', 'ls -la');
    history.add('s', 'mysql -pSuperSecret');
    history.add('s', 'ls -la   ');
    history.add('s', ' hidden command');
    history.add('s', 'multi\nline');
    history.add('s', '');
    assert.deepEqual(history.list('s'), ['mysql -pSuperSecret', 'ls -la']);
    assert.deepEqual(history.list('other'), []);
    history.flush();
    assert.ok(!fs.readFileSync(file, 'utf8').includes('SuperSecret'));
    assert.deepEqual(new SshHistoryRepository(file, cipher).list('s'), ['mysql -pSuperSecret', 'ls -la']);
    assert.deepEqual(history.clear('s', 'ls -la'), ['mysql -pSuperSecret']);
    for (let i = 0; i < MAX_HISTORY + 20; i++) history.add('s', `echo ${i}`);
    const list = history.list('s');
    assert.equal(list.length, MAX_HISTORY);
    assert.equal(list.at(-1), `echo ${MAX_HISTORY + 19}`);
    assert.deepEqual(history.clear('s'), []);
    history.flush();
    assert.deepEqual(new SshHistoryRepository(file, cipher).list('s'), []);
  });

  await test('command history is saved shortly after a change, not on every Enter', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nest-history-'));
    const file = path.join(dir, 'ssh-history.json');
    const history = new SshHistoryRepository(file, cipher, 30);
    history.add('s', 'uptime');
    history.add('s', 'df -h');
    assert.equal(fs.existsSync(file), false, 'nothing written synchronously');
    assert.deepEqual(history.list('s'), ['uptime', 'df -h']);
    await tick(80);
    assert.deepEqual(new SshHistoryRepository(file, cipher).list('s'), ['uptime', 'df -h']);
    const mtime = fs.statSync(file).mtimeMs;
    history.flush();
    assert.equal(fs.statSync(file).mtimeMs, mtime, 'flush without changes does not rewrite');
    const list = history.list('s');
    list.push('mutated');
    assert.deepEqual(history.list('s'), ['uptime', 'df -h'], 'callers get copies');
  });

  await test('host key fingerprints are OpenSSH style', async () => {
    const expected = `SHA256:${crypto.createHash('sha256').update(KEY_A).digest('base64').replace(/=+$/, '')}`;
    assert.equal(fingerprintOf(KEY_A), expected);
    assert.equal(keyTypeOf(KEY_A), 'ssh-ed25519');
    assert.equal(keyTypeOf(Buffer.from([0, 0])), 'unknown');
    assert.equal(keyTypeOf(Buffer.from([0, 0, 0, 200, 1, 2])), 'unknown');
  });

  await test('commands are recognized after shell prompts only', async () => {
    assert.equal(commandFromLine('ana@box:~$ ', 'ana@box:~$ ls -la   '), 'ls -la');
    assert.equal(commandFromLine('root@box:/etc# ', 'root@box:/etc# systemctl restart nginx'), 'systemctl restart nginx');
    assert.equal(commandFromLine('box% ', 'box% git status'), 'git status');
    assert.equal(commandFromLine('~/app ❯ ', '~/app ❯ npm test'), 'npm test');
    assert.equal(commandFromLine('mysql> ', 'mysql> select 1;'), 'select 1;');
    assert.equal(commandFromLine('ana@box:~$ ', 'ana@box:~$ '), null, 'empty command');
    assert.equal(commandFromLine('ana@box:~$ ', 'ana@box:~$  secret'), null, 'leading space');
    assert.equal(commandFromLine('Name: ', 'Name: John'), null, 'not a shell prompt');
    assert.equal(commandFromLine('[sudo] password for ana: ', '[sudo] password for ana:'), null);
    assert.equal(commandFromLine('ana@box:~$ ', 'something else'), null, 'line replaced');
    assert.equal(commandFromLine('', 'ls'), null);
    assert.equal(looksLikePrompt('C:\\> '), true);
  });

  await test('the ssh2 package is loaded lazily with a helpful message when missing', async () => {
    let installed = true;
    try {
      require.resolve('ssh2');
    } catch {
      installed = false;
    }
    if (installed) assert.equal(typeof loadSsh2().Client, 'function');
    else assert.throws(() => loadSsh2(), /needs the "ssh2" package.*npm install/);
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
