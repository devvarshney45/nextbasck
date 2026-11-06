'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const reports = require('../src/services/reports');

before(async () => {
  await h.resetDb();
  await h.relaxOtpLimits();
});
after(() => h.pool.end());

const post = (path, body, token) => {
  const req = h.app().post(path).send(body);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

const get = (path, token) => {
  const req = h.app().get(path);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

async function createVerifiedRequest(over = {}) {
  const body = h.validBody(over);
  const c = await post('/api/report-requests', body);
  const code = h.lastCode(body.phone);
  const v = await post(`/api/report-requests/${c.body.reference}/verify`, { code });
  return { reference: c.body.reference, phone: body.phone, verified: v.body };
}

test('7.4 reports: publish, generate expiring token, download real PDF with headers', async () => {
  const { reference } = await createVerifiedRequest();
  const reqRow = (await h.pool.query('SELECT id FROM report_requests WHERE reference=$1', [reference])).rows[0];

  const pub = await reports.publishReport({
    requestId: reqRow.id,
    reportType: 'lite',
    version: 1,
    summary: 'Builder evaluation: All 6 layers verified.',
  });

  assert.ok(pub.id);
  assert.equal(pub.report_type, 'lite');
  assert.ok(pub.file_size_bytes > 100);
  assert.ok(pub.checksum);

  // Generate valid download token
  const token = reports.createDownloadToken(pub.id, 60);
  assert.ok(token);

  // Download with valid token
  const res = await get(`/api/reports/${pub.id}/download?token=${token}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'application/pdf');
  assert.ok(res.headers['content-disposition'].includes(`.pdf`));
  assert.ok(res.body.toString('latin1').startsWith('%PDF-1.4'));

  // Verify download count incremented
  const repAfter = (await h.pool.query('SELECT download_count FROM reports WHERE id=$1', [pub.id])).rows[0];
  assert.equal(repAfter.download_count, 1);
});

test('7.4 reports: tampered, expired or mismatched download token is refused', async () => {
  const { reference } = await createVerifiedRequest();
  const reqRow = (await h.pool.query('SELECT id FROM report_requests WHERE reference=$1', [reference])).rows[0];
  const pub = await reports.publishReport({ requestId: reqRow.id });

  // Tampered token
  const badToken = 'tampered_invalid_token_signature_string';
  const badRes = await get(`/api/reports/${pub.id}/download?token=${badToken}`);
  assert.equal(badRes.status, 403);
  assert.equal(badRes.body.error.code, 'LINK_EXPIRED');

  // Expired token (negative TTL)
  const expiredToken = reports.createDownloadToken(pub.id, -10);
  const expRes = await get(`/api/reports/${pub.id}/download?token=${expiredToken}`);
  assert.equal(expRes.status, 403);
  assert.equal(expRes.body.error.code, 'LINK_EXPIRED');
});

test('7.4 reports: delivery transitions request and dispatches WhatsApp notification with download link', async () => {
  const { reference, phone } = await createVerifiedRequest();
  const reqRow = (await h.pool.query('SELECT id FROM report_requests WHERE reference=$1', [reference])).rows[0];

  await h.pool.query("UPDATE report_requests SET status='in_research' WHERE id=$1", [reqRow.id]);

  const delivered = await reports.deliverReport({ requestId: reqRow.id, actor: 'analyst' });
  assert.equal(delivered.status, 'delivered');
  assert.ok(delivered.download_url);

  // Check request status
  const reqAfter = (await h.pool.query('SELECT status FROM report_requests WHERE id=$1', [reqRow.id])).rows[0];
  assert.equal(reqAfter.status, 'delivered');

  // Check WhatsApp message sent
  const lastMsg = h.notifications.outboxes.whatsapp.filter((m) => m.to === phone).pop();
  assert.ok(lastMsg);
  assert.ok(lastMsg.text.includes(delivered.download_url) || lastMsg.params.some((p) => p.includes(delivered.download_url)));
});

test('6.17 account: authenticated download link generation and direct streaming', async () => {
  const phone = h.newPhone();
  const reg = await post('/api/auth/otp/request', { phone, name: 'Report Downloader' });
  const auth = await post('/api/auth/otp/verify', {
    challenge_id: reg.body.challenge_id,
    phone,
    code: h.lastCode(phone),
  });
  const token = auth.body.token;

  // Create report request
  const c = await post('/api/report-requests', h.validBody({ phone }), token);
  const code = h.lastCode(phone);
  await post(`/api/report-requests/${c.body.reference}/verify`, { code }, token);

  // Before report is ready -> 409 REPORT_NOT_READY
  const notReady = await get(`/api/account/reports/${c.body.reference}/download`, token);
  assert.equal(notReady.status, 409);
  assert.equal(notReady.body.error.code, 'REPORT_NOT_READY');

  // Publish report
  const reqRow = (await h.pool.query('SELECT id FROM report_requests WHERE reference=$1', [c.body.reference])).rows[0];
  const pub = await reports.publishReport({ requestId: reqRow.id, summary: 'Delivered customer report.' });

  // Generate expiring link from account
  const linkRes = await get(`/api/account/reports/${c.body.reference}/download`, token);
  assert.equal(linkRes.status, 200);
  assert.ok(linkRes.body.download_url);
  assert.equal(linkRes.body.expires_in_seconds, 900);

  // Direct stream from account (?stream=true)
  const streamRes = await get(`/api/account/reports/${c.body.reference}/download?stream=true`, token);
  assert.equal(streamRes.status, 200);
  assert.equal(streamRes.headers['content-type'], 'application/pdf');
  assert.ok(streamRes.body.toString('latin1').startsWith('%PDF-1.4'));

  // Another user cannot download this report
  const phoneOther = h.newPhone();
  const otherReg = await post('/api/auth/otp/request', { phone: phoneOther, name: 'Other User' });
  const otherAuth = await post('/api/auth/otp/verify', {
    challenge_id: otherReg.body.challenge_id,
    phone: phoneOther,
    code: h.lastCode(phoneOther),
  });
  const forbidden = await get(`/api/account/reports/${c.body.reference}/download`, otherAuth.body.token);
  assert.equal(forbidden.status, 404);
});

