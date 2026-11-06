'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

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

const patch = (path, body, token) => {
  const req = h.app().patch(path).send(body);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

const del = (path, body, token) => {
  const req = h.app().delete(path).send(body);
  if (token) req.set('Authorization', `Bearer ${token}`);
  return req;
};

test('6.17 auth: phone OTP login issues 30-day bearer token and verifies phone', async () => {
  const phone = h.newPhone();
  const reqRes = await post('/api/auth/otp/request', {
    phone,
    name: 'Ananya Roy',
    user_type: 'buyer',
    consent_contact: true,
    consent_whatsapp: true,
    channel: 'whatsapp',
  });
  assert.equal(reqRes.status, 202);
  assert.ok(reqRes.body.challenge_id);

  const code = h.lastCode(phone);
  assert.match(code, /^\d{6}$/);

  const verifyRes = await post('/api/auth/otp/verify', {
    challenge_id: reqRes.body.challenge_id,
    phone,
    code,
  });
  assert.equal(verifyRes.status, 200);
  assert.ok(verifyRes.body.token);
  assert.equal(verifyRes.body.token_type, 'Bearer');

  const me = await get('/api/account/me', verifyRes.body.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.name, 'Ananya Roy');
  assert.equal(me.body.user.phone_verified, true);
  assert.equal(me.body.user.user_type, 'buyer');
});

test('6.17 auth: email magic link login issues valid session token', async () => {
  const email = 'magic.investor@example.com';
  const reqRes = await post('/api/auth/magic-link/request', {
    email,
    name: 'Karan Mehra',
    user_type: 'investor',
  });
  assert.equal(reqRes.status, 202);
  assert.ok(reqRes.body.message.includes('email'));

  const lastEmail = h.notifications.outboxes.email.filter((m) => m.to === email).pop();
  assert.ok(lastEmail);
  const match = lastEmail.text.match(/token=([A-Za-z0-9_-]+)/);
  assert.ok(match, 'Verification token found in magic link email');
  const tokenFromEmail = match[1];

  const verifyRes = await post('/api/auth/magic-link/verify', {
    email,
    token: tokenFromEmail,
  });
  assert.equal(verifyRes.status, 200);
  assert.ok(verifyRes.body.token);
  assert.equal(verifyRes.body.token_type, 'Bearer');

  const me = await get('/api/account/me', verifyRes.body.token);
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, email);
});

test('6.17 profile management: patch preferences, name and consent', async () => {
  const phone = h.newPhone();
  const reqRes = await post('/api/auth/otp/request', { phone, name: 'Tarun Seth', user_type: 'nri' });
  const auth = await post('/api/auth/otp/verify', {
    challenge_id: reqRes.body.challenge_id,
    phone,
    code: h.lastCode(phone),
  });
  const token = auth.body.token;

  const patched = await patch(
    '/api/account/me',
    {
      name: 'Tarun K. Seth',
      email: 'tarun.seth@example.com',
      communication_preferences: { whatsapp_updates: true, weekly_digest: false },
    },
    token
  );
  assert.equal(patched.status, 200);
  assert.equal(patched.body.user.name, 'Tarun K. Seth');
  assert.equal(patched.body.user.email, 'tarun.seth@example.com');
  assert.deepEqual(patched.body.user.communication_preferences, { whatsapp_updates: true, weekly_digest: false });
});

test('6.17 saved comparisons: CRUD lifecycle', async () => {
  const phone = h.newPhone();
  const reqRes = await post('/api/auth/otp/request', { phone, name: 'Comparison Tester' });
  const auth = await post('/api/auth/otp/verify', {
    challenge_id: reqRes.body.challenge_id,
    phone,
    code: h.lastCode(phone),
  });
  const token = auth.body.token;

  // Create comparison
  const created = await post(
    '/api/account/comparisons',
    {
      project_slugs: ['demo-alpha-towers', 'demo-beta-heights'],
      label: 'Expressway 3BHK Shortlist',
    },
    token
  );
  assert.equal(created.status, 201);
  assert.ok(created.body.id);
  assert.equal(created.body.label, 'Expressway 3BHK Shortlist');

  // List comparisons
  const listed = await get('/api/account/comparisons', token);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.items.length, 1);
  assert.equal(listed.body.items[0].id, created.body.id);

  // Delete comparison
  const deleted = await del(`/api/account/comparisons/${created.body.id}`, {}, token);
  assert.equal(deleted.status, 204);

  const afterDelete = await get('/api/account/comparisons', token);
  assert.equal(afterDelete.body.items.length, 0);
});

test('6.17 session logout and account deletion', async () => {
  const phone = h.newPhone();
  const reqRes = await post('/api/auth/otp/request', { phone, name: 'Deletion Candidate' });
  const auth = await post('/api/auth/otp/verify', {
    challenge_id: reqRes.body.challenge_id,
    phone,
    code: h.lastCode(phone),
  });
  const token = auth.body.token;

  // Logout
  const logout = await post('/api/account/logout', {}, token);
  assert.equal(logout.status, 204);

  const afterLogout = await get('/api/account/me', token);
  assert.equal(afterLogout.status, 401);

  // Re-login to test deletion
  const reqRes2 = await post('/api/auth/otp/request', { phone });
  const auth2 = await post('/api/auth/otp/verify', {
    challenge_id: reqRes2.body.challenge_id,
    phone,
    code: h.lastCode(phone),
  });
  const token2 = auth2.body.token;

  // Delete account
  const deleteRes = await del('/api/account', { confirm: 'DELETE' }, token2);
  assert.equal(deleteRes.status, 204);

  // Subsequent access rejected
  const afterDelete = await get('/api/account/me', token2);
  assert.equal(afterDelete.status, 401);

  // Soft-deleted user with phone retained returns 409 ACCOUNT_DELETED
  const phone3 = h.newPhone();
  await h.pool.query(
    `INSERT INTO users (name, phone, deleted_at) VALUES ('Tombstone User', $1, now())`,
    [phone3]
  );
  const reReq = await post('/api/auth/otp/request', { phone: phone3, name: 'Try Again' });
  assert.equal(reReq.status, 409);
  assert.equal(reReq.body.error.code, 'ACCOUNT_DELETED');
});
