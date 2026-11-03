'use strict';

/** Report lifecycle (spec 7.1). Every change is validated against the allowed graph, timestamped and logged. */

const { E } = require('../lib/errors');

const ALLOWED = {
  requested: ['verified', 'closed'],
  verified: ['awaiting_payment', 'in_research', 'closed'],
  awaiting_payment: ['in_research', 'verified', 'closed'], // -> verified only via an admin free-report exception
  in_research: ['in_review', 'closed'],
  in_review: ['ready', 'in_research', 'closed'],
  ready: ['delivered', 'closed'],
  delivered: ['closed'],
  closed: [],
};

const LABELS = {
  requested: 'Requested',
  verified: 'Verified',
  awaiting_payment: 'Awaiting payment',
  in_research: 'In research',
  in_review: 'In review',
  ready: 'Ready',
  delivered: 'Delivered',
  closed: 'Closed',
};

async function transition(client, requestId, to, { actor = 'system', note = null } = {}) {
  const cur = (await client.query('SELECT status FROM report_requests WHERE id=$1 FOR UPDATE', [requestId])).rows[0];
  if (!cur) throw E.notFound('Request not found.', 'REQUEST_NOT_FOUND');
  if (!ALLOWED[cur.status].includes(to)) throw E.conflict(`A request cannot move from "${cur.status}" to "${to}".`, 'BAD_TRANSITION');
  await client.query('UPDATE report_requests SET status=$2, updated_at=now() WHERE id=$1', [requestId, to]);
  await client.query('INSERT INTO report_status_log (request_id, from_status, to_status, actor, note) VALUES ($1,$2,$3,$4,$5)', [requestId, cur.status, to, actor, note]);
  return { from: cur.status, to };
}

module.exports = { transition, ALLOWED, LABELS };
