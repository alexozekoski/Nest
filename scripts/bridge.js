#!/usr/bin/env node
/**
 * Nest extension CLI: sends one command to a running Nest over its local channel (named pipe on
 * Windows, Unix socket on macOS / Linux) and prints the answer (JSON). Run it on the same computer
 * as Nest.
 *
 * Usage:
 *   npm run bridge -- help             (or /help; with no command, also lists what the app allows now)
 *   npm run bridge -- http.requests.list "{\"query\": \"users\"}"
 *   npm run bridge -- ssh.tabs.run "{\"id\": \"<tab id>\", \"command\": \"ls -lhS\"}"
 *   node scripts/bridge.js db.tabs.list
 *
 * Options:
 *   --pipe <path>    Channel to use (default: $NEST_PIPE, else the development Nest of this project).
 *   --installed      Talk to the installed app instead of the development one.
 *   --timeout <s>    Seconds to wait for the answer (default 70).
 *   -h, --help       Show this help.
 *
 * Exit code 0 when the command succeeded, 1 when Nest answered with an error, 2 when there
 * was no answer. See docs/BRIDGE.md for the commands.
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const APP_NAME = 'Nest';

function printHelp() {
  const text = fs.readFileSync(__filename, 'utf8');
  const doc = /\/\*\*([\s\S]*?)\*\//.exec(text);
  console.log(doc ? doc[1].replace(/^ \* ?/gm, '').trim() : 'See docs/BRIDGE.md');
}

/** Channel key of the installed app: <userData>/bridge (same rules as app.getPath('userData')). */
function installedKey() {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_NAME, 'bridge');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_NAME, 'bridge');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_NAME, 'bridge');
}

/** Same as bridgePipePath in electron/bridge/pipe.ts (tests check that they match). */
function bridgePipePath(key, platform = process.platform, tmpDir = os.tmpdir()) {
  let user = '';
  try {
    user = os.userInfo().username;
  } catch {
    /* no user name */
  }
  const normalized = platform === 'win32' ? path.resolve(key).toLowerCase() : path.resolve(key);
  const hash = crypto.createHash('sha256').update(`${user}\n${normalized}`).digest('hex').slice(0, 16);
  return platform === 'win32' ? `\\\\.\\pipe\\nest-bridge-${hash}` : path.join(tmpDir, `nest-bridge-${hash}.sock`);
}

/** Sends one command and resolves with the answer object, or rejects with a readable error. */
function send(pipe, message, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipe);
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`No answer from Nest within ${Math.round(timeoutMs / 1000)} s.`));
    }, timeoutMs);
    socket.setEncoding('utf8');
    socket.once('connect', () => socket.write(`${JSON.stringify(message)}\n`));
    socket.on('data', (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      clearTimeout(timer);
      socket.destroy();
      try {
        resolve(JSON.parse(buffer.slice(0, newline)));
      } catch {
        reject(new Error('Nest sent an answer that is not valid JSON.'));
      }
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(new Error(['ENOENT', 'ECONNREFUSED'].includes(error.code) ? 'Nest is not running (or its extension channel is not open).' : error.message));
    });
  });
}

async function main() {
  const argv = process.argv.slice(2);
  let pipe = process.env.NEST_PIPE || bridgePipePath(path.join(__dirname, '..', 'bridge'));
  let timeoutSeconds = 70;
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') return printHelp();
    if (arg === '--installed') pipe = bridgePipePath(installedKey());
    else if (arg === '--pipe') pipe = argv[++i] || pipe;
    else if (arg === '--timeout') timeoutSeconds = Number(argv[++i]) || timeoutSeconds;
    else positional.push(arg);
  }
  let [command, rawArgs] = positional;
  if (!command) {
    printHelp();
    console.log('\nCommands available now (from the app):\n');
    command = 'help';
  }
  // "/help", "?" and a leading slash work too.
  command = command.replace(/^\/+/, '') || 'help';
  if (command === '?') command = 'help';

  let args = {};
  if (rawArgs) {
    try {
      args = JSON.parse(rawArgs);
    } catch (error) {
      console.error(`The arguments are not valid JSON: ${error.message}`);
      process.exitCode = 2;
      return;
    }
  }

  const id = `cli-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  let reply;
  try {
    reply = await send(pipe, { id, command, args }, timeoutSeconds * 1000);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  console.log(JSON.stringify(reply.ok ? reply.data : { error: reply.error }, null, 2));
  process.exitCode = reply.ok ? 0 : 1;
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 2;
  });
}

module.exports = { bridgePipePath };
