'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminDataSources = require('../../services/adminDataSources');

router.get('/data-sources', requireAdmin, requireRole('analyst'), noStore, async (_req, res) => {
  const items = await adminDataSources.listDataSources();
  res.json({ items });
});

router.post(
  '/data-sources',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    body: z.object({
      name: z.string().trim().min(2).max(160),
      type: z.string().trim().min(2).max(80),
      url: z.string().url().max(500).optional().nullable(),
      terms_note: z.string().trim().max(1000).optional().nullable(),
      refresh_schedule: z.string().trim().max(100).optional().nullable(),
      freshness_days: z.number().int().min(1).max(365).default(30),
    }),
  }),
  async (req, res) => {
    const item = await adminDataSources.createDataSource(req.valid.body, req.admin.email);
    res.status(201).json(item);
  }
);

const updateDataSourceMiddleware = [
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      name: z.string().trim().min(2).max(160).optional(),
      type: z.string().trim().min(2).max(80).optional(),
      url: z.string().url().max(500).nullable().optional(),
      terms_note: z.string().trim().max(1000).nullable().optional(),
      refresh_schedule: z.string().trim().max(100).nullable().optional(),
      freshness_days: z.number().int().min(1).max(365).optional(),
      record_success: z.boolean().optional(),
    }),
  }),
  async (req, res) => {
    const item = await adminDataSources.updateDataSource(req.valid.params.id, req.valid.body, req.admin.email);
    res.json(item);
  },
];

router.patch('/data-sources/:id', ...updateDataSourceMiddleware);
router.put('/data-sources/:id', ...updateDataSourceMiddleware);

router.get(
  '/price-points',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    query: z.object({
      micro_market_id: z.string().uuid().optional(),
      project_id: z.string().uuid().optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminDataSources.listPricePoints({
      microMarketId: q.micro_market_id,
      projectId: q.project_id,
      page: q.page,
      page_size: q.page_size,
    });
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.post(
  '/price-points',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    body: z.object({
      micro_market_id: z.string().uuid().optional().nullable(),
      project_id: z.string().uuid().optional().nullable(),
      price_per_sqft: z.number().positive(),
      source_id: z.string().uuid(),
      as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date format must be YYYY-MM-DD'),
      freshness_days: z.number().int().min(1).max(365).optional().nullable(),
    }),
  }),
  async (req, res) => {
    const b = req.valid.body;
    const item = await adminDataSources.createPricePoint({
      microMarketId: b.micro_market_id,
      projectId: b.project_id,
      pricePerSqft: b.price_per_sqft,
      sourceId: b.source_id,
      asOf: b.as_of,
      freshnessDays: b.freshness_days,
      actor: req.admin.email,
    });
    res.status(201).json(item);
  }
);

router.get('/freshness-report', requireAdmin, requireRole('analyst'), noStore, async (_req, res) => {
  const report = await adminDataSources.getDataFreshnessReport();
  res.json(report);
});

module.exports = router;
