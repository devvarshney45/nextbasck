'use strict';

const { pool } = require('./pool');
const defaults = require('./defaults');
const config = require('../services/configService');

/** Insert any config key that has no active version. Never touches keys that already exist. */
async function seedConfig() {
  const inserted = [];
  for (const [key, value] of Object.entries(defaults)) {
    const { rowCount } = await pool.query('SELECT 1 FROM config WHERE key=$1 AND is_active', [key]);
    if (rowCount) continue;
    await config.publish(key, value, { actor: 'seed', note: 'initial default' });
    inserted.push(key);
  }
  return inserted;
}

module.exports = { seedConfig };
