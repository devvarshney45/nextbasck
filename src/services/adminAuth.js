'use strict';

const crypto = require('node:crypto');
const { pool, tx } = require('../db/pool');
const env = require('../config/env');
const { E } = require('../lib/errors');
const { verifyPassword } = require('../db/seedAdmin');
const { audit } = require('./audit');

const hashToken = (t) => crypto.createHmac('sha256', env.OTP_SECRET).update(t).digest('hex');
async function login({ email, password }) {
  const cleanEmail = email.trim().toLowerCase();
  let { rows } = await pool.query(
    `SELECT id, email, password_hash, salt, name, role, is_active
     FROM admin_users WHERE email = $1`,
    [cleanEmail]
  );
  let user = rows[0];

  // Auto-seed admin user from environment variables if table is empty or matches env config
  if (!user && cleanEmail === (env.ADMIN_EMAIL || '').trim().toLowerCase()) {
    const { seedAdmin } = require('../db/seedAdmin');
    const seeded = await seedAdmin();
    user = seeded[0];
  }

  if (!user || !user.is_active || !verifyPassword(password, user.salt, user.password_hash)) {
    throw E.unauthorized('Invalid email or password.', 'ADMIN_AUTH_FAILED');
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const session = await tx(async (client) => {
    const { rows: [created] } = await client.query(
      `INSERT INTO admin_sessions (admin_user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '24 hours')
       RETURNING id, expires_at`,
      [user.id, hashToken(token)]
    );

    await audit({
      actor: user.email,
      action: 'admin.login',
      entity: `admin_user:${user.id}`,
      before: null,
      after: { role: user.role, session_id: created.id },
    }, client);

    return created;
  });

  return {
    token,
    token_type: 'Bearer',
    expires_at: session.expires_at,
    expires_in_seconds: 86400,
    user: { id: user.id, email: user.email, name: user.name, role: user.role },
  };
}

/**
 * Validates an active bearer token and retrieves admin user and permissions.
 */
async function authenticateToken(token) {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const { rows } = await pool.query(
    `SELECT u.id, u.email, u.name, u.role, u.is_active, s.id AS session_id
     FROM admin_sessions s
     JOIN admin_users u ON u.id = s.admin_user_id
     WHERE s.token_hash = $1
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND u.is_active = true`,
    [tokenHash]
  );
  return rows[0] || null;
}

/**
 * Revokes current admin session (logout).
 */
async function logout(sessionId, actor = 'admin') {
  await pool.query('UPDATE admin_sessions SET revoked_at = now() WHERE id = $1', [sessionId]);
  await audit({
    actor,
    action: 'admin.logout',
    entity: `admin_session:${sessionId}`,
    before: { active: true },
    after: { active: false },
  });
}

module.exports = {
  login,
  authenticateToken,
  logout,
  hashToken,
};
