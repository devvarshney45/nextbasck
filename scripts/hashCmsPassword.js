'use strict';

const { randomBytes, scryptSync } = require('node:crypto');
const { readFileSync } = require('node:fs');

const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
if (password.length < 12 || password.length > 256) {
  console.error('Choose a CMS password between 12 and 256 characters.');
  process.exitCode = 1;
} else {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  console.log(salt.toString('hex') + ':' + hash.toString('hex'));
}
