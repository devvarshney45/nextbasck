'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate } = require('../lib/http');
const { noStore, publicCache } = require('../middleware/cache');
const limits = require('../middleware/rateLimit');
const reports = require('../services/reports');
const { pool } = require('../db/pool');
const { track } = require('../services/analytics');
const { E } = require('../lib/errors');

// Download report via secure expiring token (spec 7.4)
router.get(
  '/reports/:id/download',
  limits.general,
  validate({
    params: z.object({ id: z.string().uuid() }),
    query: z.object({ token: z.string().min(16).max(256) }),
  }),
  noStore,
  async (req, res) => {
    const { id } = req.valid.params;
    const { token } = req.valid.query;

    const verifiedId = reports.verifyDownloadToken(token);
    if (!verifiedId || verifiedId !== id) {
      throw E.forbidden('The download link has expired or is invalid. Please generate a new link from your account dashboard.', 'LINK_EXPIRED');
    }

    const file = await reports.getReportDownload(id);
    track('report_downloaded', { report_id: id });

    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.filename}"`,
      'Content-Length': file.size,
      'Cache-Control': 'private, no-transform, max-age=3600',
    });
    res.send(file.buffer);
  }
);

// Sample report download with optional email gating (spec 6.15)
router.get('/sample-report/download', limits.general, publicCache(300), async (req, res) => {
  const email = req.query.email ? String(req.query.email).trim().toLowerCase() : null;
  if (email && email.includes('@')) {
    await pool.query(
      `INSERT INTO enquiries (kind, contact, payload) VALUES ('general', $1, $2)`,
      [{ email }, { action: 'sample_report_download' }]
    ).catch(() => {});
  }

  track('sample_report_downloaded', { gated: Boolean(email) });
  const file = reports.getSampleReportPdf();

  res.set({
    'Content-Type': file.contentType,
    'Content-Disposition': `attachment; filename="${file.filename}"`,
    'Content-Length': file.size,
  });
  res.send(file.buffer);
});

router.post(
  '/sample-report/download',
  limits.submit,
  validate({
    body: z.object({
      email: z.string().trim().toLowerCase().email().max(160).optional(),
    }),
  }),
  async (req, res) => {
    const { email } = req.valid.body;
    if (email) {
      await pool.query(
        `INSERT INTO enquiries (kind, contact, payload) VALUES ('general', $1, $2)`,
        [{ email }, { action: 'sample_report_download' }]
      ).catch(() => {});
    }

    track('sample_report_downloaded', { gated: Boolean(email) });
    const file = reports.getSampleReportPdf();

    res.set({
      'Content-Type': file.contentType,
      'Content-Disposition': `attachment; filename="${file.filename}"`,
      'Content-Length': file.size,
    });
    res.send(file.buffer);
  }
);

module.exports = router;

