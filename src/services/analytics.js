'use strict';

const { pool } = require('../db/pool');

/** Fire and forget. Analytics must never break a request. Never pass personal data in props. */
function track(name, props = {}) {
  pool.query('INSERT INTO analytics_events (name, props) VALUES ($1,$2)', [name, JSON.stringify(props)]).catch(() => {});
}

module.exports = { track };
