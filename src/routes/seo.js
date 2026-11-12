'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate } = require('../lib/http');
const { publicCache } = require('../middleware/cache');
const { E } = require('../lib/errors');
const seo = require('../services/seo');

// Sitemap XML (PRD Section 14)
router.get('/sitemap.xml', publicCache(3600), async (_req, res) => {
  const xml = await seo.generateSitemapXml();
  res.set('Content-Type', 'application/xml; charset=utf-8');
  res.send(xml);
});

// Robots.txt (PRD Section 14)
router.get('/robots.txt', publicCache(86400), (_req, res) => {
  const txt = seo.generateRobotsTxt();
  res.set('Content-Type', 'text/plain; charset=utf-8');
  res.send(txt);
});

// Structured data JSON-LD endpoint for frontend rendering
router.get(
  '/seo/structured-data',
  publicCache(3600),
  validate({
    query: z.object({
      type: z.enum(['organization', 'project', 'article']),
      slug: z.string().trim().max(120).optional(),
    }),
  }),
  async (req, res) => {
    const { type, slug } = req.valid.query;
    const data = await seo.getStructuredData(type, slug);
    if (!data) throw E.notFound('Requested structured data resource not found.', 'RESOURCE_NOT_FOUND');
    res.json(data);
  }
);

module.exports = router;
