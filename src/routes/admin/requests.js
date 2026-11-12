'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminRequests = require('../../services/adminRequests');

router.get(
  '/requests',
  requireAdmin,
  requireRole('support', 'analyst'),
  noStore,
  validate({
    query: z.object({
      status: z.enum(['requested', 'verified', 'awaiting_payment', 'in_research', 'in_review', 'ready', 'delivered', 'closed']).optional(),
      type: z.enum(['lite', 'full']).optional(),
      free_flag: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
      assigned_analyst: z.string().optional(),
      search: z.string().trim().optional(),
      date_from: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
      date_to: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminRequests.listRequests(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.get(
  '/requests/:reference',
  requireAdmin,
  requireRole('support', 'analyst'),
  noStore,
  validate({
    params: z.object({ reference: z.string().min(5).max(40) }),
  }),
  async (req, res) => {
    const item = await adminRequests.getRequestDetail(req.valid.params.reference);
    res.json(item);
  }
);

router.post(
  '/requests/:reference/transition',
  requireAdmin,
  requireRole('support', 'analyst'),
  noStore,
  validate({
    params: z.object({ reference: z.string().min(5).max(40) }),
    body: z.object({
      to_status: z.enum(['verified', 'awaiting_payment', 'in_research', 'in_review', 'ready', 'delivered', 'closed']),
      note: z.string().trim().max(500).optional(),
    }),
  }),
  async (req, res) => {
    const result = await adminRequests.transitionRequestStatus({
      reference: req.valid.params.reference,
      to_status: req.valid.body.to_status,
      note: req.valid.body.note,
      actor: req.admin.email,
    });
    res.json(result);
  }
);

router.post(
  '/requests/:reference/assign',
  requireAdmin,
  requireRole('support', 'founder'),
  noStore,
  validate({
    params: z.object({ reference: z.string().min(5).max(40) }),
    body: z.object({
      analyst_email: z.string().trim().toLowerCase().email().max(160),
    }),
  }),
  async (req, res) => {
    const result = await adminRequests.assignAnalyst({
      reference: req.valid.params.reference,
      analyst_email: req.valid.body.analyst_email,
      actor: req.admin.email,
    });
    res.json(result);
  }
);

router.post(
  '/requests/:reference/notes',
  requireAdmin,
  requireRole('support', 'analyst'),
  noStore,
  validate({
    params: z.object({ reference: z.string().min(5).max(40) }),
    body: z.object({
      note: z.string().trim().min(2).max(1000),
    }),
  }),
  async (req, res) => {
    const result = await adminRequests.addRequestNote({
      reference: req.valid.params.reference,
      note: req.valid.body.note,
      actor: req.admin.email,
    });
    res.status(201).json(result);
  }
);

router.post(
  '/requests/:reference/free-exception',
  requireAdmin,
  requireRole('support', 'founder'),
  noStore,
  validate({
    params: z.object({ reference: z.string().min(5).max(40) }),
    body: z.object({
      reason: z.string().trim().min(5, 'A reason is required to grant a free-report exception').max(500),
    }),
  }),
  async (req, res) => {
    const result = await adminRequests.grantFreeException({
      reference: req.valid.params.reference,
      reason: req.valid.body.reason,
      actor: req.admin.email,
    });
    res.json(result);
  }
);

module.exports = router;
