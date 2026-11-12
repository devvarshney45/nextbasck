'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminPayments = require('../../services/adminPayments');

router.get(
  '/payments',
  requireAdmin,
  requireRole('founder'),
  noStore,
  validate({
    query: z.object({
      status: z.enum(['created', 'authorized', 'captured', 'failed', 'refunded']).optional(),
      search: z.string().trim().optional(),
      date_from: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
      date_to: z.string().datetime().or(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminPayments.listPayments(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.get(
  '/payments/:id',
  requireAdmin,
  requireRole('founder'),
  noStore,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res) => {
    const item = await adminPayments.getPaymentDetail(req.valid.params.id);
    res.json(item);
  }
);

router.post(
  '/payments/:id/refund',
  requireAdmin,
  requireRole('founder'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      amount_paise: z.number().int().positive().optional(),
      reason: z.string().trim().min(3).max(500).default('Customer requested refund'),
    }),
  }),
  async (req, res) => {
    const result = await adminPayments.issueRefund({
      paymentId: req.valid.params.id,
      amountPaise: req.valid.body.amount_paise,
      reason: req.valid.body.reason,
      actor: req.admin.email,
    });
    res.json(result);
  }
);

module.exports = router;
