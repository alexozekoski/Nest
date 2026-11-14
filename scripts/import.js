#!/usr/bin/env node
/**
 * Nest import CLI.
 *
 * Queues JSON (requests, collections and/or database connections) for import by writing
 * it into Nest's inbox folder. A running Nest imports it within a second; otherwise
 * it is imported the next time Nest starts. The format is described in
 * docs/IMPORT_FORMAT.md.
 *
 * Usage:
 *   npm run import -- <file.json> [more.json ...]
 *   npm run import -- --json "{\"url\": \"https://example.com\"}"
 *   type requests.json | npm run import            (Windows)
 *   cat requests.json | npm run import             (macOS / Linux)
 *
 * Options:
 *   --inbox <dir>   Inbox folder to use (default: $NEST_INBOX, else <project>/inbox).
 *   --installed     Use the inbox of the installed app (<userData>/inbox).
 *   -h, --help      Show this help.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const APP_NAME = 'Nest';

function printHelp() {
  const text = fs.readFileSync(__filename, 'utf8');
  const doc = /\/\*\*([\s\S]*?)\*\//.exec(text);
  console.log(doc ? doc[1].replace(/^ \* ?/gm, '').trim() : 'See docs/IMPORT_FORMAT.md');
}

/** userData folder of the installed app (same rules as Electron's app.getPath('userData')). */
function installedInbox() {
  const home = os.homedir();
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), APP_NAME, 'inbox');
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', APP_NAME, 'inbox');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), APP_NAME, 'inbox');
}

function parseArgs(argv) {
  const options = { files: [], json: [], inbox: null, installed: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') options.help = true;
    else if (arg === '--installed') options.installed = true;
    else if (arg === '--inbox') options.inbox = argv[++i];
    else if (arg.startsWith('--inbox=')) options.inbox = arg.slice('--inbox='.length);
    else if (arg === '--json') options.json.push(argv[++i]);
    else if (arg.startsWith('--json=')) options.json.push(arg.slice('--json='.length));
    else options.files.push(arg);
  }
  return options;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data));
    process.stdin.on('error', reject);
  });
}

/** Validates the JSON syntax and writes it atomically (temp file + rename) into the inbox. */
function queue(inbox, text, label) {
  try {
    JSON.parse(text.replace(/^﻿/, ''));
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error.message}`);
  }
  fs.mkdirSync(inbox, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const base = path.basename(label, path.extname(label)).replace(/[^\w.-]+/g, '_') || 'import';
  const target = path.join(inbox, `${stamp}_${base}.json`);
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, text, 'utf8');
  fs.renameSync(temp, target);
  return target;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const inbox = path.resolve(
    options.inbox || (options.installed ? installedInbox() : process.env.NEST_INBOX || path.join(__dirname, '..', 'inbox')),
  );

  const payloads = [];
  for (const file of options.files) payloads.push({ label: file, text: fs.readFileSync(path.resolve(file), 'utf8') });
  options.json.forEach((text, i) => payloads.push({ label: `cli-json-${i + 1}`, text }));
  if (!payloads.length && !process.stdin.isTTY) payloads.push({ label: 'stdin', text: await readStdin() });

  if (!payloads.length) {
    printHelp();
    process.exitCode = 1;
    return;
  }

  for (const { label, text } of payloads) {
    const target = queue(inbox, text, label);
    console.log(`Queued ${label} -> ${target}`);
  }
  console.log('Nest imports it right away if it is running, otherwise on its next start.');
  console.log(`Results: ${path.join(inbox, 'processed')} (imported) or ${path.join(inbox, 'failed')} (with .error.txt).`);
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
