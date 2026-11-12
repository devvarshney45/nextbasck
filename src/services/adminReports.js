'use strict';

const { pool } = require('../db/pool');
const { E } = require('../lib/errors');
const reports = require('./reports');
const lifecycle = require('./lifecycle');
const { audit } = require('./audit');

/**
 * Lists reports and report requests in production workflow (PRD 12 Module 3).
 */
async function listReportsQueue({ status, page = 1, page_size = 20 }) {
  const where = [];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (status) {
    where.push(`rr.status = ${add(status)}`);
  } else {
    where.push(`rr.status IN ('in_research', 'in_review', 'ready', 'delivered')`);
  }

  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT rr.id AS request_id, rr.reference, rr.type AS report_type, rr.status, rr.free_flag,
            rr.assigned_analyst, rr.created_at AS requested_at,
            u.id AS user_id, u.name AS user_name, u.phone AS user_phone, u.email AS user_email,
            COALESCE(p.name, rr.project_name_text) AS project_name, p.slug AS project_slug,
            rep.id AS report_id, rep.version, rep.summary, rep.published_at, rep.download_count,
            count(*) OVER() AS total_count
     FROM report_requests rr
     JOIN users u ON u.id = rr.user_id
     LEFT JOIN projects p ON p.id = rr.project_id
     LEFT JOIN LATERAL (
       SELECT r.* FROM reports r WHERE r.request_id = rr.id ORDER BY r.version DESC LIMIT 1
     ) rep ON true
     WHERE ${where.join(' AND ')}
     ORDER BY rr.created_at DESC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

/**
 * Uploads a custom PDF or generates one from template for a report request.
 */
async function generateOrUploadReport({ requestId, reportType = 'lite', version = 1, pdfBuffer = null, summary = '', actor = 'analyst' }) {
  const reqRes = await pool.query('SELECT id, reference, status, type FROM report_requests WHERE id = $1', [requestId]);
  const req = reqRes.rows[0];
  if (!req) throw E.notFound('Report request not found.', 'REQUEST_NOT_FOUND');

  const report = await reports.publishReport({
    requestId,
    reportType: reportType || req.type,
    version,
    pdfBuffer,
    summary: summary || `Verified Builder Report Card for ${req.reference}`,
  });

  if (req.status === 'in_research') {
    await lifecycle.transition(pool, req.id, 'in_review', { actor, note: `Report v${version} uploaded; moved to review` });
  }

  await audit({
    actor,
    action: 'report.generated',
    entity: `report:${report.id}`,
    before: null,
    after: { request_id: requestId, version, size: report.file_size_bytes },
  });

  return report;
}

/**
 * Reviews and marks report as ready for delivery.
 */
async function markReportReady({ requestId, actor = 'analyst', note = null }) {
  const { rows } = await pool.query('SELECT id, status FROM report_requests WHERE id = $1', [requestId]);
  if (!rows[0]) throw E.notFound('Report request not found.', 'REQUEST_NOT_FOUND');

  return lifecycle.transition(pool, requestId, 'ready', { actor, note: note || 'Report reviewed and marked ready' });
}

/**
 * Delivers report to the user via WhatsApp and email (PRD 7.4 & PRD 12).
 */
async function deliverReport({ requestId, actor = 'analyst' }) {
  return reports.deliverReport({ requestId, actor });
}

module.exports = {
  listReportsQueue,
  generateOrUploadReport,
  markReportReady,
  deliverReport,
};
