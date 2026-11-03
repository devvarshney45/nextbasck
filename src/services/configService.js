'use strict';

/**
 * Versioned configuration (spec section 8 "Config", sections 6.6 / 9).
 * Score weights, grade bands, prices and rules live here, never in code.
 * Every change creates a new version and an audit log entry.
 */

const { z } = require('zod');
const { pool, tx } = require('../db/pool');
const { audit } = require('./audit');
const { E } = require('../lib/errors');

const LAYERS = ['builder', 'price', 'rera', 'market', 'investment', 'digital'];

const validators = {
  score_weights: z.object({
    version_label: z.string().min(1),
    provisional: z.boolean(),
    weights: z.object(Object.fromEntries(LAYERS.map((l) => [l, z.number().positive()]))).strict(),
  }),
  grade_bands: z.object({
    bands: z
      .array(
        z.object({
          grade: z.string().min(1).max(3),
          min: z.number().min(0).max(100),
          label: z.string(),
          meaning: z.string(),
        })
      )
      .min(2)
      .refine((b) => b.some((x) => x.min === 0), { message: 'One band must start at 0' })
      .refine((b) => new Set(b.map((x) => x.min)).size === b.length, { message: 'Band minimums must be unique' }),
  }),
  prices: z.object({
    currency: z.literal('INR'),
    lite_first_paise: z.literal(0),
    lite_extra_paise: z.number().int().min(0),
    full_paise: z.number().int().min(0),
    note: z.string().optional(),
  }),
  request_rules: z.object({
    otp_ttl_seconds: z.number().int().min(60).max(900),
    otp_max_attempts: z.number().int().min(1).max(10),
    otp_resend_cooldown_seconds: z.number().int().min(0).max(600),
    otp_max_sends_per_window: z.number().int().min(1).max(20),
    otp_window_minutes: z.number().int().min(1).max(1440),
    duplicate_window_hours: z.number().int().min(1).max(720),
    max_requests_per_phone_per_day: z.number().int().min(1).max(50),
  }),
};

const CACHE_TTL_MS = 15_000;
const cache = new Map();

function invalidate(key) {
  if (key) cache.delete(key);
  else cache.clear();
}

async function getVersioned(key, client = pool) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now() && client === pool) return hit.row;
  const { rows } = await client.query('SELECT key, version, value, created_at FROM config WHERE key = $1 AND is_active', [key]);
  if (!rows.length) throw E.unavailable(`Configuration "${key}" has not been set up.`, 'CONFIG_MISSING');
  if (client === pool) cache.set(key, { row: rows[0], expires: Date.now() + CACHE_TTL_MS });
  return rows[0];
}

/** Active value for a key. */
async function get(key, client = pool) {
  return (await getVersioned(key, client)).value;
}

/** Active value plus its version number (stored with every computed score). */
async function getWithVersion(key, client = pool) {
  const r = await getVersioned(key, client);
  return { value: r.value, version: r.version };
}

/**
 * Publish a new version of a config key. The old version stays in the table
 * (so any published number can be reproduced) but stops being active.
 */
async function publish(key, value, { actor, note } = {}) {
  if (!actor) throw E.badRequest('actor is required to change configuration', 'ACTOR_REQUIRED');
  const schema = validators[key];
  if (schema) {
    const r = schema.safeParse(value);
    if (!r.success) throw E.badRequest(`Invalid value for config "${key}"`, 'CONFIG_INVALID', r.error.issues);
  }
  const out = await tx(async (client) => {
    const cur = await client.query('SELECT version, value FROM config WHERE key=$1 AND is_active FOR UPDATE', [key]);
    const next = cur.rows.length ? cur.rows[0].version + 1 : (await client.query('SELECT COALESCE(MAX(version),0)+1 AS v FROM config WHERE key=$1', [key])).rows[0].v;
    if (cur.rows.length) await client.query('UPDATE config SET is_active=false WHERE key=$1 AND is_active', [key]);
    await client.query('INSERT INTO config (key, version, value, is_active, note, created_by) VALUES ($1,$2,$3,true,$4,$5)', [
      key,
      next,
      JSON.stringify(value),
      note || null,
      actor,
    ]);
    await audit(
      { actor, action: 'config.publish', entity: `config:${key}`, before: cur.rows[0] ? { version: cur.rows[0].version, value: cur.rows[0].value } : null, after: { version: next, value } },
      client
    );
    return { key, version: next };
  });
  invalidate(key);
  return out;
}

module.exports = { LAYERS, get, getWithVersion, publish, invalidate, validators };
