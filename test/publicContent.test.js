'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

before(() => h.resetDb());
after(() => h.pool.end());

const get = (path) => h.app().get(path);
const post = (path, body) => h.app().post(path).send(body);

// ───────────── 6.10 Appreciation Calculator ─────────────
test('6.10 appreciation calculator: valid compounding, scenario ordering, disclaimer', async () => {
  const { status, body } = await post('/api/tools/appreciation-calculator', {
    investment_amount: 10000000, // 1 crore
    holding_period_years: 5,
    conservative_rate_pct: 6,
    base_rate_pct: 9,
    optimistic_rate_pct: 12,
  });

  assert.equal(status, 200);
  assert.equal(body.investment_amount, 10000000);
  assert.equal(body.holding_period_years, 5);
  assert.equal(body.is_forecast, false);
  assert.ok(body.disclaimer.includes('illustrations'));

  const cons = body.scenarios.find((s) => s.scenario === 'conservative');
  const base = body.scenarios.find((s) => s.scenario === 'base');
  const opt = body.scenarios.find((s) => s.scenario === 'optimistic');

  assert.ok(cons.projected_value < base.projected_value);
  assert.ok(base.projected_value < opt.projected_value);
  assert.equal(Math.round(10000000 * Math.pow(1.09, 5) * 100) / 100, base.projected_value);
  assert.equal(Math.round((base.projected_value - 10000000) * 100) / 100, base.projected_gain);
});

test('6.10 appreciation calculator: enforces rate ordering and bounds', async () => {
  // Out of order: conservative > base
  const badOrder = await post('/api/tools/appreciation-calculator', {
    investment_amount: 5000000,
    holding_period_years: 3,
    conservative_rate_pct: 10,
    base_rate_pct: 8,
    optimistic_rate_pct: 12,
  });
  assert.equal(badOrder.status, 400);

  // Negative investment
  const badAmount = await post('/api/tools/appreciation-calculator', {
    investment_amount: -500,
    holding_period_years: 3,
    conservative_rate_pct: 5,
    base_rate_pct: 8,
    optimistic_rate_pct: 10,
  });
  assert.equal(badAmount.status, 400);
});

// ───────────── 6.11 Micro-market pages ─────────────
test('6.11 markets list returns all markets with latest sourced price and stale flags', async () => {
  const { status, body } = await get('/api/markets');
  assert.equal(status, 200);
  assert.ok(body.items.length >= 3);
  const dwarka = body.items.find((m) => m.slug === 'dwarka-expressway');
  assert.ok(dwarka);
  assert.equal(dwarka.price_per_sqft, 10800);
  assert.equal(dwarka.stale, false);

  const sohna = body.items.find((m) => m.slug === 'sohna-road');
  assert.ok(sohna);
  assert.equal(sohna.stale, true);
});

test('6.11 market detail by slug returns price history and published projects', async () => {
  const { status, body } = await get('/api/markets/dwarka-expressway');
  assert.equal(status, 200);
  assert.equal(body.market.slug, 'dwarka-expressway');
  assert.ok(body.price_history.length >= 2);
  assert.ok(body.projects.length >= 1);
  assert.ok(body.projects.every((p) => p.developer));

  const notFound = await get('/api/markets/not-a-market');
  assert.equal(notFound.status, 404);
  assert.equal(notFound.body.error.code, 'MARKET_NOT_FOUND');
});

// ───────────── 6.12 Magazine ─────────────
test('6.12 magazine: list issues, issue detail with articles, sample article', async () => {
  const { status, body } = await get('/api/magazine');
  assert.equal(status, 200);
  assert.ok(body.items.length >= 1);
  assert.equal(body.items[0].slug, 'gurgaon-q4-2026');

  const issue = (await get('/api/magazine/issues/gurgaon-q4-2026')).body;
  assert.equal(issue.slug, 'gurgaon-q4-2026');
  assert.ok(issue.articles.length >= 1);

  const article = (await get('/api/magazine/articles/dwarka-expressway-deep-dive')).body;
  assert.equal(article.slug, 'dwarka-expressway-deep-dive');
  assert.ok(article.body.length > 20);
});

test('6.12 magazine subscription: requires email with email consent or phone with WhatsApp consent', async () => {
  const okEmail = await post('/api/magazine/subscribe', {
    email: 'reader@example.com',
    consent_email: true,
  });
  assert.equal(okEmail.status, 201);
  assert.equal(okEmail.body.subscribed, true);

  const okPhone = await post('/api/magazine/subscribe', {
    phone: '+919876543210',
    consent_whatsapp: true,
  });
  assert.equal(okPhone.status, 201);

  const badConsent = await post('/api/magazine/subscribe', {
    email: 'reader2@example.com',
    consent_email: false,
  });
  assert.equal(badConsent.status, 400);
});

test('6.12 magazine physical copy request enquiry', async () => {
  const res = await post('/api/magazine/copy-request', {
    name: 'Vikram Mehta',
    email: 'vikram@example.com',
    phone: '+919876512345',
    issue_slug: 'gurgaon-q4-2026',
    message: 'Please send to DLF Phase 5, Gurgaon.',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.submitted, true);
});

// ───────────── 6.13 Ask the Founder ─────────────
test('6.13 ask the founder: submit question, list published answers with filter and search', async () => {
  const ask = await post('/api/ask-the-founder/questions', {
    name: 'Priya Verma',
    email: 'priya@example.com',
    topic: 'rera',
    question: 'How do I verify if a developer has actually deposited 70% in the RERA escrow account?',
    consent_publish: true,
  });
  assert.equal(ask.status, 201);
  assert.equal(ask.body.status, 'submitted');

  const { status, body } = await get('/api/ask-the-founder');
  assert.equal(status, 200);
  assert.ok(body.items.length >= 1);
  const qNri = body.items.find((q) => q.topic === 'nri');
  assert.ok(qNri);

  const filterTopic = (await get('/api/ask-the-founder?topic=nri')).body;
  assert.ok(filterTopic.items.every((q) => q.topic === 'nri'));

  const search = (await get('/api/ask-the-founder?q=pre-launches')).body;
  assert.ok(search.items.length >= 1);
});

// ───────────── 6.14 Developer Audit Enquiry ─────────────
test('6.14 developers marketing audit enquiry: walled off intake', async () => {
  const res = await post('/api/developers/audit-enquiries', {
    company: 'Skyline Landmark Developers',
    project: 'Skyline Grandeur',
    contact_name: 'Anil Kapoor',
    email: 'anil@skyline.example.com',
    phone: '+919988776655',
    goals: 'We want an objective pre-launch marketing compliance and digital disclosure audit.',
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.submitted, true);
  assert.ok(res.body.message.includes('does not affect ratings'));
});

// ───────────── 6.15 Sample Report ─────────────
test('6.15 sample report: returns published preview metadata and supports PDF download', async () => {
  const { status, body } = await get('/api/sample-report');
  assert.equal(status, 200);
  assert.equal(body.title, 'NextMillion Sample Builder Report Card');
  assert.equal(body.project.name, 'Alpha Horizon Towers');
  assert.equal(body.scores.grade, 'A');

  const pdfRes = await get('/api/sample-report/download');
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers['content-type'], 'application/pdf');
  assert.ok(pdfRes.headers['content-disposition'].includes('NextMillion-Sample-Report-Card.pdf'));
  assert.ok(pdfRes.body.length > 100);
});

// ───────────── 6.16 CMS Content Pages & Pricing ─────────────
test('6.16 CMS content pages and legal routes return published markdown/html copy', async () => {
  const meth = await get('/api/methodology');
  assert.equal(meth.status, 200);
  assert.equal(meth.body.slug, 'methodology');

  const indep = await get('/api/independence-policy');
  assert.equal(indep.status, 200);
  assert.equal(indep.body.slug, 'independence-policy');

  const about = await get('/api/about');
  assert.equal(about.status, 200);
  assert.equal(about.body.slug, 'about');

  const dev = await get('/api/developers');
  assert.equal(dev.status, 200);
  assert.equal(dev.body.slug, 'developers');

  const pricing = await get('/api/pricing');
  assert.equal(pricing.status, 200);
  assert.equal(pricing.body.currency, 'INR');
  assert.equal(pricing.body.full_paise, 199900);

  const privacy = await get('/api/legal/privacy');
  assert.equal(privacy.status, 200);

  const terms = await get('/api/legal/terms');
  assert.equal(terms.status, 200);

  const disc = await get('/api/legal/disclaimer');
  assert.equal(disc.status, 200);
});

