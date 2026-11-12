'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminConfig = require('../../services/adminConfig');

router.get('/config', requireAdmin, requireRole('founder'), noStore, async (_req, res) => {
  const items = await adminConfig.listConfigurations();
  res.json({ items });
});

// Place literal path BEFORE parameterized :key
router.post('/config/recompute-all', requireAdmin, requireRole('founder'), noStore, async (req, res) => {
  const summary = await adminConfig.triggerRecomputeAll({ actor: req.admin.email });
  res.json({ message: 'Deterministic score recompute completed.', summary });
});

router.get(
  '/config/:key/history',
  requireAdmin,
  requireRole('founder'),
  noStore,
  validate({ params: z.object({ key: z.string().min(2).max(80) }) }),
  async (req, res) => {
    const history = await adminConfig.getConfigHistory(req.valid.params.key);
    res.json({ history });
  }
);

router.post(
  ['/config/:key', '/config/:key/publish'],
  requireAdmin,
  requireRole('founder'),
  noStore,
  validate({
    params: z.object({ key: z.string().min(2).max(80) }),
    body: z.object({
      value: z.record(z.string(), z.any()),
      note: z.string().trim().max(500).optional(),
    }),
  }),
  async (req, res) => {
    const result = await adminConfig.publishConfig({
      key: req.valid.params.key,
      value: req.valid.body.value,
      note: req.valid.body.note,
      actor: req.admin.email,
    });
    res.json(result);
  }
);

module.exports = router;
