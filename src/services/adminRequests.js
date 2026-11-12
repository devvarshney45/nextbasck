'use strict';

const { pool, tx } = require('../db/pool');
const { E } = require('../lib/errors');
const lifecycle = require('./lifecycle');
const reportRequests = require('./reportRequests');
const { audit } = require('./audit');

/**
 * Filterable, paginated request queue for the admin console (PRD 12 Module 1).
 */
async function listRequests({
  status,
  type,
  free_flag,
  assigned_analyst,
  search,
  date_from,
  date_to,
  page = 1,
  page_size = 20,
}) {
  const where = [];
  const params = [];
  const add = (val) => {
    params.push(val);
    return `$${params.length}`;
  };

  if (status) {
    where.push(`rr.status = ${add(status)}`);
  }
  if (type) {
    where.push(`rr.type = ${add(type)}`);
  }
  if (typeof free_flag === 'boolean') {
    where.push(`rr.free_flag = ${add(free_flag)}`);
  }
  if (assigned_analyst) {
    where.push(`rr.assigned_analyst = ${add(assigned_analyst)}`);
  }
  if (search) {
    const s = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
    where.push(`(
      rr.reference ILIKE ${add(s)} OR
      u.name ILIKE ${add(s)} OR
      u.phone ILIKE ${add(s)} OR
      u.email ILIKE ${add(s)} OR
      p.name ILIKE ${add(s)} OR
      rr.project_name_text ILIKE ${add(s)}
    )`);
  }
  if (date_from) {
    where.push(`rr.created_at >= ${add(new Date(date_from))}`);
  }
  if (date_to) {
    where.push(`rr.created_at <= ${add(new Date(date_to))}`);
  }

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const query = `
    SELECT rr.id, rr.reference, rr.type, rr.status, rr.free_flag, rr.assigned_analyst,
           rr.created_at, rr.updated_at,
           u.id AS user_id, u.name AS user_name, u.phone AS user_phone, u.email AS user_email, u.user_type,
           p.id AS project_id, p.slug AS project_slug, COALESCE(p.name, rr.project_name_text) AS project_name,
           (SELECT json_build_object('id', rep.id, 'version', rep.version, 'published_at', rep.published_at)
            FROM reports rep WHERE rep.request_id = rr.id ORDER BY rep.version DESC LIMIT 1) AS latest_report,
           (SELECT json_build_object('id', pay.id, 'status', pay.status, 'amount_paise', pay.amount_paise, 'receipt_number', pay.receipt_number)
            FROM payments pay WHERE pay.request_id = rr.id ORDER BY pay.created_at DESC LIMIT 1) AS latest_payment,
           count(*) OVER() AS total_count
    FROM report_requests rr
    JOIN users u ON u.id = rr.user_id
    LEFT JOIN projects p ON p.id = rr.project_id
    ${whereClause}
    ORDER BY rr.created_at DESC
    LIMIT ${limitP} OFFSET ${offsetP}
  `;

  const { rows } = await pool.query(query, params);
  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

/**
 * Retrieves full details of a specific report request including timeline and payments.
 */
async function getRequestDetail(reference) {
  const { rows } = await pool.query(
    `SELECT rr.*,
            u.id AS user_id, u.name AS user_name, u.phone AS user_phone, u.email AS user_email, u.user_type,
            u.phone_verified_at, u.consent_contact, u.consent_whatsapp,
            p.id AS project_id, p.slug AS project_slug, p.name AS project_name, p.status AS project_status,
            p.rera_number, p.rera_status,
            d.id AS developer_id, d.name AS developer_name, d.slug AS developer_slug,
            mm.id AS micro_market_id, mm.name AS micro_market_name
     FROM report_requests rr
     JOIN users u ON u.id = rr.user_id
     LEFT JOIN projects p ON p.id = rr.project_id
     LEFT JOIN developers d ON d.id = p.developer_id
     LEFT JOIN micro_markets mm ON mm.id = p.micro_market_id
     WHERE rr.reference = $1`,
    [reference]
  );
  const req = rows[0];
  if (!req) throw E.notFound('Report request not found.', 'REQUEST_NOT_FOUND');

  const [timeline, reports, payments] = await Promise.all([
    pool.query(
      `SELECT id, from_status, to_status, actor, note, at
       FROM report_status_log WHERE request_id = $1 ORDER BY at ASC`,
      [req.id]
    ),
    pool.query(
      `SELECT id, version, report_type, summary, published_at, download_count, created_at
       FROM reports WHERE request_id = $1 ORDER BY version DESC`,
      [req.id]
    ),
    pool.query(
      `SELECT id, provider, provider_order_id, provider_payment_id, amount_paise, currency, status,
              receipt_number, invoice_number, invoice_date, refund_id, refunded_at, created_at
       FROM payments WHERE request_id = $1 ORDER BY created_at DESC`,
      [req.id]
    ),
  ]);

  return {
    ...req,
    status_label: lifecycle.LABELS[req.status],
    timeline: timeline.rows,
    reports: reports.rows,
    payments: payments.rows,
  };
}

/**
 * Transitions request lifecycle to a new status according to allowed graph.
 */
async function transitionRequestStatus({ reference, to_status, note = null, actor = 'support' }) {
  return tx(async (client) => {
    const { rows } = await client.query('SELECT id, status FROM report_requests WHERE reference = $1 FOR UPDATE', [reference]);
    const r = rows[0];
    if (!r) throw E.notFound('Report request not found.', 'REQUEST_NOT_FOUND');

    const result = await lifecycle.transition(client, r.id, to_status, { actor, note });
    await audit(
      {
        actor,
        action: 'request.transition',
        entity: `report_request:${reference}`,
        before: { status: result.from },
        after: { status: result.to, note },
      },
      client
    );

    return { reference, from_status: result.from, to_status: result.to };
  });
}

/**
 * Assigns an analyst to the request.
 */
async function assignAnalyst({ reference, analyst_email, actor = 'founder' }) {
  const { rows } = await pool.query(
    `UPDATE report_requests
     SET assigned_analyst = $2, updated_at = now()
     WHERE reference = $1
     RETURNING id, reference, assigned_analyst`,
    [reference, analyst_email]
  );
  if (!rows[0]) throw E.notFound('Report request not found.', 'REQUEST_NOT_FOUND');

  await audit({
    actor,
    action: 'request.assign_analyst',
    entity: `report_request:${reference}`,
    before: null,
    after: { assigned_analyst: analyst_email },
  });

  return rows[0];
}

/**
 * Adds an internal note to the request status log.
 */
async function addRequestNote({ reference, note, actor = 'support' }) {
  if (!note || !note.trim()) throw E.badRequest('Note content is required.', 'NOTE_REQUIRED');
  const { rows } = await pool.query('SELECT id, status FROM report_requests WHERE reference = $1', [reference]);
  const r = rows[0];
  if (!r) throw E.notFound('Report request not found.', 'REQUEST_NOT_FOUND');

  await pool.query(
    `INSERT INTO report_status_log (request_id, from_status, to_status, actor, note)
     VALUES ($1, $2, $2, $3, $4)`,
    [r.id, r.status, actor, note.trim()]
  );

  return { reference, note: note.trim(), actor, at: new Date().toISOString() };
}

/**
 * Admin exception for free report (PRD 7.2 & PRD 12).
 */
async function grantFreeException({ reference, reason, actor = 'support' }) {
  return reportRequests.grantFreeException({ reference, reason, actor });
}

module.exports = {
  listRequests,
  getRequestDetail,
  transitionRequestStatus,
  assignAnalyst,
  addRequestNote,
  grantFreeException,
};
