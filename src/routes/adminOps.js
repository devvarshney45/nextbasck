'use strict';

const router = require('express').Router();
const { query } = require('../db/pool');
const { requireCmsConfiguration, requireCmsSession } = require('../middleware/cmsAuth');

router.use(requireCmsConfiguration, requireCmsSession);

async function safeQuery(sql, params = []) {
  try {
    const { rows } = await query(sql, params);
    return rows;
  } catch {
    return [];
  }
}

router.get('/analytics/dashboard', async (_req, res) => {
  const [reqCount] = await safeQuery('SELECT COUNT(*)::int AS count FROM report_requests');
  const [repCount] = await safeQuery('SELECT COUNT(*)::int AS count FROM reports');
  const [paySum] = await safeQuery("SELECT COALESCE(SUM(amount_paise), 0)::bigint AS total FROM payments WHERE status = 'captured'");
  const [mktCount] = await safeQuery('SELECT COUNT(*)::int AS count FROM micro_markets');
  const [enqCount] = await safeQuery('SELECT COUNT(*)::int AS count FROM enquiries');

  res.json({
    totalRequests: reqCount?.count || 0,
    deliveredReports: repCount?.count || 0,
    revenuePaise: Number(paySum?.total || 0),
    marketCoverage: mktCount?.count || 0,
    openEnquiries: enqCount?.count || 0,
  });
});

router.get('/requests', async (_req, res) => {
  const rows = await safeQuery('SELECT * FROM report_requests ORDER BY created_at DESC LIMIT 100');
  res.json({ items: rows });
});

router.post('/requests/:id/status', async (req, res) => {
  const { status, notes } = req.body || {};
  const rows = await safeQuery(
    'UPDATE report_requests SET status = COALESCE($2, status), notes = COALESCE($3, notes), updated_at = now() WHERE id = $1 RETURNING *',
    [req.params.id, status || null, notes || null]
  );
  res.json({ item: rows[0] || null });
});

router.get('/reports', async (_req, res) => {
  const rows = await safeQuery('SELECT * FROM reports ORDER BY created_at DESC LIMIT 100');
  res.json({ items: rows });
});

router.get('/enquiries', async (_req, res) => {
  const rows = await safeQuery('SELECT * FROM enquiries ORDER BY created_at DESC LIMIT 100');
  res.json({ items: rows });
});

router.get('/payments', async (_req, res) => {
  const rows = await safeQuery('SELECT * FROM payments ORDER BY created_at DESC LIMIT 100');
  res.json({ items: rows });
});

router.get('/audit-logs', async (_req, res) => {
  const rows = await safeQuery('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 100');
  res.json({ items: rows });
});

router.get('/system/health', async (_req, res) => {
  const rows = await safeQuery('SELECT 1 AS ok');
  res.json({ ok: rows.length > 0, timestamp: new Date().toISOString() });
});

module.exports = router;
