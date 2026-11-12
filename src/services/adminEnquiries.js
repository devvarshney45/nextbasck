'use strict';

const { pool } = require('../db/pool');
const { E } = require('../lib/errors');
const { audit } = require('./audit');

/**
 * General enquiries queue (PRD 12 Module 7):
 * magazine copies, general questions, builder corrections.
 * Excludes developer audit enquiries.
 */
async function listGeneralEnquiries({ kind, status, page = 1, page_size = 20 }) {
  const where = ["e.kind <> 'developer_audit'"];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (kind) where.push(`e.kind = ${add(kind)}`);
  if (status) where.push(`e.status = ${add(status)}`);

  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT e.*, count(*) OVER() AS total_count
     FROM enquiries e
     WHERE ${where.join(' AND ')}
     ORDER BY e.created_at DESC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

/**
 * Developer Audit Enquiries queue (PRD 6.14, 12, 15):
 * Segregated queue walled off completely from the ratings team (analysts).
 */
async function listDeveloperAuditEnquiries({ status, page = 1, page_size = 20, actorRole = 'founder' }) {
  if (actorRole === 'analyst') {
    throw E.forbidden(
      'Access denied. Per the Independence Policy (PRD 6.14 & 12), Developer Audit enquiries are strictly segregated from the ratings team.',
      'INDEPENDENCE_WALL_VIOLATION'
    );
  }

  const where = ["e.kind = 'developer_audit'"];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (status) where.push(`e.status = ${add(status)}`);

  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT e.*, count(*) OVER() AS total_count
     FROM enquiries e
     WHERE ${where.join(' AND ')}
     ORDER BY e.created_at DESC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

/**
 * Updates status, assignment or notes for an enquiry.
 */
async function updateEnquiryStatus({ id, status, notes = null, assigned_to = null, actor = 'admin', actorRole = 'founder' }) {
  const curRes = await pool.query('SELECT * FROM enquiries WHERE id = $1', [id]);
  const cur = curRes.rows[0];
  if (!cur) throw E.notFound('Enquiry not found.', 'ENQUIRY_NOT_FOUND');

  if (cur.kind === 'developer_audit' && actorRole === 'analyst') {
    throw E.forbidden('Ratings analysts cannot view or modify Developer Audit enquiries.', 'INDEPENDENCE_WALL_VIOLATION');
  }

  const { rows } = await pool.query(
    `UPDATE enquiries SET
       status = COALESCE($2, status),
       notes = CASE WHEN $3::boolean THEN $4 ELSE notes END,
       assigned_to = CASE WHEN $5::boolean THEN $6 ELSE assigned_to END,
       updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      id,
      status || null,
      Object.hasOwn({ notes }, 'notes') && notes !== null,
      notes,
      Object.hasOwn({ assigned_to }, 'assigned_to') && assigned_to !== null,
      assigned_to,
    ]
  );

  await audit({
    actor,
    action: 'enquiry.updated',
    entity: `enquiry:${id}`,
    before: { status: cur.status },
    after: { status: rows[0].status, notes: rows[0].notes, assigned_to: rows[0].assigned_to },
  });

  return rows[0];
}

module.exports = {
  listGeneralEnquiries,
  listDeveloperAuditEnquiries,
  updateEnquiryStatus,
};
