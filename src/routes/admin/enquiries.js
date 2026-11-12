'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole, blockRatingsTeam } = require('../../middleware/adminAuth');
const adminEnquiries = require('../../services/adminEnquiries');

// ───────────────────────── General Enquiries Queue ─────────────────────────
router.get(
  '/enquiries',
  requireAdmin,
  requireRole('support', 'founder'),
  noStore,
  validate({
    query: z.object({
      kind: z.enum(['magazine_copy', 'general', 'builder_correction']).optional(),
      status: z.enum(['new', 'in_progress', 'resolved', 'archived']).optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminEnquiries.listGeneralEnquiries(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

const updateEnquiryMiddleware = [
  requireAdmin,
  requireRole('support', 'founder'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      status: z.enum(['new', 'in_progress', 'resolved', 'archived']).optional(),
      notes: z.string().trim().max(1000).optional().nullable(),
      assigned_to: z.string().trim().max(100).optional().nullable(),
    }),
  }),
  async (req, res) => {
    const item = await adminEnquiries.updateEnquiryStatus({
      id: req.valid.params.id,
      status: req.valid.body.status,
      notes: req.valid.body.notes,
      assigned_to: req.valid.body.assigned_to,
      actor: req.admin.email,
      actorRole: req.admin.role,
    });
    res.json(item);
  },
];

router.patch('/enquiries/:id', ...updateEnquiryMiddleware);
router.put('/enquiries/:id', ...updateEnquiryMiddleware);

// ───────────────────────── Developer Audit Enquiries (Independence Wall) ─────────────────────────
// PRD 6.14, 12 & 15: Strictly walled off from the ratings team!
router.get(
  '/developer-audits',
  requireAdmin,
  blockRatingsTeam,
  requireRole('founder'),
  noStore,
  validate({
    query: z.object({
      status: z.enum(['new', 'in_progress', 'resolved', 'archived']).optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminEnquiries.listDeveloperAuditEnquiries({
      status: q.status,
      page: q.page,
      page_size: q.page_size,
      actorRole: req.admin.role,
    });
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

const updateAuditMiddleware = [
  requireAdmin,
  blockRatingsTeam,
  requireRole('founder'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      status: z.enum(['new', 'in_progress', 'resolved', 'archived']).optional(),
      notes: z.string().trim().max(1000).optional().nullable(),
      assigned_to: z.string().trim().max(100).optional().nullable(),
    }),
  }),
  async (req, res) => {
    const item = await adminEnquiries.updateEnquiryStatus({
      id: req.valid.params.id,
      status: req.valid.body.status,
      notes: req.valid.body.notes,
      assigned_to: req.valid.body.assigned_to,
      actor: req.admin.email,
      actorRole: req.admin.role,
    });
    res.json(item);
  },
];

router.patch('/developer-audits/:id', ...updateAuditMiddleware);
router.put('/developer-audits/:id', ...updateAuditMiddleware);

module.exports = router;
