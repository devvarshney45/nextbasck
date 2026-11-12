'use strict';

const { pool } = require('../db/pool');
const { E } = require('../lib/errors');
const configService = require('./configService');
const scoring = require('./scoring');
const { audit } = require('./audit');

/**
 * Lists all active configuration entries (PRD 12 Module 8).
 */
async function listConfigurations() {
  const { rows } = await pool.query(
    `SELECT key, version, value, note, created_by, created_at
     FROM config
     WHERE is_active = true
     ORDER BY key ASC`
  );
  return rows;
}

/**
 * Gets version history for a specific configuration key.
 */
async function getConfigHistory(key) {
  const { rows } = await pool.query(
    `SELECT key, version, value, is_active, note, created_by, created_at
     FROM config
     WHERE key = $1
     ORDER BY version DESC`,
    [key]
  );
  if (!rows.length) throw E.notFound(`No configuration history found for "${key}".`, 'CONFIG_NOT_FOUND');
  return rows;
}

/**
 * Publishes a new version of a configuration key with schema validation.
 */
async function publishConfig({ key, value, note, actor = 'founder' }) {
  const result = await configService.publish(key, value, { actor, note });
  return result;
}

/**
 * Triggers deterministic recomputation of all published scores across all subjects.
 */
async function triggerRecomputeAll({ actor = 'founder' }) {
  const summary = await scoring.recomputeAll({ actor });
  await audit({
    actor,
    action: 'scoring.recomputed_all',
    entity: 'system:scores',
    before: null,
    after: summary,
  });
  return summary;
}

module.exports = {
  listConfigurations,
  getConfigHistory,
  publishConfig,
  triggerRecomputeAll,
};
