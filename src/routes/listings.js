'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, csv, pagination, pageMeta } = require('../lib/http');
const { slug } = require('./schemas');
const { publicCache } = require('../middleware/cache');
const listings = require('../services/listings');
const projects = require('../services/projects');
const { track } = require('../services/analytics');

const listQuery = z.object({
  q: z.string().trim().max(80).optional(),
  micro_market: csv(),
  developer: csv(),
  status: csv().pipe(z.array(z.enum(['under_construction', 'ready']))),
  grade: csv(10),
  budget: csv(),
  sort: z.enum(['appreciation', 'score']).default('appreciation'),
  order: z.enum(['asc', 'desc']).default('desc'),
  ...pagination(12, 50),
});

// 6.3 Listings ranked by the published model
router.get('/listings', validate({ query: listQuery }), publicCache(60), async (req, res) => {
  const f = req.valid.query;
  const out = await listings.list(f);
  if (f.q || f.micro_market.length || f.developer.length || f.status.length || f.grade.length || f.budget.length || f.sort !== 'appreciation') {
    track('listing_filter_used', { sort: f.sort, filters: ['q', 'micro_market', 'developer', 'status', 'grade', 'budget'].filter((k) => (Array.isArray(f[k]) ? f[k].length : f[k])) });
  }
  res.json({
    items: out.items,
    meta: pageMeta(f.page, f.page_size, out.total),
    sort: { by: f.sort, order: f.order },
    ranking_rule: listings.RANKING_RULE,
    disclaimer: out.disclaimer,
  });
});

router.get('/listings/filters', publicCache(300), async (_req, res) => res.json(await listings.facets()));

// 6.4 Project detail (free summary). Both paths resolve to the same data.
const detail = async (req, res) => res.json(await projects.getBySlug(req.valid.params.slug));
router.get('/listings/:slug', validate({ params: z.object({ slug }) }), publicCache(60), detail);
router.get('/projects/:slug', validate({ params: z.object({ slug }) }), publicCache(60), detail);

module.exports = router;
