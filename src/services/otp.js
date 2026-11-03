'use strict';

/**
 * One-time code verification (spec 6.2 steps 2-3).
 * - 6 digits from a CSPRNG, stored only as an HMAC (never in clear text), never returned by the API.
 * - Expiry, a per-code attempt cap, a resend cooldown and a per-phone send cap (stops SMS/WhatsApp bombing).
 * - Failed attempts are written outside the caller's transaction so a rollback cannot reset the counter.
 */

const crypto = require('crypto');
const { pool } = require('../db/pool');
const env = require('../config/env');
const config = require('./configService');
const notifications = require('./notifications');
const { E } = require('../lib/errors');

const hash = (phone, code) => crypto.createHmac('sha256', env.OTP_SECRET).update(`${phone}:${code}`).digest('hex');

const safeEqual = (a, b) => {
  const ba = Buffer.from(a, 'hex');
  const bb = Buffer.from(b, 'hex');
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
};

/** Create and send a new code. Invalidates any earlier open code for this request. */
async function issue({ phone, requestId, userId, channel = 'whatsapp' }) {
  const rules = await config.get('request_rules');

  const recent = await pool.query(
    `SELECT count(*)::int AS sends, max(created_at) AS last_at FROM otp_challenges
     WHERE phone=$1 AND created_at > now() - make_interval(mins => $2)`,
    [phone, rules.otp_window_minutes]
  );
  const { sends, last_at: lastAt } = recent.rows[0];
  if (lastAt) {
    const waitMs = rules.otp_resend_cooldown_seconds * 1000 - (Date.now() - new Date(lastAt).getTime());
    if (waitMs > 0) throw E.tooMany(`Please wait ${Math.ceil(waitMs / 1000)} seconds before asking for another code.`, 'OTP_COOLDOWN', { retry_after_seconds: Math.ceil(waitMs / 1000) });
  }
  if (sends >= rules.otp_max_sends_per_window) {
    throw E.tooMany('Too many codes requested for this number. Please try again later.', 'OTP_SEND_LIMIT');
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  await pool.query('UPDATE otp_challenges SET consumed_at = now() WHERE request_id = $1 AND consumed_at IS NULL', [requestId]);
  const ins = await pool.query(
    `INSERT INTO otp_challenges (phone, request_id, channel, code_hash, expires_at)
     VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5)) RETURNING id`,
    [phone, requestId, channel, hash(phone, code), rules.otp_ttl_seconds]
  );

  try {
    await notifications.sendOn(channel, { userId, to: phone, template: 'otp', vars: { code, minutes: Math.round(rules.otp_ttl_seconds / 60) } });
  } catch (_) {
    await pool.query('UPDATE otp_challenges SET consumed_at = now() WHERE id = $1', [ins.rows[0].id]);
    throw E.unavailable('We could not send the verification code. Please try again in a moment.', 'OTP_SEND_FAILED');
  }
  return { channel, expires_in_seconds: rules.otp_ttl_seconds, resend_after_seconds: rules.otp_resend_cooldown_seconds };
}

/**
 * Check a submitted code. Returns the challenge id on success (caller consumes it inside its own
 * transaction with consume()). Throws a clear error on every failure path.
 */
async function check({ requestId, phone, code }) {
  const rules = await config.get('request_rules');
  const { rows } = await pool.query(
    `SELECT id, code_hash, expires_at, attempts, consumed_at FROM otp_challenges
     WHERE request_id=$1 AND phone=$2 ORDER BY created_at DESC LIMIT 1`,
    [requestId, phone]
  );
  const ch = rows[0];
  if (!ch || ch.consumed_at) throw E.badRequest('This code is no longer valid. Please request a new one.', 'OTP_NOT_ACTIVE');
  if (new Date(ch.expires_at) < new Date()) throw E.badRequest('This code has expired. Please request a new one.', 'OTP_EXPIRED');
  if (ch.attempts >= rules.otp_max_attempts) throw E.tooMany('Too many wrong attempts. Please request a new code.', 'OTP_LOCKED');

  if (!safeEqual(ch.code_hash, hash(phone, code))) {
    const upd = await pool.query('UPDATE otp_challenges SET attempts = attempts + 1 WHERE id=$1 RETURNING attempts', [ch.id]);
    const left = rules.otp_max_attempts - upd.rows[0].attempts;
    if (left <= 0) {
      await pool.query('UPDATE otp_challenges SET consumed_at = now() WHERE id=$1', [ch.id]);
      throw E.tooMany('Too many wrong attempts. Please request a new code.', 'OTP_LOCKED');
    }
    throw E.badRequest(`That code is not correct. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`, 'OTP_INCORRECT', { attempts_left: left });
  }
  return ch.id;
}

/** Mark a checked code as used. Returns false if someone else used it first (double submit). */
async function consume(client, challengeId) {
  const r = await client.query('UPDATE otp_challenges SET consumed_at = now() WHERE id=$1 AND consumed_at IS NULL RETURNING id', [challengeId]);
  return r.rowCount === 1;
}

module.exports = { issue, check, consume };
