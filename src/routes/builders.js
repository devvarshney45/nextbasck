'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, csv, pagination, pageMeta } = require('../lib/http');
const { slug } = require('./schemas');
const { publicCache } = require('../middleware/cache');
const limits = require('../middleware/rateLimit');
const { requireCaptcha } = require('../middleware/captcha');
const builders = require('../services/builders');
const leaderboard = require('../services/leaderboard');

// 6.5 Builder directory
router.get(
  '/builders',
  validate({
    query: z.object({
      q: z.string().trim().max(80).optional(),
      grade: csv(10),
      micro_market: csv(),
      sort: z.enum(['name', 'score']).default('name'),
      order: z.enum(['asc', 'desc']).default('asc'),
      ...pagination(12, 50),
    }),
  }),
  publicCache(60),
  async (req, res) => {
    const f = req.valid.query;
    const out = await builders.directory(f);
    res.json({ items: out.items, meta: pageMeta(f.page, f.page_size, out.total) });
  }
);

// 6.5 Builder profile
router.get('/builders/:slug', validate({ params: z.object({ slug }) }), publicCache(60), async (req, res) => res.json(await builders.profile(req.valid.params.slug)));

// 6.5 Right of reply and correction
router.post(
  '/builders/:slug/corrections',
  limits.submit,
  requireCaptcha,
  validate({
    params: z.object({ slug }),
    body: z.object({
      name: z.string().trim().min(2).max(100),
      role: z.string().trim().max(100).default('member of the public'),
      email: z.string().trim().toLowerCase().email().max(160).optional(),
      phone: z.string().trim().max(24).optional(),
      message: z.string().trim().min(20, 'Please describe the correction in at least 20 characters').max(4000),
      evidence_url: z.string().url().max(500).optional(),
      captcha_token: z.string().optional(),
    }).refine((b) => b.email || b.phone, { message: 'Give an email or phone so we can reply', path: ['email'] }),
  }),
  async (req, res) => res.status(201).json(await builders.submitCorrection(req.valid.params.slug, req.valid.body))
);

// 6.7 Public leaderboard
router.get(
  '/leaderboard',
  validate({
    query: z.object({
      grade: csv(10),
      micro_market: csv(),
      sort: z.enum(['score', 'trend', 'name', 'updated']).default('score'),
      order: z.enum(['asc', 'desc']).optional(),
      ...pagination(25, 100),
    }),
  }),
  publicCache(60),
  async (req, res) => {
    const f = req.valid.query;
    const order = f.order || (f.sort === 'name' ? 'asc' : 'desc');
    const out = await leaderboard.list({ ...f, order });
    res.json({
      rows: out.rows,
      meta: pageMeta(f.page, f.page_size, out.total),
      sort: { by: f.sort, order },
      note: 'Full evidence behind every score is in the report.',
      report_path: '/request-report',
    });
  }
);

module.exports = router;
