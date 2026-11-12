'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminReports = require('../../services/adminReports');

router.get(
  '/reports',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    query: z.object({
      status: z.enum(['in_research', 'in_review', 'ready', 'delivered']).optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminReports.listReportsQueue(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.post(
  ['/reports/:requestId/generate', '/reports/generate'],
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ requestId: z.string().uuid().optional() }),
    body: z.object({
      request_id: z.string().uuid().optional(),
      report_type: z.enum(['lite', 'full']).optional(),
      version: z.number().int().min(1).default(1),
      summary: z.string().trim().max(1000).optional(),
      pdf_base64: z.string().optional(),
    }).refine((b) => b.request_id !== undefined || true),
  }),
  async (req, res) => {
    const requestId = req.valid.params.requestId || req.valid.body.request_id;
    if (!requestId) {
      throw require('../../lib/errors').E.badRequest('Request ID is required.', 'REQUEST_ID_REQUIRED');
    }
    const b = req.valid.body;
    const pdfBuffer = b.pdf_base64 ? Buffer.from(b.pdf_base64, 'base64') : null;

    const report = await adminReports.generateOrUploadReport({
      requestId,
      reportType: b.report_type,
      version: b.version,
      pdfBuffer,
      summary: b.summary,
      actor: req.admin.email,
    });
    res.status(201).json(report);
  }
);

router.post(
  ['/reports/:requestId/ready', '/reports/ready'],
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ requestId: z.string().uuid().optional() }),
    body: z.object({
      request_id: z.string().uuid().optional(),
      note: z.string().trim().max(500).optional(),
    }).optional(),
  }),
  async (req, res) => {
    const requestId = req.valid.params.requestId || req.valid.body?.request_id;
    if (!requestId) {
      throw require('../../lib/errors').E.badRequest('Request ID is required.', 'REQUEST_ID_REQUIRED');
    }
    const result = await adminReports.markReportReady({
      requestId,
      note: req.valid.body?.note,
      actor: req.admin.email,
    });
    res.json(result);
  }
);

router.post(
  ['/reports/:requestId/deliver', '/reports/deliver'],
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ requestId: z.string().uuid().optional() }),
    body: z.object({
      request_id: z.string().uuid().optional(),
    }).optional(),
  }),
  async (req, res) => {
    const requestId = req.valid.params.requestId || req.valid.body?.request_id;
    if (!requestId) {
      throw require('../../lib/errors').E.badRequest('Request ID is required.', 'REQUEST_ID_REQUIRED');
    }
    const result = await adminReports.deliverReport({
      requestId,
      actor: req.admin.email,
    });
    res.json(result);
  }
);

module.exports = router;
