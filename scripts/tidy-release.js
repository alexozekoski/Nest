#!/usr/bin/env node
/*
 * Runs after electron-builder: leaves only the installers in release/ and prints where they are.
 *
 * electron-builder also writes the unpacked app (win-unpacked/, mac/, linux-unpacked/...), update
 * metadata (*.blockmap, latest*.yml) and debug files. Nest does not publish updates, so these are
 * removed to make the installer easy to find.
 */
const fs = require('node:fs');
const path = require('node:path');

const releaseDir = path.join(__dirname, '..', 'release');
const INSTALLER = /\.(exe|dmg|AppImage|deb|rpm|zip|pkg|snap)$/i;

if (!fs.existsSync(releaseDir)) process.exit(0);

const installers = [];
for (const name of fs.readdirSync(releaseDir)) {
  const full = path.join(releaseDir, name);
  if (fs.statSync(full).isFile() && INSTALLER.test(name)) {
    installers.push(full);
    continue;
  }
  fs.rmSync(full, { recursive: true, force: true });
}

if (installers.length) {
  console.log(`\nInstaller${installers.length > 1 ? 's' : ''}:`);
  for (const file of installers) console.log(`  ${file}`);
  console.log('');
}
