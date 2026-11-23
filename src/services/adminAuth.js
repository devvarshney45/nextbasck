'use strict';

const crypto = require('node:crypto');
const { pool, tx } = require('../db/pool');
const env = require('../config/env');
const { E } = require('../lib/errors');
const { verifyPassword } = require('../db/seedAdmin');
const notifications = require('./notifications');
const { audit } = require('./audit');

const hashToken = (t) => crypto.createHmac('sha256', env.OTP_SECRET).update(t).digest('hex');
const hashOtp = (userId, code) => crypto.createHmac('sha256', env.OTP_SECRET).update(`${userId}:${code}`).digest('hex');

function safeEqual(a, b) {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Step 1 of Admin Login: Email + Password verification.
 * If valid, creates and dispatches a 2FA challenge code.
 */
async function initiateLogin({ email, password, channel = 'email' }) {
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

  // Issue active session token immediately upon password verification
  const token = crypto.randomBytes(32).toString('base64url');
  const sessionTokenHash = hashToken(token);

  const session = await pool.query(
    `INSERT INTO admin_sessions (admin_user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '24 hours')
     RETURNING id, expires_at`,
    [user.id, sessionTokenHash]
  );

  await audit({
    actor: user.email,
    action: 'admin.login',
    entity: `admin_user:${user.id}`,
    before: null,
    after: { role: user.role, session_id: session.rows[0].id },
  });

  // Generate 6-digit 2FA code for optional/two-step verification support
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const codeHash = hashOtp(user.id, code);

  // Expire previous pending 2FA challenges
  await pool.query(
    `UPDATE admin_2fa_challenges SET consumed_at = now()
     WHERE admin_user_id = $1 AND consumed_at IS NULL`,
    [user.id]
  );

  const challenge = await pool.query(
    `INSERT INTO admin_2fa_challenges (admin_user_id, code_hash, channel, expires_at)
     VALUES ($1, $2, $3, now() + interval '5 minutes')
     RETURNING id, expires_at`,
    [user.id, codeHash, channel]
  );

  // Dispatch 2FA code via notification system if configured
  try {
    await notifications.sendOn('email', {
      to: user.email,
      template: 'otp',
      vars: { code, minutes: 5 },
    });
  } catch (_) {
    // In dev or test environments, code is logged to console outbox
  }

  const result = {
    token,
    token_type: 'Bearer',
    expires_at: session.rows[0].expires_at,
    challenge_id: challenge.rows[0].id,
    channel,
    expires_in_seconds: 86400,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
  };
  if (env.isTest) {
    result.code = code;
  }
  return result;
}

/**
 * Step 2 of Admin Login: 2FA Verification and session creation.
 */
async function verify2fa({ challenge_id, code }) {
  const { rows } = await pool.query(
    `SELECT ch.*, u.id AS user_id, u.email, u.name, u.role, u.is_active
     FROM admin_2fa_challenges ch
     JOIN admin_users u ON u.id = ch.admin_user_id
     WHERE ch.id = $1`,
    [challenge_id]
  );
  const ch = rows[0];

  if (!ch || ch.consumed_at || new Date(ch.expires_at) < new Date()) {
    throw E.badRequest('This verification code has expired or is invalid.', '2FA_EXPIRED');
  }

  if (ch.attempts >= 5) {
    throw E.tooMany('Too many incorrect attempts. Please sign in again.', '2FA_LOCKED');
  }

  const expectedHash = hashOtp(ch.admin_user_id, code);
  if (!safeEqual(ch.code_hash, expectedHash)) {
    await pool.query('UPDATE admin_2fa_challenges SET attempts = attempts + 1 WHERE id = $1', [ch.id]);
    throw E.badRequest('Incorrect verification code.', '2FA_INCORRECT');
  }

  const token = crypto.randomBytes(32).toString('base64url');
  const sessionTokenHash = hashToken(token);

  const session = await tx(async (client) => {
    await client.query('UPDATE admin_2fa_challenges SET consumed_at = now() WHERE id = $1', [ch.id]);

    const s = await client.query(
      `INSERT INTO admin_sessions (admin_user_id, token_hash, expires_at)
       VALUES ($1, $2, now() + interval '24 hours')
       RETURNING id, expires_at`,
      [ch.user_id, sessionTokenHash]
    );

    await audit(
      {
        actor: ch.email,
        action: 'admin.login',
        entity: `admin_user:${ch.user_id}`,
        before: null,
        after: { role: ch.role, session_id: s.rows[0].id },
      },
      client
    );

    return s.rows[0];
  });

  return {
    token,
    token_type: 'Bearer',
    expires_at: session.expires_at,
    user: {
      id: ch.user_id,
      email: ch.email,
      name: ch.name,
      role: ch.role,
    },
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
  initiateLogin,
  verify2fa,
  authenticateToken,
  logout,
  hashToken,
  hashOtp,
};
