'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, csv } = require('../lib/http');
const { publicCache, noStore } = require('../middleware/cache');
const limits = require('../middleware/rateLimit');
const tools = require('../services/tools');
const compare = require('../services/compare');
const scorePage = require('../services/scorePage');
const { track } = require('../services/analytics');

const slugList = z.array(z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/)).min(1);

// 6.6 NextMillion Score page
router.get('/score', publicCache(300), async (_req, res) => res.json(await scorePage.build()));

// 6.8 Tools hub
router.get('/tools', publicCache(300), async (_req, res) => res.json({ items: await tools.toolsList() }));

// 6.9 Compare: ?projects=slug-a,slug-b[,slug-c,slug-d]  or  ?c=SHARECODE
router.get(
  '/tools/compare',
  limits.heavyRead,
  validate({ query: z.object({ projects: csv(10).pipe(slugList).optional(), c: z.string().regex(/^[A-Za-z0-9]{6,12}$/).optional() }).refine((q) => q.projects || q.c, { message: 'Give projects or a share code c', path: ['projects'] }) }),
  noStore,
  async (req, res) => {
    const { projects, c } = req.valid.query;
    const out = c ? await compare.compareByCode(c) : await compare.compareBySlugs(projects);
    track('tool_use', { tool: 'compare', via: c ? 'share_link' : 'direct', count: out.projects.length });
    res.json(out);
  }
);

// 6.9 Create the shareable link
router.post(
  '/tools/compare/share',
  limits.heavyRead,
  validate({ body: z.object({ projects: slugList }) }),
  noStore,
  async (req, res) => res.status(201).json(await compare.createShareLink(req.valid.body.projects))
);

module.exports = router;
