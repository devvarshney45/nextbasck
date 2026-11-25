'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const limits = require('../../middleware/rateLimit');
const adminAuth = require('../../services/adminAuth');
const { requireAdmin } = require('../../middleware/adminAuth');

router.post(
  '/auth/login',
  limits.verify,
  noStore,
  validate({
    body: z.object({
      email: z.string().trim().toLowerCase().email().max(160),
      password: z.string().min(6).max(128),
    }),
  }),
  async (req, res) => {
    const out = await adminAuth.login(req.valid.body);
    res.json(out);
  }
);

router.get('/auth/me', requireAdmin, noStore, (req, res) => {
  res.json({
    user: {
      id: req.admin.id,
      email: req.admin.email,
      name: req.admin.name,
      role: req.admin.role,
    },
  });
});

router.post('/auth/logout', requireAdmin, noStore, async (req, res) => {
  await adminAuth.logout(req.admin.session_id, req.admin.email);
  res.status(204).end();
});

module.exports = router;
