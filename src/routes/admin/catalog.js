'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminCatalog = require('../../services/adminCatalog');

// ───────────────────────── Projects ─────────────────────────

router.get(
  '/projects',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    query: z.object({
      q: z.string().trim().optional(),
      developer_id: z.string().uuid().optional(),
      micro_market_id: z.string().uuid().optional(),
      status: z.enum(['under_construction', 'ready']).optional(),
      published: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminCatalog.listProjects(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.get(
  '/projects/:id',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res) => {
    const item = await adminCatalog.getProjectById(req.valid.params.id);
    res.json(item);
  }
);

router.post(
  '/projects',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    body: z.object({
      developer_id: z.string().uuid(),
      micro_market_id: z.string().uuid(),
      name: z.string().trim().min(2).max(160),
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/),
      rera_number: z.string().trim().max(100).optional().nullable(),
      rera_url: z.string().url().max(500).optional().nullable(),
      rera_status: z.enum(['registered', 'pending', 'lapsed', 'revoked']).default('pending'),
      rera_verified_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      status: z.enum(['under_construction', 'ready']),
      launch_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      promised_possession_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      unit_types: z.array(z.string().trim()).default([]),
      budget_min_inr: z.number().int().positive().optional().nullable(),
      budget_max_inr: z.number().int().positive().optional().nullable(),
      published: z.boolean().default(false),
    }).passthrough(),
  }),
  async (req, res) => {
    const item = await adminCatalog.createProject(req.body, req.admin.email);
    res.status(201).json(item);
  }
);

const updateProjectMiddleware = [
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      developer_id: z.string().uuid().optional(),
      micro_market_id: z.string().uuid().optional(),
      name: z.string().trim().min(2).max(160).optional(),
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).optional(),
      rera_number: z.string().trim().max(100).nullable().optional(),
      rera_url: z.string().url().max(500).nullable().optional(),
      rera_status: z.enum(['registered', 'pending', 'lapsed', 'revoked']).optional(),
      rera_verified_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      status: z.enum(['under_construction', 'ready']).optional(),
      launch_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      promised_possession_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      unit_types: z.array(z.string().trim()).optional(),
      budget_min_inr: z.number().int().positive().nullable().optional(),
      budget_max_inr: z.number().int().positive().nullable().optional(),
      published: z.boolean().optional(),
    }).passthrough(),
  }),
  async (req, res) => {
    const item = await adminCatalog.updateProject(req.valid.params.id, req.body, req.admin.email);
    res.json(item);
  },
];

router.patch('/projects/:id', ...updateProjectMiddleware);
router.put('/projects/:id', ...updateProjectMiddleware);

// ───────────────────────── Developers ─────────────────────────

router.get(
  '/developers',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    query: z.object({
      q: z.string().trim().optional(),
      status: z.enum(['active', 'hidden']).optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminCatalog.listDevelopers(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.get(
  '/developers/:id',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res) => {
    const item = await adminCatalog.getDeveloperById(req.valid.params.id);
    res.json(item);
  }
);

router.post(
  '/developers',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    body: z.object({
      name: z.string().trim().min(2).max(160),
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/),
      rera_ids: z.array(z.string().trim()).default([]),
      headquarters: z.string().trim().max(160).optional().nullable(),
      description: z.string().trim().max(2000).optional().nullable(),
      status: z.enum(['active', 'hidden']).default('active'),
    }),
  }),
  async (req, res) => {
    const item = await adminCatalog.createDeveloper(req.valid.body, req.admin.email);
    res.status(201).json(item);
  }
);

const updateDeveloperMiddleware = [
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      name: z.string().trim().min(2).max(160).optional(),
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).optional(),
      rera_ids: z.array(z.string().trim()).optional(),
      headquarters: z.string().trim().max(160).nullable().optional(),
      description: z.string().trim().max(2000).nullable().optional(),
      status: z.enum(['active', 'hidden']).optional(),
    }),
  }),
  async (req, res) => {
    const item = await adminCatalog.updateDeveloper(req.valid.params.id, req.valid.body, req.admin.email);
    res.json(item);
  },
];

router.patch('/developers/:id', ...updateDeveloperMiddleware);
router.put('/developers/:id', ...updateDeveloperMiddleware);

router.post(
  '/developers/:id/delivery-records',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      delivered: z.number().int().min(0),
      delayed: z.number().int().min(0),
      ongoing: z.number().int().min(0),
      source_id: z.string().uuid(),
      as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    }),
  }),
  async (req, res) => {
    const b = req.valid.body;
    const item = await adminCatalog.createDeliveryRecord({
      developerId: req.valid.params.id,
      delivered: b.delivered,
      delayed: b.delayed,
      ongoing: b.ongoing,
      sourceId: b.source_id,
      asOf: b.as_of,
      actor: req.admin.email,
    });
    res.status(201).json(item);
  }
);

router.delete(
  '/delivery-records/:id',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res) => {
    const result = await adminCatalog.deleteDeliveryRecord(req.valid.params.id, req.admin.email);
    res.json(result);
  }
);

// ───────────────────────── Micro-Markets ─────────────────────────

router.get('/markets', requireAdmin, requireRole('analyst'), noStore, async (_req, res) => {
  const items = await adminCatalog.listMicroMarkets();
  res.json({ items });
});

router.get(
  '/markets/:id',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res) => {
    const item = await adminCatalog.getMicroMarketById(req.valid.params.id);
    res.json(item);
  }
);

router.post(
  '/markets',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    body: z.object({
      name: z.string().trim().min(2).max(100),
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/),
      summary: z.string().trim().max(2000).optional().nullable(),
      supply_notes: z.string().trim().max(2000).optional().nullable(),
      infrastructure_notes: z.string().trim().max(2000).optional().nullable(),
      geography: z.record(z.string(), z.any()).optional().nullable(),
    }),
  }),
  async (req, res) => {
    const item = await adminCatalog.createMicroMarket(req.valid.body, req.admin.email);
    res.status(201).json(item);
  }
);

const updateMarketMiddleware = [
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      name: z.string().trim().min(2).max(100).optional(),
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).optional(),
      summary: z.string().trim().max(2000).nullable().optional(),
      supply_notes: z.string().trim().max(2000).nullable().optional(),
      infrastructure_notes: z.string().trim().max(2000).nullable().optional(),
      geography: z.record(z.string(), z.any()).nullable().optional(),
    }),
  }),
  async (req, res) => {
    const item = await adminCatalog.updateMicroMarket(req.valid.params.id, req.valid.body, req.admin.email);
    res.json(item);
  },
];

router.patch('/markets/:id', ...updateMarketMiddleware);
router.put('/markets/:id', ...updateMarketMiddleware);

module.exports = router;
