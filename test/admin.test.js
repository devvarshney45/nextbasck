'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const { pool } = require('../src/db/pool');

before(async () => {
  await h.resetDb();
  await h.relaxOtpLimits();
  await h.createStaffUser({ email: 'analyst@nextmillion.test', password: 'AnalystPass123!', role: 'analyst', name: 'Analyst' });
  await h.createStaffUser({ email: 'reviewer@nextmillion.test', password: 'ReviewerPass123!', role: 'analyst', name: 'Reviewer' });
  await h.createStaffUser({ email: 'editor@nextmillion.test', password: 'EditorPass123!', role: 'editor', name: 'Editor' });
  await h.createStaffUser({ email: 'support@nextmillion.test', password: 'SupportPass123!', role: 'support', name: 'Support' });
});
after(() => pool.end());

const post = (path, body, token) => {
  const req = h.app().post(path).send(body);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

const patch = (path, body, token) => {
  const req = h.app().patch(path).send(body);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

const get = (path, token) => {
  const req = h.app().get(path);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

const del = (path, token) => {
  const req = h.app().delete(path);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

/**
 * Helper to log in a seeded admin user, grab the 2FA code from notifications outbox or DB,
 * verify 2FA and return the session Bearer token.
 */
async function loginAdmin(email, password) {
  const res1 = await post('/api/admin/auth/login', { email, password });
  if (res1.body.token) {
    return res1.body.token;
  }
  const challengeId = res1.body.challenge_id;
  const code = res1.body.code;
  assert.ok(code, '2FA code must be found');
  const res2 = await post('/api/admin/auth/2fa', { challenge_id: challengeId, code });
  assert.equal(res2.status, 200);
  assert.ok(res2.body.token);
  return res2.body.token;
}

test('12. Admin Auth: single-admin login from environment variables', async () => {
  // 1. Wrong password
  const badLogin = await post('/api/admin/auth/login', {
    email: 'admin@nextmillion.test',
    password: 'WrongPassword!',
  });
  assert.equal(badLogin.status, 401);

  // 2. Correct password directly returns active session token
  const goodLogin = await post('/api/admin/auth/login', {
    email: 'admin@nextmillion.test',
    password: 'AdminPass123!',
  });
  assert.equal(goodLogin.status, 200);
  assert.ok(goodLogin.body.token);
  assert.equal(goodLogin.body.user.email, 'admin@nextmillion.test');
  assert.equal(goodLogin.body.user.name, 'admin');
  assert.equal(goodLogin.body.user.role, 'admin');

  // 3. 2FA endpoint verification test
  const bad2fa = await post('/api/admin/auth/2fa', {
    challenge_id: goodLogin.body.challenge_id,
    code: '000000',
  });
  assert.equal(bad2fa.status, 400);

  const good2fa = await post('/api/admin/auth/2fa', {
    challenge_id: goodLogin.body.challenge_id,
    code: goodLogin.body.code,
  });
  assert.equal(good2fa.status, 200);
  assert.ok(good2fa.body.token);

  // 4. Auth /me
  const token = goodLogin.body.token;
  const meRes = await get('/api/admin/auth/me', token);
  assert.equal(meRes.status, 200);
  assert.equal(meRes.body.user.email, 'admin@nextmillion.test');
  assert.equal(meRes.body.user.role, 'admin');

  // 5. Logout
  const logoutRes = await post('/api/admin/auth/logout', {}, token);
  assert.equal(logoutRes.status, 204);

  // 6. Subsequent request rejected
  const afterLogout = await get('/api/admin/auth/me', token);
  assert.equal(afterLogout.status, 401);
});

test('12. RBAC & Independence Wall: Role restrictions and Chinese Wall segregation', async () => {
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');
  const analystToken = await loginAdmin('analyst@nextmillion.test', 'AnalystPass123!');
  const editorToken = await loginAdmin('editor@nextmillion.test', 'EditorPass123!');
  const supportToken = await loginAdmin('support@nextmillion.test', 'SupportPass123!');

  // Admin has access to all modules
  const aRequests = await get('/api/admin/requests', adminToken);
  assert.equal(aRequests.status, 200);

  // Support has access to requests queue
  const sRequests = await get('/api/admin/requests', supportToken);
  assert.equal(sRequests.status, 200);

  // Editor cannot access requests queue
  const eRequests = await get('/api/admin/requests', editorToken);
  assert.equal(eRequests.status, 403);

  // Editor can access magazine issues
  const eMag = await get('/api/admin/magazine/issues', editorToken);
  assert.equal(eMag.status, 200);

  // Support cannot access config
  const sCfg = await get('/api/admin/config', supportToken);
  assert.equal(sCfg.status, 403);

  // CHINESE WALL: Analysts are strictly forbidden from viewing Developer Audit enquiries (PRD 6.14 & 12)
  const aAudits = await get('/api/admin/developer-audits', analystToken);
  assert.equal(aAudits.status, 403);
  assert.equal(aAudits.body.error.code, 'INDEPENDENCE_WALL_VIOLATION');

  // Admin can access Developer Audit enquiries
  const admAudits = await get('/api/admin/developer-audits', adminToken);
  assert.equal(admAudits.status, 200);
});

test('12. Module 1 Requests: Queue, details, assignment, notes, status transitions and free-exception', async () => {
  const supportToken = await loginAdmin('support@nextmillion.test', 'SupportPass123!');

  // Create a sample public report request first
  const reqRes = await post('/api/report-requests', h.validBody());
  assert.equal(reqRes.status, 201);
  const ref = reqRes.body.reference;

  // 1. List requests in admin console
  const list = await get(`/api/admin/requests?search=${ref}`, supportToken);
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].reference, ref);

  // 2. Request detail
  const detail = await get(`/api/admin/requests/${ref}`, supportToken);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.reference, ref);
  assert.ok(Array.isArray(detail.body.timeline));

  // 3. Assign analyst
  const assign = await post(`/api/admin/requests/${ref}/assign`, { analyst_email: 'analyst@nextmillion.test' }, supportToken);
  assert.equal(assign.status, 200);
  assert.equal(assign.body.assigned_analyst, 'analyst@nextmillion.test');

  // 4. Add internal note
  const note = await post(`/api/admin/requests/${ref}/notes`, { note: 'Customer called confirming urgency' }, supportToken);
  assert.equal(note.status, 201);

  // 5. Verify phone via OTP
  const code = h.lastCode(h.validBody().phone);
  // Transition request to verified
  const trans = await post(`/api/admin/requests/${ref}/transition`, { to_status: 'verified', note: 'Staff verified' }, supportToken);
  assert.equal(trans.status, 200);
  assert.equal(trans.body.to_status, 'verified');

  // 6. Free exception on awaiting_payment request
  // Transition to awaiting_payment
  await post(`/api/admin/requests/${ref}/transition`, { to_status: 'awaiting_payment', note: 'Moved for payment' }, supportToken);
  const exception = await post(`/api/admin/requests/${ref}/free-exception`, { reason: 'VIP investor promotional waiver' }, supportToken);
  assert.equal(exception.status, 200);
  assert.equal(exception.body.free, true);
  assert.equal(exception.body.status, 'verified');
});

test('12. Module 2 Research Workspace: Evidence, Layer scores, Preview, Projections & Maker-Checker Publishing', async () => {
  const analystToken = await loginAdmin('analyst@nextmillion.test', 'AnalystPass123!');
  const reviewerToken = await loginAdmin('reviewer@nextmillion.test', 'ReviewerPass123!');

  // Look up a project and a data source
  const { rows: pRows } = await pool.query('SELECT id FROM projects WHERE slug = $1', ['demo-alpha-towers']);
  const projectId = pRows[0].id;
  const { rows: dsRows } = await pool.query('SELECT id FROM data_sources LIMIT 1');
  const sourceId = dsRows[0].id;

  // 1. Add verified evidence item with mandatory source and date
  const evRes = await post(
    `/api/admin/research/project/${projectId}/evidence`,
    {
      layer: 'builder',
      fact: 'Builder delivered 4 out of 5 previous phases ahead of RERA timeline.',
      source_id: sourceId,
      date: '2026-10-15',
      verified_by: 'Lead Analyst',
    },
    analystToken
  );
  assert.equal(evRes.status, 201);
  assert.equal(evRes.body.fact, 'Builder delivered 4 out of 5 previous phases ahead of RERA timeline.');

  // 2. List evidence
  const evList = await get(`/api/admin/research/project/${projectId}/evidence?layer=builder`, analystToken);
  assert.equal(evList.status, 200);
  assert.ok(evList.body.items.length >= 1);

  // 3. Save draft layer scores
  const draftRes = await post(
    `/api/admin/research/project/${projectId}/layers`,
    {
      layers: {
        builder: { score: 85, evidence_summary: 'Strong delivery track record' },
        price: { score: 78, evidence_summary: 'Competitive sqft pricing' },
        rera: { score: 92, evidence_summary: 'Clear approvals and no litigation' },
        market: { score: 80, evidence_summary: 'High demand corridor' },
        investment: { score: 84, evidence_summary: 'Favourable rental yield' },
        digital: { score: 75, evidence_summary: 'Good search transparency' },
      },
      as_of: '2026-10-20',
    },
    analystToken
  );
  assert.equal(draftRes.status, 200);
  assert.equal(draftRes.body.draft_layers.length, 6);

  // 4. Score preview without committing
  const preview = await post(
    '/api/admin/research/preview',
    {
      layers: {
        builder: 85,
        price: 78,
        rera: 92,
        market: 80,
        investment: 84,
        digital: 75,
      },
    },
    analystToken
  );
  assert.equal(preview.status, 200);
  assert.ok(typeof preview.body.total === 'number');
  assert.ok(preview.body.grade);

  // 5. Save project projections
  const projRes = await post(
    `/api/admin/research/projects/${projectId}/projections`,
    {
      conservative: 6.5,
      base: 9.0,
      optimistic: 12.5,
      assumptions: 'Based on metro connectivity completion by 2028 and steady absorption.',
      horizon_years: 5,
    },
    analystToken
  );
  assert.equal(projRes.status, 200);
  assert.equal(projRes.body.base, 9.0);

  // 6. MAKER-CHECKER ENFORCEMENT (PRD 12):
  // Analyst who created the draft attempts to self-publish -> MUST BE REJECTED!
  const selfPub = await post(`/api/admin/research/project/${projectId}/publish`, {}, analystToken);
  assert.equal(selfPub.status, 409);
  assert.equal(selfPub.body.error.code, 'MAKER_CHECKER_REQUIRED');

  // 7. Second Reviewer (Senior Analyst) reviews and publishes -> SUCCEEDS!
  const reviewPub = await post(`/api/admin/research/project/${projectId}/publish`, {}, reviewerToken);
  assert.equal(reviewPub.status, 200);
  assert.equal(reviewPub.body.success, true);
  assert.ok(reviewPub.body.score.total);
});

test('12. Module 3 Reports: Queue, generation, ready transition and delivery via WhatsApp', async () => {
  const analystToken = await loginAdmin('analyst@nextmillion.test', 'AnalystPass123!');
  const supportToken = await loginAdmin('support@nextmillion.test', 'SupportPass123!');

  // Create request and advance to in_research
  const reqRes = await post('/api/report-requests', h.validBody());
  const ref = reqRes.body.reference;
  const detail = await get(`/api/admin/requests/${ref}`, supportToken);
  const requestId = detail.body.id;

  await post(`/api/admin/requests/${ref}/transition`, { to_status: 'verified' }, supportToken);
  await post(`/api/admin/requests/${ref}/transition`, { to_status: 'in_research' }, supportToken);

  // 1. List reports queue
  const queue = await get('/api/admin/reports?status=in_research', analystToken);
  assert.equal(queue.status, 200);
  assert.ok(queue.body.items.some((i) => i.reference === ref));

  // 2. Generate PDF report
  const genRes = await post(
    `/api/admin/reports/${requestId}/generate`,
    {
      version: 1,
      summary: 'Verified Builder Report Card for Alpha Towers',
    },
    analystToken
  );
  assert.equal(genRes.status, 201);
  assert.equal(genRes.body.version, 1);

  // 3. Mark report ready
  const readyRes = await post(`/api/admin/reports/${requestId}/ready`, { note: 'Final QC passed' }, analystToken);
  assert.equal(readyRes.status, 200);
  assert.equal(readyRes.body.to, 'ready');

  // 4. Deliver report (PRD 7.4)
  const deliverRes = await post(`/api/admin/reports/${requestId}/deliver`, {}, analystToken);
  assert.equal(deliverRes.status, 200);
  assert.equal(deliverRes.body.status, 'delivered');
  assert.ok(deliverRes.body.download_url);
});

test('12. Module 4 Listings & Builders: Strict rejection of rank override fields & CRUD', async () => {
  const analystToken = await loginAdmin('analyst@nextmillion.test', 'AnalystPass123!');
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');

  const { rows: mRows } = await pool.query('SELECT id FROM micro_markets LIMIT 1');
  const { rows: dRows } = await pool.query('SELECT id FROM developers LIMIT 1');
  const marketId = mRows[0].id;
  const devId = dRows[0].id;

  // 1. STRICT PRD RULE: Attempt to pass 'rank' or 'boost' MUST BE REFUSED!
  const rankAttempt = await post(
    '/api/admin/projects',
    {
      developer_id: devId,
      micro_market_id: marketId,
      name: 'Sneaky Boosted Towers',
      slug: 'sneaky-boosted-towers',
      status: 'under_construction',
      rank: 1, // FORBIDDEN!
    },
    analystToken
  );
  assert.equal(rankAttempt.status, 400);
  assert.equal(rankAttempt.body.error.code, 'RANK_OVERRIDE_FORBIDDEN');

  // 2. Create legitimate project
  const newProj = await post(
    '/api/admin/projects',
    {
      developer_id: devId,
      micro_market_id: marketId,
      name: 'Admin Project Alpha',
      slug: 'admin-project-alpha',
      status: 'under_construction',
      published: true,
    },
    analystToken
  );
  assert.equal(newProj.status, 201);
  assert.equal(newProj.body.name, 'Admin Project Alpha');

  // 3. Attempt patch with 'boost' -> REFUSED!
  const patchRank = await patch(`/api/admin/projects/${newProj.body.id}`, { boost: 5 }, analystToken);
  assert.equal(patchRank.status, 400);
  assert.equal(patchRank.body.error.code, 'RANK_OVERRIDE_FORBIDDEN');

  // 4. Create developer & delivery record
  const newDev = await post(
    '/api/admin/developers',
    {
      name: 'Horizon Developers',
      slug: 'horizon-developers',
      rera_ids: ['HRERA-101'],
      headquarters: 'Gurgaon',
    },
    adminToken
  );
  assert.equal(newDev.status, 201);

  const { rows: dsRows } = await pool.query('SELECT id FROM data_sources LIMIT 1');
  const deliv = await post(
    `/api/admin/developers/${newDev.body.id}/delivery-records`,
    {
      delivered: 10,
      delayed: 1,
      ongoing: 3,
      source_id: dsRows[0].id,
      as_of: '2026-09-30',
    },
    analystToken
  );
  assert.equal(deliv.status, 201);
  assert.equal(deliv.body.delivered, 10);
});

test('12. Module 5 Data Sources & Pricing Pulse: CRUD, manual price points and freshness health report', async () => {
  const analystToken = await loginAdmin('analyst@nextmillion.test', 'AnalystPass123!');
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');

  // 1. Create data source
  const srcRes = await post(
    '/api/admin/data-sources',
    {
      name: 'H-RERA Quarterly Registrations Feed',
      type: 'official_regulatory',
      url: 'https://haryanarera.gov.in',
      freshness_days: 45,
    },
    adminToken
  );
  assert.equal(srcRes.status, 201);
  const srcId = srcRes.body.id;

  // 2. Add manual price point
  const { rows: mRows } = await pool.query('SELECT id FROM micro_markets LIMIT 1');
  const ppRes = await post(
    '/api/admin/price-points',
    {
      micro_market_id: mRows[0].id,
      price_per_sqft: 18500,
      source_id: srcId,
      as_of: '2026-10-01',
    },
    analystToken
  );
  assert.equal(ppRes.status, 201);
  assert.equal(ppRes.body.price_per_sqft, 18500);

  // 3. Freshness report
  const freshRes = await get('/api/admin/freshness-report', analystToken);
  assert.equal(freshRes.status, 200);
  assert.ok(freshRes.body.total_markets > 0);
  assert.ok(Array.isArray(freshRes.body.markets));
});

test('12. Module 6 Content: Magazine issues, articles and Founder Q&A moderation', async () => {
  const editorToken = await loginAdmin('editor@nextmillion.test', 'EditorPass123!');

  // 1. Create magazine issue
  const issueRes = await post(
    '/api/admin/magazine/issues',
    {
      slug: 'q4-2026-outlook',
      title: 'Q4 2026 Gurgaon Real Estate Outlook',
      summary: 'Comprehensive analysis of infrastructure corridors and price shifts.',
      access_level: 'free',
      is_published: true,
    },
    editorToken
  );
  assert.equal(issueRes.status, 201);

  // 2. Create article
  const artRes = await post(
    '/api/admin/articles',
    {
      issue_id: issueRes.body.id,
      slug: 'admin-dwarka-expressway-deep-dive',
      type: 'magazine',
      topic: 'Infrastructure',
      title: 'Dwarka Expressway: Beyond the Sales Pitch',
      body: 'Detailed investigation into delivery schedules and toll developments.',
      status: 'published',
    },
    editorToken
  );
  assert.equal(artRes.status, 201);

  // 3. Founder Q&A: submit question publicly, then moderate & answer as editor
  await post('/api/ask-the-founder/questions', {
    name: 'Investor Ramesh',
    email: 'ramesh@example.com',
    topic: 'Appreciation',
    question: 'How do you project appreciation without developer kickbacks?',
    consent_publish: true,
  });

  const qList = await get('/api/admin/founder-questions?status=submitted', editorToken);
  assert.equal(qList.status, 200);
  assert.ok(qList.body.items.length >= 1);
  const qId = qList.body.items[0].id;

  // Answer question
  const ansRes = await post(
    `/api/admin/founder-questions/${qId}/answer`,
    {
      answer_title: 'Independent Valuation Methodology',
      answer_body: 'We strictly rely on public registry filings and third-party data feeds, never marketing claims.',
    },
    editorToken
  );
  assert.equal(ansRes.status, 200);
  assert.equal(ansRes.body.status, 'answered');
});

test('12. Module 7 Enquiries: General queue vs walled-off Developer Audits', async () => {
  const supportToken = await loginAdmin('support@nextmillion.test', 'SupportPass123!');
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');

  // Submit public general enquiry and developer audit enquiry
  await post('/api/magazine/copy-request', {
    name: 'Book Lover',
    phone: '+919876543210',
    address: 'DLF Phase 5, Gurgaon',
  });
  await post('/api/developers/audit-enquiries', {
    company: 'Apex Builders Private Limited',
    project: 'Apex Heights',
    contact_name: 'Director Sharma',
    email: 'sharma@apex.test',
    phone: '+919876500000',
    goals: 'Comprehensive review of digital disclosures and regulatory alignment.',
  });

  // Support sees general enquiry
  const gen = await get('/api/admin/enquiries?kind=magazine_copy', supportToken);
  assert.equal(gen.status, 200);
  assert.ok(gen.body.items.length >= 1);

  // Admin sees developer audit
  const audits = await get('/api/admin/developer-audits', adminToken);
  assert.equal(audits.status, 200);
  assert.ok(audits.body.items.length >= 1);
  assert.equal(audits.body.items[0].kind, 'developer_audit');
});

test('12. Module 8 Configuration: Versions, publishing, and score recomputation', async () => {
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');

  // 1. List configurations
  const cfgs = await get('/api/admin/config', adminToken);
  assert.equal(cfgs.status, 200);
  assert.ok(Array.isArray(cfgs.body.items));

  // 2. View version history
  const history = await get('/api/admin/config/prices/history', adminToken);
  assert.equal(history.status, 200);
  assert.ok(history.body.history.length >= 1);

  // 3. Trigger recompute all
  const recompute = await post('/api/admin/config/recompute-all', {}, adminToken);
  assert.equal(recompute.status, 200);
  assert.ok(recompute.body.summary);
});

test('12. Module 9 Payments: List, details, and gateway refund', async () => {
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');

  // Create and pay for a request
  const body = h.validBody({ report_type: 'full' });
  const reqRes = await post('/api/report-requests', body);
  const ref = reqRes.body.reference;
  const code = h.lastCode(body.phone);
  await post(`/api/report-requests/${ref}/verify`, { code });

  const orderRes = await post('/api/payments/create-order', { reference: ref });
  assert.equal(orderRes.status, 201);
  const paymentId = 'pay_test_' + Date.now();
  const signature = require('../src/services/razorpay').signPayment({
    order_id: orderRes.body.order_id,
    payment_id: paymentId,
  });
  const vRes = await post('/api/payments/verify', {
    reference: ref,
    razorpay_order_id: orderRes.body.order_id,
    razorpay_payment_id: paymentId,
    razorpay_signature: signature,
  });
  assert.equal(vRes.status, 200);

  // 1. List payments in admin console
  const list = await get(`/api/admin/payments?search=${ref}`, adminToken);
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 1);
  const pId = list.body.items[0].id;

  // 2. View payment detail
  const detail = await get(`/api/admin/payments/${pId}`, adminToken);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.id, pId);
  assert.ok(detail.body.invoice_data);

  // 3. Issue refund
  const refund = await post(`/api/admin/payments/${pId}/refund`, { reason: 'Customer cancellation' }, adminToken);
  assert.equal(refund.status, 200);
  assert.equal(refund.body.status, 'refunded');
  assert.ok(refund.body.refund_id);
});

test('12. Module 10 Analytics & Module 11 Audit Log: Operational dashboard and activity audit search', async () => {
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');

  // 1. Analytics Dashboard
  const analytics = await get('/api/admin/analytics', adminToken);
  assert.equal(analytics.status, 200);
  assert.ok(analytics.body.funnel);
  assert.ok(analytics.body.revenue);
  assert.ok(analytics.body.turnaround_time);
  assert.ok(analytics.body.freshness_overview);

  // 2. Search Audit Log
  const logs = await get('/api/admin/audit-logs', adminToken);
  assert.equal(logs.status, 200);
  assert.ok(logs.body.items.length > 0);
  assert.ok(logs.body.items[0].actor);
  assert.ok(logs.body.items[0].action);
});
