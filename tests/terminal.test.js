/*
 * Local terminal tests (electron/terminal): shells offered per platform, a console's input,
 * output, resize and end through a fake pseudo-terminal, administrator consoles (sudo -i on
 * macOS / Linux, the elevated helper protocol on Windows), and default saved commands per shell.
 * Usage: node terminal.test.js <compiled-dir>
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const compiled = path.resolve(process.argv[2]);
const E = (p) => require(path.join(compiled, 'electron', p));
const { LocalTerminalManager, shellEnv, shellCommand, loadPtySpawner } = E('terminal/LocalTerminalManager.js');
const { spawnElevated } = E('terminal/elevated.js');
const { SshCommandRepository } = E('storage/SshCommandRepository.js');
const { TerminalTabsRepository, MAX_SAVED_SCREEN } = E('storage/TerminalTabsRepository.js');
const L = require(path.join(compiled, 'src/shared/localTerminal.js'));

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 6).join(' | ')]);
  }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nest-terminal-'));
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A fake pseudo-terminal: records what it gets and lets the test print or exit. */
function fakePty(file, args, options) {
  const data = new Set();
  const exit = new Set();
  const pty = {
    file,
    args,
    options,
    written: [],
    sizes: [],
    killed: false,
    onData: (fn) => (data.add(fn), { dispose: () => data.delete(fn) }),
    onExit: (fn) => (exit.add(fn), { dispose: () => exit.delete(fn) }),
    write: (d) => pty.written.push(d),
    resize: (cols, rows) => pty.sizes.push([cols, rows]),
    kill: () => {
      pty.killed = true;
    },
    print: (text) => data.forEach((fn) => fn(text)),
    exit: (exitCode) => exit.forEach((fn) => fn({ exitCode })),
  };
  return pty;
}

function manager(platform, extra = {}) {
  const events = [];
  const ptys = [];
  const m = new LocalTerminalManager((e) => events.push(e), {
    platform,
    env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe', SystemRoot: 'C:\\Windows', SHELL: '/bin/zsh', ELECTRON_RUN_AS_NODE: '1', PATH: '/bin' },
    homeDir: '/home/ana',
    spawn: (file, args, options) => {
      const pty = fakePty(file, args, options);
      ptys.push(pty);
      return pty;
    },
    ...extra,
  });
  return { m, events, ptys };
}

(async () => {
  await test('ids and shells: Command Prompt and PowerShell on Windows, the user shell elsewhere', async () => {
    assert.equal(L.localId('cmd'), 'local:cmd');
    assert.equal(L.localId('powershell', true), 'local:powershell:admin');
    assert.deepEqual(L.parseLocalId('local:cmd:admin'), { shell: 'cmd', admin: true });
    assert.equal(L.parseLocalId('local:evil'), null);
    assert.equal(L.isLocalId('s1'), false);
    assert.equal(L.normalizeShell('PowerShell', 'win32'), 'powershell');
    assert.equal(L.normalizeShell('', 'win32'), 'cmd');
    assert.equal(L.normalizeShell('bash', 'linux'), 'shell');
    assert.equal(L.normalizeShell('cmd', 'darwin'), null, 'no Command Prompt on macOS');

    const win = manager('win32').m.profiles();
    assert.deepEqual(win.map((p) => p.id), ['local:cmd', 'local:cmd:admin', 'local:powershell', 'local:powershell:admin']);
    assert.equal(win[0].command, 'cmd.exe');
    assert.equal(win[3].name, 'PowerShell (Administrator)');
    assert.equal(win[2].command, 'powershell.exe -NoLogo');
    const mac = manager('darwin').m.profiles();
    assert.deepEqual(mac.map((p) => [p.id, p.command]), [['local:shell', 'zsh -l'], ['local:shell:admin', 'sudo -i']]);
    assert.equal(shellCommand('powershell', 'win32', { SystemRoot: 'D:\\Win' }).file, 'D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  });

  await test('console: output, input, resize and a clean end, as ssh-data / ssh-closed events', async () => {
    const { m, events, ptys } = manager('win32');
    const info = await m.open('local:cmd', 'sess1', { cols: 120, rows: 30 });
    assert.deepEqual(info, { sessionId: 'sess1', serverId: 'local:cmd', fingerprint: '', keyType: '', newHostKey: false });
    const [pty] = ptys;
    assert.equal(pty.file, 'C:\\Windows\\system32\\cmd.exe');
    assert.deepEqual([pty.options.cols, pty.options.rows, pty.options.cwd], [120, 30, '/home/ana']);
    assert.equal(pty.options.env.ELECTRON_RUN_AS_NODE, undefined, "Electron's variables are not passed on");
    assert.equal(pty.options.env.PATH, '/bin');
    assert.ok(m.has('sess1'));
    pty.print('C:\\Users\\ana>');
    assert.deepEqual(events.at(-1), { type: 'ssh-data', sessionId: 'sess1', data: 'C:\\Users\\ana>' });
    m.write('sess1', 'dir\r');
    m.resize('sess1', { cols: 100, rows: 40 });
    assert.deepEqual(pty.written, ['dir\r']);
    assert.deepEqual(pty.sizes, [[100, 40]]);
    pty.exit(0);
    assert.deepEqual(events.at(-1), { type: 'ssh-closed', sessionId: 'sess1' });
    assert.equal(m.has('sess1'), false);
    await assert.rejects(m.open('local:shell', 's2', { cols: 80, rows: 24 }), /not a terminal available/);
    await assert.rejects(m.open('local:../x', 's3', { cols: 80, rows: 24 }), /not a terminal available/);
  });

  await test('console: an error exit is reported; closing kills it once', async () => {
    const { m, events, ptys } = manager('linux');
    await m.open('local:shell', 'a', { cols: 80, rows: 24 });
    assert.deepEqual([ptys[0].file, ptys[0].args], ['/bin/zsh', ['-l']]);
    assert.equal(ptys[0].options.env.TERM, 'xterm-256color');
    ptys[0].exit(3);
    assert.match(events.at(-1).reason, /exit code 3/);
    await m.open('local:shell', 'b', { cols: 80, rows: 24 });
    m.close('b');
    assert.equal(ptys[1].killed, true);
    assert.deepEqual(events.at(-1), { type: 'ssh-closed', sessionId: 'b' });
    const count = events.length;
    ptys[1].exit(1);
    assert.equal(events.length, count, 'no second event after closing');
    await m.open('local:shell', 'c', { cols: 80, rows: 24 });
    m.closeAll();
    assert.equal(m.count, 0);
  });

  await test('administrator: sudo -i on macOS / Linux, the elevated helper on Windows', async () => {
    const unix = manager('darwin');
    await unix.m.open('local:shell:admin', 'x', { cols: 80, rows: 24 });
    assert.deepEqual([unix.ptys[0].file, unix.ptys[0].args], ['sudo', ['-i']]);

    const asked = [];
    const remote = fakePty();
    const win = manager('win32', {
      elevate: async (shell, size, cwd) => {
        asked.push([shell, size, cwd]);
        return remote;
      },
    });
    await win.m.open('local:powershell:admin', 'y', { cols: 90, rows: 20 });
    assert.deepEqual(asked, [['powershell', { cols: 90, rows: 20 }, '/home/ana']]);
    assert.equal(win.ptys.length, 0, 'not started without the helper');
    remote.print('PS C:\\Windows\\system32>');
    assert.equal(win.events.at(-1).data, 'PS C:\\Windows\\system32>');

    const refused = manager('win32', { elevate: async () => { throw new Error('Windows did not get permission: the administrator console was cancelled.'); } });
    await assert.rejects(refused.m.open('local:cmd:admin', 'z', { cols: 80, rows: 24 }), /cancelled/);
    assert.equal(refused.m.has('z'), false);
  });

  await test('elevated helper: token handshake, console relay, resize, exit; refuses strangers and other programs', async () => {
    const fake = path.join(tmp(), 'fake-pty.js');
    fs.writeFileSync(
      fake,
      `exports.spawn = (file, args, options) => {
        const data = []; const exit = [];
        process.nextTick(() => data.forEach((fn) => fn('started ' + options.cols + 'x' + options.rows + '\\r\\n')));
        return {
          onData: (fn) => data.push(fn), onExit: (fn) => exit.push(fn),
          write: (d) => { if (d === 'exit\\r') exit.forEach((fn) => fn({ exitCode: 7 })); else data.forEach((fn) => fn('echo:' + d)); },
          resize: (c, r) => data.forEach((fn) => fn('size:' + c + 'x' + r)),
          kill: () => undefined,
        };
      };`,
    );
    const helperPath = path.join(compiled, 'electron', 'terminal', 'elevatedHost.js');
    const launched = [];
    const launch = async (command) => {
      launched.push(command);
      spawn(process.execPath, [command.helperPath, ...command.args], { stdio: 'ignore' });
    };
    const pty = await spawnElevated('cmd', { cols: 100, rows: 30 }, os.tmpdir(), { execPath: process.execPath, helperPath, launch, ptyModule: fake });
    assert.equal(launched[0].args.length, 3, 'pipe, token and (in tests) the pty module');
    assert.match(launched[0].args[1], /^[0-9a-f]{48}$/);
    let output = '';
    let exitCode = null;
    pty.onData((d) => (output += d));
    pty.onExit((e) => (exitCode = e.exitCode));
    for (let i = 0; i < 50 && !output.includes('started'); i++) await delay(20);
    assert.match(output, /started 100x30/);
    pty.write('whoami\r');
    pty.resize(120, 40);
    for (let i = 0; i < 50 && !output.includes('size:'); i++) await delay(20);
    assert.match(output, /echo:whoami/);
    assert.match(output, /size:120x40/);
    pty.write('exit\r');
    for (let i = 0; i < 50 && exitCode === null; i++) await delay(20);
    assert.equal(exitCode, 7);

    // A process with the wrong token is turned away; the real helper still gets in.
    const strangers = async (command) => {
      const net = require('net');
      const s = net.connect(command.args[0], () => s.write(JSON.stringify({ t: 'hello', token: 'nope' }) + '\n'));
      s.on('error', () => undefined);
      await delay(100);
      spawn(process.execPath, [command.helperPath, ...command.args], { stdio: 'ignore' });
    };
    const second = await spawnElevated('powershell', { cols: 80, rows: 24 }, os.tmpdir(), { execPath: process.execPath, helperPath, launch: strangers, ptyModule: fake });
    let text = '';
    second.onData((d) => (text += d));
    for (let i = 0; i < 50 && !text.includes('started'); i++) await delay(20);
    assert.match(text, /started 80x24/);
    second.kill();

    // The helper only starts Command Prompt or PowerShell.
    const odd = await spawnElevated('../../evil', { cols: 80, rows: 24 }, os.tmpdir(), { execPath: process.execPath, helperPath, launch, ptyModule: fake });
    let said = '';
    let ended = false;
    odd.onData((d) => (said += d));
    odd.onExit(() => (ended = true));
    for (let i = 0; i < 50 && !ended; i++) await delay(20);
    assert.match(said, /Unknown console/);
    assert.equal(ended, true);

    // Cancelled prompt, or no answer.
    await assert.rejects(
      spawnElevated('cmd', { cols: 80, rows: 24 }, os.tmpdir(), { execPath: 'x', helperPath, launch: async () => { throw new Error('cancelled by the user'); } }),
      /cancelled/,
    );
    await assert.rejects(
      spawnElevated('cmd', { cols: 80, rows: 24 }, os.tmpdir(), { execPath: 'x', helperPath, launch: async () => undefined, connectTimeoutMs: 200 }),
      /did not start/,
    );
  });

  await test('node-pty missing: a clear message', async () => {
    assert.throws(() => loadPtySpawner('@nest/no-such-pty'), /need the @nest\/no-such-pty package/);
    assert.deepEqual(Object.keys(shellEnv({ A: '1', ELECTRON_X: '2', NEST_PIPE: 'p' }, 'win32')), ['A']);
  });

  await test('saved commands: defaults per shell', async () => {
    const repo = new SshCommandRepository(path.join(tmp(), 'cmds.json'));
    assert.equal(repo.list('local:cmd')[0].command, 'dir /O-S');
    assert.equal(repo.list('local:cmd:admin')[0].command, 'dir /O-S');
    assert.match(repo.list('local:powershell')[0].command, /Sort-Object Length -Descending/);
    assert.equal(repo.list('local:shell')[0].command, 'ls -lhS');
    assert.equal(repo.list('s1')[0].command, 'ls -lhS');
  });

  await test('saved tabs: kept in memory, written after a pause or on flush, cleaned and capped', async () => {
    const file = path.join(tmp(), 'terminal-tabs.json');
    const repo = new TerminalTabsRepository(file, undefined, 50);
    assert.deepEqual(repo.load(), { tabs: [], activeId: null });
    repo.save({
      tabs: [
        { id: 't1', serverId: 'local:cmd', screen: 'C:\\>dir' },
        { id: 't2', serverId: 's1', screen: 'x'.repeat(MAX_SAVED_SCREEN + 10) },
        { id: '', serverId: 's1', screen: 'bad' },
        { serverId: 's1' },
        'junk',
      ],
      activeId: 'nope',
    });
    assert.equal(fs.existsSync(file), false, 'not written at once');
    const state = repo.load();
    assert.deepEqual(state.tabs.map((t) => t.id), ['t1', 't2']);
    assert.equal(state.tabs[1].screen.length, MAX_SAVED_SCREEN, 'the end of a long screen is kept');
    assert.equal(state.activeId, 't1', 'an unknown active tab falls back to the first');
    await delay(120);
    assert.equal(fs.existsSync(file), true);
    const again = new TerminalTabsRepository(file);
    assert.equal(again.load().tabs[0].screen, 'C:\\>dir');
    again.save({ tabs: [], activeId: null });
    again.flush();
    assert.deepEqual(new TerminalTabsRepository(file).load(), { tabs: [], activeId: null });
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
