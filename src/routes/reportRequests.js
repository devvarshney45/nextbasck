'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate } = require('../lib/http');
const limits = require('../middleware/rateLimit');
const { requireCaptcha } = require('../middleware/captcha');
const { noStore } = require('../middleware/cache');
const svc = require('../services/reportRequests');
const projects = require('../services/projects');
const { track } = require('../services/analytics');

const reference = z.string().regex(/^NM-[A-Z0-9]{8}$/, 'Invalid reference');

const createBody = z
  .object({
    project_slug: z.string().max(120).optional(),
    project_name: z.string().trim().min(2, 'Enter the project name').max(160).optional(),
    report_type: z.enum(['lite', 'full']).default('lite'),
    user_type: z.enum(['buyer', 'investor', 'nri', 'developer'], { message: 'Choose who you are' }),
    name: z.string().trim().min(2, 'Enter your name').max(100),
    phone: z.string().trim().min(8, 'Enter your WhatsApp number with country code').max(24),
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(160).optional().or(z.literal('').transform(() => undefined)),
    consent: z.literal(true, { message: 'You need to agree to be contacted and to the privacy policy to continue' }),
    otp_channel: z.enum(['whatsapp', 'sms']).default('whatsapp'),
    captcha_token: z.string().max(4096).optional(),
  })
  .refine((b) => b.project_slug || b.project_name, { message: 'Choose a project or type its name', path: ['project_name'] });

// Searchable project select with free-text fallback (6.2)
router.get(
  '/projects/search',
  validate({ query: z.object({ q: z.string().trim().max(80).default(''), limit: z.coerce.number().int().min(1).max(20).default(10) }) }),
  async (req, res) => {
    const { q, limit } = req.valid.query;
    res.set('Cache-Control', 'public, max-age=30');
    res.json({ items: await projects.search(q, limit), free_text_allowed: true });
  }
);

router.post('/report-requests', limits.submit, requireCaptcha, validate({ body: createBody }), noStore, async (req, res) => {
  const out = await svc.create(req.valid.body);
  res.status(201).json(out);
});

router.post(
  '/report-requests/:reference/verify',
  limits.verify,
  validate({ params: z.object({ reference }), body: z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6 digit code') }) }),
  noStore,
  async (req, res) => res.json(await svc.verify(req.valid.params.reference, req.valid.body.code))
);

router.post(
  '/report-requests/:reference/resend-code',
  limits.submit,
  requireCaptcha,
  validate({ params: z.object({ reference }), body: z.object({ otp_channel: z.enum(['whatsapp', 'sms']).optional(), captcha_token: z.string().optional() }) }),
  noStore,
  async (req, res) => res.json({ otp: await svc.resendCode(req.valid.params.reference, req.valid.body.otp_channel) })
);

router.get('/report-requests/:reference', validate({ params: z.object({ reference }) }), noStore, async (req, res) => {
  track('report_request_status_viewed');
  res.json(await svc.getStatus(req.valid.params.reference));
});

module.exports = router;
