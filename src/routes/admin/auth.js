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
      password: z.string().min(8).max(128),
      channel: z.enum(['email', 'sms', 'whatsapp']).default('email'),
    }),
  }),
  async (req, res) => {
    const out = await adminAuth.initiateLogin(req.valid.body);
    res.status(202).json(out);
  }
);

router.post(
  '/auth/2fa',
  limits.verify,
  noStore,
  validate({
    body: z.object({
      challenge_id: z.string().uuid(),
      code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit verification code'),
    }),
  }),
  async (req, res) => {
    const session = await adminAuth.verify2fa(req.valid.body);
    res.json(session);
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
