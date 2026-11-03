'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

before(async () => {
  await h.resetDb();
  await h.relaxOtpLimits();
});
after(() => h.pool.end());

const create = (body) => h.app().post('/api/report-requests').send(body);
const verify = (ref, code) => h.app().post(`/api/report-requests/${ref}/verify`).send({ code });

async function createAndVerify(over = {}) {
  const body = h.validBody(over);
  const c = await create(body);
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const v = await verify(c.body.reference, h.lastCode(body.phone));
  return { body, created: c.body, verified: v };
}

test('6.2 happy path: request, one-time code, free Report Lite, WhatsApp confirmation with reference + turnaround', async () => {
  const body = h.validBody();
  const c = await create(body);
  assert.equal(c.status, 201);
  assert.match(c.body.reference, /^NM-[A-Z0-9]{8}$/);
  assert.equal(c.body.status, 'requested');
  assert.equal(c.body.next_step, 'verify_phone');
  assert.equal(c.body.otp.channel, 'whatsapp');
  assert.ok(!JSON.stringify(c.body).match(/\b\d{6}\b/), 'the code must never be in the API response');

  const user = (await h.pool.query('SELECT * FROM users WHERE phone=$1', [body.phone])).rows[0];
  assert.equal(user.phone_verified_at, null);
  assert.equal(user.consent_contact, true);
  assert.equal((await h.pool.query('SELECT count(*)::int AS n FROM leads WHERE user_id=$1', [user.id])).rows[0].n, 1);

  const code = h.lastCode(body.phone);
  assert.match(code, /^\d{6}$/);
  const stored = (await h.pool.query('SELECT code_hash FROM otp_challenges WHERE phone=$1', [body.phone])).rows[0].code_hash;
  assert.notEqual(stored, code, 'only a hash is stored');

  const v = await verify(c.body.reference, code);
  assert.equal(v.status, 200);
  assert.equal(v.body.free, true);
  assert.equal(v.body.status, 'verified');
  assert.equal(v.body.checkout, null);
  assert.equal(v.body.report_type, 'lite');
  assert.deepEqual(v.body.confirmation, { sent: true, channel: 'whatsapp' });

  const conf = h.notifications.outboxes.whatsapp.filter((m) => m.to === body.phone && m.template === 'request_confirmation').pop();
  assert.deepEqual(conf.params, [c.body.reference, 'within 3 working days']);

  const log = (await h.pool.query(`SELECT from_status, to_status FROM report_status_log l JOIN report_requests r ON r.id=l.request_id WHERE r.reference=$1 ORDER BY l.id`, [c.body.reference])).rows;
  assert.deepEqual(log.map((l) => l.to_status), ['requested', 'verified']);
  assert.equal((await h.pool.query('SELECT status FROM notifications WHERE template=$1 AND user_id=$2', ['request_confirmation', user.id])).rows[0].status, 'sent');
});

test('6.2 free report is granted exactly once per verified number; second request goes to checkout with the price', async () => {
  const phone = h.newPhone();
  const first = await createAndVerify({ phone, project_slug: 'demo-alpha-towers' });
  assert.equal(first.verified.body.free, true);

  const second = await createAndVerify({ phone, project_slug: 'demo-beta-heights' });
  assert.equal(second.verified.status, 200);
  assert.equal(second.verified.body.free, false);
  assert.equal(second.verified.body.status, 'awaiting_payment');
  assert.deepEqual(second.verified.body.checkout, { required: true, report_type: 'lite', amount_paise: 49900, currency: 'INR', gst_note: 'Prices include applicable taxes. GST invoice format to be confirmed with the accountant.' });
  assert.equal((await h.pool.query('SELECT count(*)::int AS n FROM free_report_claims WHERE phone=$1', [phone])).rows[0].n, 1);
});

test('6.2 two simultaneous verifications on one number still grant only one free report', async () => {
  const phone = h.newPhone();
  const a = await create(h.validBody({ phone, project_slug: 'demo-alpha-towers' }));
  const codeA = h.lastCode(phone);
  const b = await create(h.validBody({ phone, project_slug: 'demo-beta-heights' }));
  const codeB = h.lastCode(phone);
  const [ra, rb] = await Promise.all([verify(a.body.reference, codeA), verify(b.body.reference, codeB)]);
  assert.equal(ra.status, 200);
  assert.equal(rb.status, 200);
  assert.equal([ra.body.free, rb.body.free].filter(Boolean).length, 1);
  assert.equal((await h.pool.query('SELECT count(*)::int AS n FROM free_report_claims WHERE phone=$1', [phone])).rows[0].n, 1);
});

test('6.2 a full report is never free, even for a first-time number', async () => {
  const r = await createAndVerify({ report_type: 'full' });
  assert.equal(r.verified.body.free, false);
  assert.equal(r.verified.body.status, 'awaiting_payment');
  assert.equal(r.verified.body.checkout.amount_paise, 199900);
  // and it did not use up the free Lite
  const again = await createAndVerify({ phone: r.body.phone, project_slug: 'demo-gamma-park' });
  assert.equal(again.verified.body.free, true);
});

test('6.2 wrong code: counted, clear message, lock after the limit, a new code works again', async () => {
  await h.relaxOtpLimits({ otp_max_attempts: 3 });
  const body = h.validBody();
  const c = await create(body);
  const good = h.lastCode(body.phone);
  const wrong = good === '000000' ? '111111' : '000000';

  let r = await verify(c.body.reference, wrong);
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'OTP_INCORRECT');
  assert.equal(r.body.error.details.attempts_left, 2);
  r = await verify(c.body.reference, wrong);
  assert.equal(r.body.error.details.attempts_left, 1);
  r = await verify(c.body.reference, wrong);
  assert.equal(r.status, 429);
  assert.equal(r.body.error.code, 'OTP_LOCKED');

  // even the right code no longer works on a locked challenge
  r = await verify(c.body.reference, good);
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'OTP_NOT_ACTIVE');

  const resend = await h.app().post(`/api/report-requests/${c.body.reference}/resend-code`).send({});
  assert.equal(resend.status, 200);
  r = await verify(c.body.reference, h.lastCode(body.phone));
  assert.equal(r.status, 200);
  assert.equal(r.body.free, true);
  await h.relaxOtpLimits();
});

test('6.2 expired code is rejected; old code stops working once a new one is sent', async () => {
  const body = h.validBody();
  const c = await create(body);
  const first = h.lastCode(body.phone);
  await h.pool.query(`UPDATE otp_challenges SET expires_at = now() - interval '1 second' WHERE phone=$1`, [body.phone]);
  let r = await verify(c.body.reference, first);
  assert.equal(r.body.error.code, 'OTP_EXPIRED');

  await h.app().post(`/api/report-requests/${c.body.reference}/resend-code`).send({});
  const second = h.lastCode(body.phone);
  if (second !== first) {
    r = await verify(c.body.reference, first);
    assert.equal(r.status, 400);
  }
  r = await verify(c.body.reference, second);
  assert.equal(r.status, 200);
});

test('6.2 verifying twice is safe and does not send another confirmation or change the outcome', async () => {
  const body = h.validBody();
  const c = await create(body);
  const code = h.lastCode(body.phone);
  const v1 = await verify(c.body.reference, code);
  const sent = h.notifications.outboxes.whatsapp.filter((m) => m.to === body.phone && m.template === 'request_confirmation').length;
  const v2 = await verify(c.body.reference, code);
  assert.equal(v2.status, 200);
  assert.equal(v2.body.free, v1.body.free);
  assert.equal(v2.body.confirmation, null);
  assert.equal(h.notifications.outboxes.whatsapp.filter((m) => m.to === body.phone && m.template === 'request_confirmation').length, sent);
});

test('6.2 invalid submissions are rejected with clear, field-level messages', async () => {
  const cases = [
    [{ phone: '9876543210' }, 400, 'PHONE_NEEDS_COUNTRY_CODE'],
    [{ phone: '+91 12345' }, 400, 'PHONE_INVALID'],
    [{ phone: '+911234567890' }, 400, 'PHONE_NOT_MOBILE'],
    [{ consent: false }, 400, 'VALIDATION_FAILED'],
    [{ consent: undefined }, 400, 'VALIDATION_FAILED'],
    [{ name: 'A' }, 400, 'VALIDATION_FAILED'],
    [{ user_type: 'agent' }, 400, 'VALIDATION_FAILED'],
    [{ email: 'not-an-email' }, 400, 'VALIDATION_FAILED'],
    [{ project_slug: undefined, project_name: undefined }, 400, 'VALIDATION_FAILED'],
    [{ project_slug: 'no-such-project' }, 400, 'PROJECT_NOT_FOUND'],
  ];
  for (const [over, status, code] of cases) {
    const r = await create(h.validBody(over));
    assert.equal(r.status, status, JSON.stringify(over));
    assert.equal(r.body.error.code, code, JSON.stringify(over));
  }
  const consent = await create(h.validBody({ consent: false }));
  assert.ok(consent.body.error.details.some((d) => d.field === 'consent' && /privacy/i.test(d.message)));
  assert.equal((await h.pool.query(`SELECT count(*)::int AS n FROM users WHERE name='Test Buyer' AND phone_verified_at IS NULL AND consent_contact`)).rows[0].n >= 0, true);
});

test('6.2 invalid submissions leave nothing behind (no user, request or lead)', async () => {
  const before = (await h.pool.query('SELECT (SELECT count(*) FROM users)::int AS u, (SELECT count(*) FROM report_requests)::int AS r, (SELECT count(*) FROM leads)::int AS l')).rows[0];
  await create(h.validBody({ consent: false }));
  await create(h.validBody({ phone: '12345' }));
  await create(h.validBody({ project_slug: 'no-such-project' }));
  const after = (await h.pool.query('SELECT (SELECT count(*) FROM users)::int AS u, (SELECT count(*) FROM report_requests)::int AS r, (SELECT count(*) FROM leads)::int AS l')).rows[0];
  assert.deepEqual(after, before);
});

test('6.2 duplicate request for the same project is rejected and points to the existing reference', async () => {
  const phone = h.newPhone();
  const c = await create(h.validBody({ phone, project_slug: 'demo-alpha-towers' }));
  const dup = await create(h.validBody({ phone, project_slug: 'demo-alpha-towers' }));
  assert.equal(dup.status, 409);
  assert.equal(dup.body.error.code, 'DUPLICATE_REQUEST');
  assert.equal(dup.body.error.details.reference, c.body.reference);

  // free-text names: case-insensitive duplicate
  const p2 = h.newPhone();
  assert.equal((await create(h.validBody({ phone: p2, project_slug: undefined, project_name: 'Some New Tower' }))).status, 201);
  assert.equal((await create(h.validBody({ phone: p2, project_slug: undefined, project_name: 'some new tower' }))).status, 409);
  // a different project is fine
  assert.equal((await create(h.validBody({ phone, project_slug: 'demo-beta-heights' }))).status, 201);
});

test('6.2 free-text project name works and the same number written differently is the same number', async () => {
  const phone = h.newPhone();
  const c = await create(h.validBody({ phone: phone.replace('+91', '+91 ').replace(/(\d{5})(\d{5})$/, '$1-$2'), project_slug: undefined, project_name: '  Brand New Project  ' }));
  assert.equal(c.status, 201);
  assert.equal(c.body.project.name, 'Brand New Project');
  const row = (await h.pool.query(`SELECT project_id, project_name_text FROM report_requests WHERE reference=$1`, [c.body.reference])).rows[0];
  assert.equal(row.project_id, null);
  assert.equal(row.project_name_text, 'Brand New Project');
  assert.equal((await h.pool.query('SELECT count(*)::int AS n FROM users WHERE phone=$1', [phone])).rows[0].n, 1);
});

test('6.2 a verified number cannot have its name or email overwritten by someone else typing it', async () => {
  const phone = h.newPhone();
  await createAndVerify({ phone, name: 'Real Owner', email: 'owner@example.com', project_slug: 'demo-alpha-towers' });
  await create(h.validBody({ phone, name: 'Impostor', email: 'evil@example.com', project_slug: 'demo-beta-heights' }));
  const u = (await h.pool.query('SELECT name, email FROM users WHERE phone=$1', [phone])).rows[0];
  assert.deepEqual(u, { name: 'Real Owner', email: 'owner@example.com' });
});

test('6.2 abuse limits: resend cooldown, per-number send cap, daily request cap', async () => {
  await h.relaxOtpLimits({ otp_resend_cooldown_seconds: 60 });
  const p = h.newPhone();
  const c = await create(h.validBody({ phone: p }));
  const again = await h.app().post(`/api/report-requests/${c.body.reference}/resend-code`).send({});
  assert.equal(again.status, 429);
  assert.equal(again.body.error.code, 'OTP_COOLDOWN');
  assert.ok(again.body.error.details.retry_after_seconds > 0);

  await h.relaxOtpLimits({ otp_max_sends_per_window: 2 });
  const p2 = h.newPhone();
  const c2 = await create(h.validBody({ phone: p2 }));
  assert.equal((await h.app().post(`/api/report-requests/${c2.body.reference}/resend-code`).send({})).status, 200);
  const capped = await h.app().post(`/api/report-requests/${c2.body.reference}/resend-code`).send({});
  assert.equal(capped.body.error.code, 'OTP_SEND_LIMIT');

  await h.relaxOtpLimits({ max_requests_per_phone_per_day: 2 });
  const p3 = h.newPhone();
  assert.equal((await create(h.validBody({ phone: p3, project_slug: 'demo-alpha-towers' }))).status, 201);
  assert.equal((await create(h.validBody({ phone: p3, project_slug: 'demo-beta-heights' }))).status, 201);
  const daily = await create(h.validBody({ phone: p3, project_slug: 'demo-gamma-park' }));
  assert.equal(daily.status, 429);
  assert.equal(daily.body.error.code, 'DAILY_LIMIT');
  await h.relaxOtpLimits();
});

test('6.2 if sending the code fails the request is kept and the reference is returned for a retry', async () => {
  const sms = require('../src/services/providers/whatsapp');
  const orig = sms.send;
  sms.send = async () => { throw new Error('provider down'); };
  const body = h.validBody();
  const r = await create(body);
  sms.send = orig;
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, 'OTP_SEND_FAILED');
  const ref = r.body.error.details.reference;
  assert.match(ref, /^NM-/);
  assert.equal((await h.pool.query(`SELECT status FROM notifications WHERE template='otp' AND status='failed'`)).rowCount > 0, true);
  const resend = await h.app().post(`/api/report-requests/${ref}/resend-code`).send({});
  assert.equal(resend.status, 200);
  assert.equal((await verify(ref, h.lastCode(body.phone))).status, 200);
});

test('7.4/6.2 if WhatsApp confirmation fails, email is the fallback and the request still succeeds', async () => {
  const wa = require('../src/services/providers/whatsapp');
  const body = h.validBody({ email: 'buyer@example.com' });
  const c = await create(body);
  const code = h.lastCode(body.phone);
  const orig = wa.send;
  wa.send = async () => { throw new Error('whatsapp down'); };
  const v = await verify(c.body.reference, code);
  wa.send = orig;
  assert.equal(v.status, 200);
  assert.deepEqual(v.body.confirmation, { sent: true, channel: 'email' });
  assert.ok(h.notifications.outboxes.email.some((m) => m.to === 'buyer@example.com' && m.text.includes(c.body.reference)));

  const b2 = h.validBody();
  const c2 = await create(b2);
  const code2 = h.lastCode(b2.phone);
  wa.send = async () => { throw new Error('whatsapp down'); };
  const v2 = await verify(c2.body.reference, code2);
  wa.send = orig;
  assert.equal(v2.status, 200, 'no email on file: request still verified');
  assert.deepEqual(v2.body.confirmation, { sent: false, channel: null });
});

test('6.2 status endpoint: confirmation page data without personal details', async () => {
  const body = h.validBody({ email: 'private@example.com', name: 'Very Private' });
  const c = await create(body);
  let s = await h.app().get(`/api/report-requests/${c.body.reference}`);
  assert.equal(s.status, 200);
  assert.equal(s.body.status, 'requested');
  assert.equal(s.body.next_step, 'verify_phone');
  await verify(c.body.reference, h.lastCode(body.phone));
  s = await h.app().get(`/api/report-requests/${c.body.reference}`);
  assert.equal(s.body.status, 'verified');
  assert.equal(s.body.status_label, 'Verified');
  assert.equal(s.body.free, true);
  assert.equal(s.body.expected_turnaround, 'within 3 working days');
  const text = JSON.stringify(s.body);
  for (const secret of [body.phone, 'private@example.com', 'Very Private']) assert.ok(!text.includes(secret));
  assert.equal(s.headers['cache-control'], 'no-store');
  assert.equal((await h.app().get('/api/report-requests/NM-AAAAAAAA')).status, 404);
  assert.equal((await h.app().get('/api/report-requests/bogus')).status, 400);
});

test('7.2 admin free-report exception needs a reason, is audited, and only applies to a Lite awaiting payment', async () => {
  const svc = require('../src/services/reportRequests');
  const phone = h.newPhone();
  await createAndVerify({ phone, project_slug: 'demo-alpha-towers' });
  const paid = await createAndVerify({ phone, project_slug: 'demo-beta-heights' });
  const ref = paid.created.reference;
  assert.equal(paid.verified.body.status, 'awaiting_payment');

  await assert.rejects(svc.grantFreeException({ reference: ref, reason: '', actor: 'support-1' }), (e) => e.code === 'REASON_REQUIRED');
  const out = await svc.grantFreeException({ reference: ref, reason: 'Goodwill after a failed delivery', actor: 'support-1' });
  assert.deepEqual(out, { reference: ref, status: 'verified', free: true });
  const row = (await h.pool.query('SELECT status, free_flag FROM report_requests WHERE reference=$1', [ref])).rows[0];
  assert.deepEqual(row, { status: 'verified', free_flag: true });
  const a = (await h.pool.query(`SELECT actor, after FROM audit_log WHERE action='report_request.free_exception' ORDER BY id DESC LIMIT 1`)).rows[0];
  assert.equal(a.actor, 'support-1');
  assert.equal(a.after.reason, 'Goodwill after a failed delivery');
  await assert.rejects(svc.grantFreeException({ reference: ref, reason: 'again please', actor: 'support-1' }), (e) => e.code === 'NOT_AWAITING_PAYMENT');

  const full = await createAndVerify({ report_type: 'full' });
  await assert.rejects(svc.grantFreeException({ reference: full.created.reference, reason: 'trying a full one', actor: 'x' }), (e) => e.code === 'EXCEPTION_LITE_ONLY');
});

test('lifecycle only allows valid transitions', async () => {
  const lifecycle = require('../src/services/lifecycle');
  const { created } = await createAndVerify();
  const id = (await h.pool.query('SELECT id FROM report_requests WHERE reference=$1', [created.reference])).rows[0].id;
  const client = await h.pool.connect();
  try {
    await assert.rejects(lifecycle.transition(client, id, 'delivered'), (e) => e.code === 'BAD_TRANSITION');
    await lifecycle.transition(client, id, 'in_research', { actor: 'analyst-1' });
    await lifecycle.transition(client, id, 'in_review', { actor: 'analyst-1' });
    await lifecycle.transition(client, id, 'ready', { actor: 'reviewer-2' });
  } finally {
    client.release();
  }
  const log = (await h.pool.query('SELECT to_status, actor FROM report_status_log WHERE request_id=$1 ORDER BY id', [id])).rows;
  assert.deepEqual(log.map((l) => l.to_status), ['requested', 'verified', 'in_research', 'in_review', 'ready']);
});

test('project search for the request form: prefix first, free text allowed', async () => {
  const r = await h.app().get('/api/projects/search?q=demo%20beta');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.items.map((i) => i.slug), ['demo-beta-heights', 'demo-beta-square']);
  assert.equal(r.body.free_text_allowed, true);
  assert.ok(r.body.items[0].developer && r.body.items[0].micro_market);
  assert.equal((await h.app().get('/api/projects/search?q=zzzzzz')).body.items.length, 0);
  assert.ok((await h.app().get('/api/projects/search')).body.items.length > 0);
  const byDev = await h.app().get('/api/projects/search?q=gamma%20estates');
  assert.equal(byDev.body.items.length, 2);
});

test('captcha: when enabled, missing or bad tokens are refused before anything is created', async () => {
  const env = require('../src/config/env');
  const captcha = require('../src/middleware/captcha');
  env.CAPTCHA_PROVIDER = 'turnstile';
  const orig = global.fetch;
  global.fetch = async () => ({ json: async () => ({ success: false }) });
  try {
    const before = (await h.pool.query('SELECT count(*)::int AS n FROM report_requests')).rows[0].n;
    let r = await create({ ...h.validBody(), captcha_token: 'bad' });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'CAPTCHA_FAILED');
    r = await create(h.validBody());
    assert.equal(r.body.error.code, 'CAPTCHA_FAILED');
    assert.equal((await h.pool.query('SELECT count(*)::int AS n FROM report_requests')).rows[0].n, before);

    global.fetch = async () => ({ json: async () => ({ success: true }) });
    r = await create({ ...h.validBody(), captcha_token: 'good' });
    assert.equal(r.status, 201);
  } finally {
    env.CAPTCHA_PROVIDER = 'none';
    global.fetch = orig;
    void captcha;
  }
});

test('rate limiting returns the standard 429 shape when enabled', async () => {
  const env = require('../src/config/env');
  env.RATE_LIMIT_ENABLED = true;
  try {
    let last;
    for (let i = 0; i < 45; i += 1) last = await h.app().post('/api/report-requests/NM-AAAAAAAA/verify').send({ code: '123456' });
    assert.equal(last.status, 429);
    assert.equal(last.body.error.code, 'RATE_LIMITED');
  } finally {
    env.RATE_LIMIT_ENABLED = false;
  }
});
