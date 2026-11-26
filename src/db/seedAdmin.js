'use strict';

const crypto = require('node:crypto');
const { pool, tx } = require('./pool');
const env = require('../config/env');

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 100_000, 64, 'sha512').toString('hex');
}

function verifyPassword(password, salt, expectedHash) {
  const hash = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Apply explicitly configured credentials at startup without deleting other staff accounts.
async function syncAdminPassword() {
  if (process.env.ADMIN_PASSWORD === undefined) return;
  const { ADMIN_EMAIL: email, ADMIN_PASSWORD: password, ADMIN_NAME: name, ADMIN_ROLE: role } = env;
  await tx(async (client) => {
    const salt = crypto.randomBytes(16).toString('hex');
    const passwordHash = hashPassword(password, salt);
    await client.query(
      `INSERT INTO admin_users (email, password_hash, salt, name, role)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING`,
      [email, passwordHash, salt, name, role]
    );
    const { rows: [user] } = await client.query(
      'SELECT id, salt, password_hash FROM admin_users WHERE email = $1 FOR UPDATE', [email]
    );
    if (verifyPassword(password, user.salt, user.password_hash)) return;

    await client.query(
      'UPDATE admin_users SET password_hash = $1, salt = $2, updated_at = now() WHERE id = $3',
      [passwordHash, salt, user.id]
    );
    await client.query(
      'UPDATE admin_sessions SET revoked_at = now() WHERE admin_user_id = $1 AND revoked_at IS NULL',
      [user.id]
    );
  });
}

/**
 * Seeds or updates the single admin user configured via environment variables.
 * Removes any legacy or stale admin accounts so only the env-configured admin exists.
 */
async function seedAdmin(client = pool) {
  const adminEmail = (env.ADMIN_EMAIL || 'admin@nextmillion.test').trim().toLowerCase();
  const adminPassword = env.ADMIN_PASSWORD || 'AdminPass123!';
  const adminName = env.ADMIN_NAME || 'admin';
  const adminRole = env.ADMIN_ROLE || 'admin';

  const salt = crypto.randomBytes(16).toString('hex');
  const pwdHash = hashPassword(adminPassword, salt);

  // Clean up any old or different admin accounts so only the single configured admin is kept
  await client.query('DELETE FROM admin_users WHERE email <> $1', [adminEmail]);

  const { rows } = await client.query(
    `INSERT INTO admin_users (email, password_hash, salt, name, role, is_active)
     VALUES ($1, $2, $3, $4, $5, true)
     ON CONFLICT (email) DO UPDATE SET
       name = EXCLUDED.name,
       role = EXCLUDED.role,
       password_hash = EXCLUDED.password_hash,
       salt = EXCLUDED.salt,
       is_active = true,
       updated_at = now()
     RETURNING id, email, name, role`,
    [adminEmail, pwdHash, salt, adminName, adminRole]
  );

  return rows;
}

module.exports = {
  seedAdmin,
  syncAdminPassword,
  hashPassword,
  verifyPassword,
};
