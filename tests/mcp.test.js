/*
 * Claude extension tests: the MCP server (electron/mcp/server.ts) over real stdio against a fake
 * Nest listening on a local channel, the `.mcpb` file (electron/mcp/ClaudeConnector.ts, zip.ts) run
 * from its extracted content, and the clean-up of the older config-file entry.
 * Usage: node mcp.test.js <compiled-dir>
 */
const { spawn } = require('child_process');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert/strict');

const compiled = path.resolve(process.argv[2]);
const zlib = require('zlib');
const { buildClaudeExtension, claudeConfigPaths, extensionManifest, removeLegacyConfigEntries } = require(path.join(compiled, 'electron/mcp/ClaudeConnector.js'));
const SERVER = path.join(compiled, 'electron/mcp/server.js');
const { bridgePipePath } = require(path.join(compiled, 'electron/bridge/pipe.js'));

/** Reads a ZIP (central directory) into { name: Buffer }. */
function unzip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let pos = buffer.readUInt32LE(end + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    const method = buffer.readUInt16LE(pos + 10);
    const size = buffer.readUInt32LE(pos + 20);
    const nameLength = buffer.readUInt16LE(pos + 28);
    const extra = buffer.readUInt16LE(pos + 30);
    const comment = buffer.readUInt16LE(pos + 32);
    const offset = buffer.readUInt32LE(pos + 42);
    const name = buffer.toString('utf8', pos + 46, pos + 46 + nameLength);
    const dataStart = offset + 30 + buffer.readUInt16LE(offset + 26) + buffer.readUInt16LE(offset + 28);
    const raw = buffer.subarray(dataStart, dataStart + size);
    files[name] = method === 8 ? zlib.inflateRawSync(raw) : raw;
    pos += 46 + nameLength + extra + comment;
  }
  return files;
}

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(['PASS', name]);
  } catch (error) {
    results.push(['FAIL', name, error.message.split('\n').slice(0, 6).join(' | ')]);
  }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nest-mcp-'));
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

let pipes = 0;
/** A new channel path, unique to this run (named pipe on Windows, Unix socket elsewhere). */
const newPipe = () => bridgePipePath(path.join(tmp(), `p${++pipes}`));

/** A fake running Nest: answers every command on `pipe` with `answer(command, args)`. */
async function fakeNest(pipe, answer) {
  const seen = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const request = JSON.parse(buffer.slice(0, i));
        buffer = buffer.slice(i + 1);
        seen.push(request);
        let reply;
        try {
          reply = { id: request.id, command: request.command, ok: true, data: answer(request.command, request.args) };
        } catch (error) {
          reply = { id: request.id, command: request.command, ok: false, error: error.message };
        }
        socket.write(`${JSON.stringify(reply)}\n`);
      }
    });
    socket.on('error', () => undefined);
  });
  await new Promise((resolve) => server.listen(pipe, resolve));
  return { seen, stop: () => new Promise((resolve) => server.close(resolve)) };
}

/** Starts the MCP server and returns a function that sends a JSON-RPC request and awaits the reply. */
function startServer(pipe, script = SERVER) {
  const child = spawn(process.execPath, [script], { env: { ...process.env, NEST_PIPE: pipe }, stdio: ['pipe', 'pipe', 'pipe'] });
  const waiting = new Map();
  let buffer = '';
  const stdoutLines = [];
  child.stdout.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      stdoutLines.push(line);
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
    }
  });
  let next = 1;
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      const id = next++;
      const timer = setTimeout(() => reject(new Error(`no reply to ${method}`)), 10000);
      waiting.set(id, (message) => {
        clearTimeout(timer);
        resolve(message);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  const notify = (method, params) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  return { child, request, notify, stdoutLines, stop: () => child.kill() };
}

(async () => {
  await test('MCP server: initialize, tools/list and tools/call over the local channel', async () => {
    const pipe = newPipe();
    const nest = await fakeNest(pipe, (command, args) => {
      if (command === 'ssh.tabs.read') return { text: `screen of ${args.id}`, lineCount: 1 };
      if (command === 'http.requests.delete') throw new Error('No request with id "x".');
      return { command };
    });
    const server = startServer(pipe);
    try {
      const init = await server.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      assert.equal(init.result.protocolVersion, '2025-03-26');
      assert.equal(init.result.serverInfo.name, 'nest');
      assert.deepEqual(init.result.capabilities, { tools: {} });
      server.notify('notifications/initialized', {});
      const list = await server.request('tools/list', {});
      const names = list.result.tools.map((t) => t.name);
      assert.ok(names.includes('nest_ssh_tabs_read') && names.includes('nest_http_requests_update') && names.includes('nest_help'));
      assert.ok(!names.some((n) => /connections_(list|get|update|delete)/.test(n)), 'no tool reads or changes saved connections');
      const read = list.result.tools.find((t) => t.name === 'nest_ssh_tabs_read');
      assert.deepEqual(read.inputSchema.required, ['id']);
      const call = await server.request('tools/call', { name: 'nest_ssh_tabs_read', arguments: { id: 'tab1', lines: 10 } });
      assert.equal(call.result.isError, undefined);
      assert.deepEqual(JSON.parse(call.result.content[0].text), { text: 'screen of tab1', lineCount: 1 });
      assert.deepEqual(nest.seen.at(-1), { id: nest.seen.at(-1).id, command: 'ssh.tabs.read', args: { id: 'tab1', lines: 10 } });
      const failed = await server.request('tools/call', { name: 'nest_http_requests_delete', arguments: { id: 'x' } });
      assert.equal(failed.result.isError, true);
      assert.match(failed.result.content[0].text, /No request with id/);
      const unknown = await server.request('tools/call', { name: 'nest_db_query', arguments: {} });
      assert.equal(unknown.error.code, -32602);
      assert.equal((await server.request('nope/method', {})).error.code, -32601);
      assert.deepEqual((await server.request('ping', {})).result, {});
      assert.ok(server.stdoutLines.every((line) => JSON.parse(line).jsonrpc === '2.0'), 'stdout only carries JSON-RPC');
    } finally {
      server.stop();
      await nest.stop();
    }
  });

  await test('MCP server: clear errors when Nest is closed or the extension is off', async () => {
    const off = newPipe();
    const nest = await fakeNest(off, () => {
      throw new Error('The Nest extension is off. Turn it on in Nest with the "Extension" button in the top bar.');
    });
    try {
      for (const [pipe, pattern] of [[newPipe(), /not running/], [off, /extension is off/]]) {
        const server = startServer(pipe);
        try {
          const reply = await server.request('tools/call', { name: 'nest_help', arguments: {} });
          assert.equal(reply.result.isError, true);
          assert.match(reply.result.content[0].text, pattern);
        } finally {
          server.stop();
        }
      }
    } finally {
      await nest.stop();
    }
  });

  await test('.mcpb extension: manifest, files, and the extracted server works on its own', async () => {
    const icon = path.join(tmp(), 'icon.png');
    fs.writeFileSync(icon, Buffer.from('89504e470d0a1a0a', 'hex'));
    const pipe = newPipe();
    const zip = buildClaudeExtension({ compiledDir: compiled, pipePath: pipe, version: '1.2.3', iconPath: icon });
    const files = unzip(zip);
    assert.deepEqual(Object.keys(files).sort(), ['electron/mcp/server.js', 'icon.png', 'manifest.json', 'src/shared/bridge.js', 'src/shared/defaults.js', 'src/shared/url.js']);
    const manifest = JSON.parse(files['manifest.json']);
    assert.equal(manifest.manifest_version, '0.3');
    assert.equal(manifest.name, 'nest');
    assert.equal(manifest.version, '1.2.3');
    assert.equal(manifest.icon, 'icon.png');
    assert.deepEqual(manifest.server.mcp_config, { command: 'node', args: ['${__dirname}/electron/mcp/server.js'], env: { NEST_PIPE: pipe } });
    assert.deepEqual(manifest.compatibility.platforms, ['win32', 'darwin', 'linux']);
    assert.ok(manifest.tools.some((t) => t.name === 'nest_ssh_tabs_run'));
    assert.equal(extensionManifest({ pipePath: 'p', version: '1' }, false).icon, undefined);

    // Extract it like Claude does and run the server from there.
    const extracted = tmp();
    for (const [name, data] of Object.entries(files)) {
      fs.mkdirSync(path.join(extracted, path.dirname(name)), { recursive: true });
      fs.writeFileSync(path.join(extracted, name), data);
    }
    const nest = await fakeNest(pipe, () => ({ tabs: [] }));
    const server = startServer(pipe, path.join(extracted, 'electron/mcp/server.js'));
    try {
      const reply = await server.request('tools/call', { name: 'nest_ssh_tabs_list', arguments: {} });
      assert.deepEqual(JSON.parse(reply.result.content[0].text), { tabs: [] });
    } finally {
      server.stop();
      await nest.stop();
    }
  });

  await test('config paths on each OS (MSIX package on Windows) and clean-up of the old entry', async () => {
    assert.deepEqual(claudeConfigPaths('darwin', {}, '/Users/ana'), ['/Users/ana/Library/Application Support/Claude/claude_desktop_config.json']);
    assert.deepEqual(claudeConfigPaths('linux', { XDG_CONFIG_HOME: '/cfg' }, '/home/ana'), ['/cfg/Claude/claude_desktop_config.json']);
    assert.deepEqual(claudeConfigPaths('win32', { APPDATA: 'C:\\R', LOCALAPPDATA: 'C:\\nowhere' }, 'C:\\Users\\ana'), ['C:\\R\\Claude\\claude_desktop_config.json']);
    const dir = tmp();
    const ours = path.join(dir, 'a.json');
    const notOurs = path.join(dir, 'b.json');
    const broken = path.join(dir, 'c.json');
    fs.writeFileSync(ours, JSON.stringify({ mcpServers: { nest: { command: 'x', env: { NEST_BRIDGE: '/b' } }, other: { command: 'o' } }, theme: 'dark' }));
    fs.writeFileSync(notOurs, JSON.stringify({ mcpServers: { nest: { command: 'someone else' } } }));
    fs.writeFileSync(broken, '{ broken');
    assert.deepEqual(removeLegacyConfigEntries([ours, notOurs, broken, path.join(dir, 'missing.json')]), [ours]);
    assert.deepEqual(JSON.parse(fs.readFileSync(ours, 'utf8')), { mcpServers: { other: { command: 'o' } }, theme: 'dark' });
    assert.equal(JSON.parse(fs.readFileSync(notOurs, 'utf8')).mcpServers.nest.command, 'someone else');
    assert.equal(fs.readFileSync(broken, 'utf8'), '{ broken');
  });

  for (const [status, name, detail] of results) console.log(`${status}  ${name}${detail ? `\n      -> ${detail}` : ''}`);
  const failed = results.filter((r) => r[0] === 'FAIL').length;
  console.log(`\n${results.length - failed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
})();
