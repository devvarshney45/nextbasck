'use strict';

const { pool } = require('../db/pool');

async function audit({ actor, action, entity, before = null, after = null }, client = pool) {
  await client.query(
    'INSERT INTO audit_log (actor, action, entity, before, after) VALUES ($1,$2,$3,$4,$5)',
    [actor, action, entity, before === null ? null : JSON.stringify(before), after === null ? null : JSON.stringify(after)]
  );
}

module.exports = { audit };
