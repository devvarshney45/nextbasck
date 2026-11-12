'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminAudit = require('../../services/adminAudit');

router.get(
  '/audit-logs',
  requireAdmin,
  requireRole('founder'),
  noStore,
  validate({
    query: z.object({
      actor: z.string().trim().optional(),
      action: z.string().trim().optional(),
      entity: z.string().trim().optional(),
      date_from: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
      date_to: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminAudit.searchAuditLogs(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

module.exports = router;
