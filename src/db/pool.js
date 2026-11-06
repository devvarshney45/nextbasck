'use strict';

const { Pool, types } = require('pg');
const env = require('../config/env');

// numeric -> number, bigint -> number, date -> 'YYYY-MM-DD' string (no timezone shifts)
types.setTypeParser(1700, (v) => (v === null ? null : parseFloat(v)));
types.setTypeParser(20, (v) => (v === null ? null : parseInt(v, 10)));
types.setTypeParser(1082, (v) => v);

const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DB_POOL_MAX,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  statement_timeout: 15_000,
  query_timeout: 20_000,
  application_name: 'nextmillion-realty-api',
});
pool.on('error', (err) => {
  if (!env.isTest) console.error('[postgres] idle client error', err.message);
});

const query = (text, params) => pool.query(text, params);

/** Run fn inside a transaction. fn receives a client. Rolls back on throw. */
async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (_) {
      /* ignore */
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { pool, query, tx };
