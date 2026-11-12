'use strict';

const crypto = require('node:crypto');
const { pool } = require('./pool');

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 100_000, 64, 'sha512').toString('hex');
}

function verifyPassword(password, salt, expectedHash) {
  const hash = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const DEFAULT_ADMINS = [
  {
    email: 'founder@nextmillion.test',
    password: 'FounderPass123!',
    name: 'Founder & CEO',
    role: 'founder',
  },
  {
    email: 'analyst@nextmillion.test',
    password: 'AnalystPass123!',
    name: 'Lead Research Analyst',
    role: 'analyst',
  },
  {
    email: 'reviewer@nextmillion.test',
    password: 'ReviewerPass123!',
    name: 'Senior Reviewer',
    role: 'analyst',
  },
  {
    email: 'editor@nextmillion.test',
    password: 'EditorPass123!',
    name: 'Managing Editor',
    role: 'editor',
  },
  {
    email: 'support@nextmillion.test',
    password: 'SupportPass123!',
    name: 'Customer Support Lead',
    role: 'support',
  },
];

async function seedAdmin(admins = DEFAULT_ADMINS, client = pool) {
  const seeded = [];
  for (const adm of admins) {
    const salt = crypto.randomBytes(16).toString('hex');
    const pwdHash = hashPassword(adm.password, salt);

    const { rows } = await client.query(
      `INSERT INTO admin_users (email, password_hash, salt, name, role, is_active)
       VALUES (lower($1), $2, $3, $4, $5, true)
       ON CONFLICT (email) DO UPDATE SET
         name = EXCLUDED.name,
         role = EXCLUDED.role,
         password_hash = EXCLUDED.password_hash,
         salt = EXCLUDED.salt,
         is_active = true,
         updated_at = now()
       RETURNING id, email, name, role`,
      [adm.email, pwdHash, salt, adm.name, adm.role]
    );
    seeded.push(rows[0]);
  }
  return seeded;
}

module.exports = {
  seedAdmin,
  hashPassword,
  verifyPassword,
  DEFAULT_ADMINS,
};
