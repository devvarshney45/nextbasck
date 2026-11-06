'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function getJsFiles(dir) {
  let files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== '.git') {
      files = files.concat(getJsFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      files.push(fullPath);
    }
  }
  return files;
}

const rootFiles = ['index.js'];
const allFiles = [...rootFiles, ...getJsFiles('src'), ...getJsFiles('test')];

console.log(`Checking syntax for ${allFiles.length} JavaScript files...`);

for (const file of allFiles) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    console.error(`Syntax error in ${file}:\n${err.stderr?.toString() || err.message}`);
    process.exit(1);
  }
}

console.log('Syntax check passed cleanly on all files.');

