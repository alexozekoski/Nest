#!/usr/bin/env node
/**
 * Switches the app logo to one of the designs in build/logo-options/.
 * Usage: npm run logo -- <option>      e.g. npm run logo -- braces
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const optionsDir = path.join(root, 'build', 'logo-options');
const options = fs.readdirSync(optionsDir).filter((name) => fs.existsSync(path.join(optionsDir, name, 'icon.svg')));
const choice = process.argv[2];

if (!choice || !options.includes(choice)) {
  console.error(`Usage: npm run logo -- <option>\nOptions: ${options.join(', ')}`);
  process.exit(1);
}

const from = (file) => path.join(optionsDir, choice, file);
const copies = [
  [from('icon.svg'), path.join(root, 'build', 'icon.svg')],
  [from('icon.png'), path.join(root, 'build', 'icon.png')],
  [from('icon.ico'), path.join(root, 'build', 'icon.ico')],
  [from('icon.svg'), path.join(root, 'src', 'assets', 'logo.svg')],
];
for (const [source, target] of copies) fs.copyFileSync(source, target);
console.log(`Logo set to "${choice}". Restart "npm run dev" or rebuild the installers to see it.`);
