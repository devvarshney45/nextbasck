'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../lib/http');
const { publicCache, noStore } = require('../middleware/cache');
const limits = require('../middleware/rateLimit');
const { requireCaptcha } = require('../middleware/captcha');
const { pool } = require('../db/pool');
const { normalisePhone } = require('../lib/phone');
const { E } = require('../lib/errors');
const pages = require('../services/publicPages');
const { track } = require('../services/analytics');

const slugSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/);
const email = z.string().trim().toLowerCase().email().max(160);

// 6.10 Appreciation calculator. Rates are user assumptions, never model forecasts.
router.post('/tools/appreciation-calculator', validate({ body: z.object({
  investment_amount: z.number().positive().max(1_000_000_000_000),
  holding_period_years: z.number().int().min(1).max(50),
  conservative_rate_pct: z.number().min(-99.99).max(100),
  base_rate_pct: z.number().min(-99.99).max(100),
  optimistic_rate_pct: z.number().min(-99.99).max(100),
}).refine((v) => v.conservative_rate_pct <= v.base_rate_pct && v.base_rate_pct <= v.optimistic_rate_pct, { message: 'Rates must be ordered from conservative to optimistic.' }) }), noStore, (req, res) => {
  const b = req.valid.body;
  const scenarios = ['conservative', 'base', 'optimistic'].map((name) => {
    const rate = b[`${name}_rate_pct`];
    const value = b.investment_amount * Math.pow(1 + rate / 100, b.holding_period_years);
    if (!Number.isFinite(value) || !Number.isSafeInteger(Math.round(value * 100))) throw E.badRequest('The result is too large to calculate accurately. Reduce the amount, rate or holding period.', 'CALCULATION_OUT_OF_RANGE');
    return { scenario: name, annual_rate_pct: rate, projected_value: Math.round(value * 100) / 100,
      projected_gain: Math.round((value - b.investment_amount) * 100) / 100 };
  });
  res.json({ investment_amount: b.investment_amount, holding_period_years: b.holding_period_years,
    scenarios, is_forecast: false,
    disclaimer: 'These are mathematical illustrations using rates you supplied, not forecasts, guarantees or investment advice.' });
});

// 6.11 Micro-market pages and sourced pricing history.
router.get('/markets', publicCache(60), async (_req, res) => res.json({ items: await pages.markets() }));
router.get('/markets/:slug', validate({ params: z.object({ slug: slugSchema }) }), publicCache(60), async (req, res) => res.json(await pages.marketBySlug(req.valid.params.slug)));

// 6.12 Magazine archive, issue, article and subscriptions.
router.get('/magazine', validate({ query: z.object({ ...pagination(12, 50) }) }), publicCache(60), async (req, res) => {
  const f = req.valid.query; const out = await pages.issues(f);
  res.json({ items: out.items, meta: pageMeta(f.page, f.page_size, out.total) });
});
router.get('/magazine/issues/:slug', validate({ params: z.object({ slug: slugSchema }) }), publicCache(60), async (req, res) => res.json(await pages.issueBySlug(req.valid.params.slug)));
router.get('/magazine/articles/:slug', validate({ params: z.object({ slug: slugSchema }) }), publicCache(60), async (req, res) => res.json(await pages.articleBySlug(req.valid.params.slug)));
router.post('/magazine/subscribe', limits.submit, requireCaptcha, validate({ body: z.object({
  email: email.optional(), phone: z.string().trim().min(7).max(24).optional(),
  consent_email: z.boolean().default(false), consent_whatsapp: z.boolean().default(false), captcha_token: z.string().optional(),
}).refine((v) => (v.email && v.consent_email) || (v.phone && v.consent_whatsapp), { message: 'Provide an email with email consent or a phone number with WhatsApp consent.' }) }), async (req, res) => {
  const b = req.valid.body;
  const phone = b.phone ? normalisePhone(b.phone) : null;
  const { rows } = await pool.query(`INSERT INTO magazine_subscriptions(email,phone,consent_email,consent_whatsapp)
    VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`, [b.email || null, phone, b.consent_email, b.consent_whatsapp]);
  track('magazine_subscribe', { channel: b.email && b.phone ? 'both' : b.email ? 'email' : 'whatsapp' });
  res.status(201).json({ subscribed: true, id: rows[0]?.id || null });
});
router.post('/magazine/copy-request', limits.submit, requireCaptcha, validate({ body: z.object({ name: z.string().trim().min(2).max(100), email: email.optional(), phone: z.string().trim().min(7).max(24).optional(), issue_slug: slugSchema.optional(), message: z.string().trim().max(1000).optional(), captcha_token: z.string().optional() }).refine((v) => v.email || v.phone, { message: 'Provide an email or phone number.' }) }), async (req, res) => {
  const b = req.valid.body;
  await pool.query(`INSERT INTO enquiries(kind,contact,payload) VALUES('magazine_copy',$1,$2)`, [{ name: b.name, email: b.email || null, phone: b.phone || null }, { issue_slug: b.issue_slug || null, message: b.message || null }]);
  res.status(201).json({ submitted: true, message: 'Your magazine copy enquiry has been received.' });
});

// 6.13 Ask the Founder. Public answers are visible only after publication and consent.
router.get('/ask-the-founder', validate({ query: z.object({ topic: z.string().trim().max(80).optional(), q: z.string().trim().max(120).optional(), ...pagination(12, 50) }) }), publicCache(60), async (req, res) => res.json(await pages.founderAnswers(req.valid.query)));
router.post('/ask-the-founder/questions', limits.submit, requireCaptcha, validate({ body: z.object({
  name: z.string().trim().min(2).max(100).optional(), email: email.optional(), phone: z.string().trim().min(7).max(24).optional(),
  topic: z.string().trim().min(2).max(80), question: z.string().trim().min(20).max(4000), consent_publish: z.boolean().default(false), captcha_token: z.string().optional(),
}).refine((v) => v.name || v.email || v.phone, { message: 'Provide at least your name, email or phone.' }) }), async (req, res) => {
  const b = req.valid.body;
  const phone = b.phone ? normalisePhone(b.phone) : null;
  const { rows } = await pool.query(`INSERT INTO founder_questions(name,email,phone,topic,question,consent_publish)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING id,created_at`, [b.name || null,b.email || null,phone,b.topic,b.question,b.consent_publish]);
  track('question_submitted', { topic: b.topic });
  res.status(201).json({ id: rows[0].id, status: 'submitted', created_at: rows[0].created_at });
});

// 6.14 Developer Marketing Efforts Audit enquiry. Separate public intake only; no ratings access.
router.post('/developers/audit-enquiries', limits.submit, requireCaptcha, validate({ body: z.object({
  company: z.string().trim().min(2).max(160), project: z.string().trim().min(2).max(160), contact_name: z.string().trim().min(2).max(100),
  email: email, phone: z.string().trim().min(7).max(24).optional(), goals: z.string().trim().min(20).max(3000), captcha_token: z.string().optional(),
}) }), async (req, res) => {
  const b = req.valid.body;
  await pool.query(`INSERT INTO enquiries(kind,contact,payload) VALUES('developer_audit',$1,$2)`,
    [{ company: b.company, name: b.contact_name, email: b.email, phone: b.phone || null }, { project: b.project, goals: b.goals }]);
  track('developer_enquiry', {});
  res.status(201).json({ submitted: true, message: 'Your audit enquiry has been received. It does not affect ratings.' });
});

// 6.15 Sample report. Only returns a published public preview configured by the team.
router.get('/sample-report', publicCache(300), async (_req, res) => {
  const { rows } = await pool.query(`SELECT value FROM config WHERE key='sample_report' AND is_active ORDER BY version DESC LIMIT 1`);
  if (!rows[0]) throw E.unavailable('The sample report has not been published yet.', 'SAMPLE_REPORT_UNAVAILABLE');
  res.json(rows[0].value);
});

// 6.16 CMS-style public pages; content is populated via migration/seed until admin tooling is approved.
router.get('/pages/:slug', validate({ params: z.object({ slug: slugSchema }) }), publicCache(300), async (req, res) => res.json(await pages.publicPage(req.valid.params.slug)));
router.get('/methodology', publicCache(300), async (_req, res) => res.json(await pages.publicPage('methodology')));
router.get('/independence-policy', publicCache(300), async (_req, res) => res.json(await pages.publicPage('independence-policy')));
router.get('/about', publicCache(300), async (_req, res) => res.json(await pages.publicPage('about')));
router.get('/developers', publicCache(300), async (_req, res) => res.json(await pages.publicPage('developers')));
router.get('/pricing', publicCache(300), async (_req, res) => res.json(await pages.pricing()));
router.get('/legal/:slug', validate({ params: z.object({ slug: z.enum(['privacy','terms','disclaimer']) }) }), publicCache(300), async (req, res) => res.json(await pages.publicPage(req.valid.params.slug)));

module.exports = router;
