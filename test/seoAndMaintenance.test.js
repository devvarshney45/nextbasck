'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { app, resetDb } = require('./helpers');
const { pool } = require('../src/db/pool');
const { runMaintenanceTasks, getSystemDiagnostics } = require('../src/services/maintenance');

test.after(async () => {
  await pool.end();
});

async function loginAdmin(email, password) {
  const res1 = await app().post('/api/admin/auth/login').send({ email, password });
  if (res1.body.token) {
    return res1.body.token;
  }
  const challengeId = res1.body.challenge_id;
  const code = res1.body.code;
  assert.ok(code, '2FA code must be returned in test mode');
  const res2 = await app().post('/api/admin/auth/2fa').send({ challenge_id: challengeId, code });
  assert.equal(res2.status, 200);
  assert.ok(res2.body.token);
  return res2.body.token;
}

test.beforeEach(async () => {
  await resetDb();
});

test('14. SEO: /sitemap.xml returns valid XML sitemap with all core pages and dynamic resources', async () => {
  const res = await app().get('/sitemap.xml');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /xml/);
  assert.ok(res.text.includes('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(res.text.includes('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'));
  assert.ok(res.text.includes('/listings</loc>'));
  assert.ok(res.text.includes('/builders</loc>'));
  assert.ok(res.text.includes('/score</loc>'));
  assert.ok(res.text.includes('/magazine</loc>'));
  assert.ok(res.text.includes('/tools/compare</loc>'));
  assert.ok(res.text.includes('/tools/appreciation-calculator</loc>'));
  assert.ok(res.text.includes('/projects/demo-alpha-towers</loc>'));
  assert.ok(res.text.includes('/builders/demo-alpha-builders</loc>'));
});

test('14. SEO: /robots.txt provides crawler directives, protects admin console, and links sitemap', async () => {
  const res = await app().get('/robots.txt');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/plain/);
  assert.ok(res.text.includes('User-agent: *'));
  assert.ok(res.text.includes('Disallow: /admin/'));
  assert.ok(res.text.includes('Disallow: /api/admin/'));
  assert.ok(res.text.includes('Sitemap:'));
});

test('14. SEO: /api/seo/structured-data returns schema.org JSON-LD for organization and projects', async () => {
  const orgRes = await app().get('/api/seo/structured-data?type=organization');
  assert.equal(orgRes.status, 200);
  assert.equal(orgRes.body['@type'], 'Organization');
  assert.equal(orgRes.body.name, 'NextMillion Realty');

  const projRes = await app().get('/api/seo/structured-data?type=project&slug=demo-alpha-towers');
  assert.equal(projRes.status, 200);
  assert.equal(projRes.body['@type'], 'RealEstateListing');
  assert.equal(projRes.body.name, 'Demo Alpha Towers');
  assert.ok(projRes.body.url.includes('/projects/demo-alpha-towers'));
});

test('15. System Maintenance: diagnostics endpoint provides pool health and entity counters', async () => {
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');

  const res = await app()
    .get('/api/admin/system/health')
    .set('Authorization', `Bearer ${adminToken}`);

  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'healthy');
  assert.ok(res.body.pool);
  assert.ok(res.body.database_entities);
  assert.ok(Number(res.body.database_entities.published_projects) >= 0);
});

test('15. System Maintenance: cleanup endpoint enforces founder/admin role and purges expired artifacts', async () => {
  const { createStaffUser } = require('./helpers');
  await createStaffUser({ email: 'analyst@nextmillion.test', password: 'AnalystPass123!', role: 'analyst' });
  const analystToken = await loginAdmin('analyst@nextmillion.test', 'AnalystPass123!');
  const adminToken = await loginAdmin('admin@nextmillion.test', 'AdminPass123!');

  // Analyst role is forbidden from triggering system maintenance
  const forbidden = await app()
    .post('/api/admin/system/maintenance')
    .set('Authorization', `Bearer ${analystToken}`);
  assert.equal(forbidden.status, 403);

  // Admin executes maintenance run
  const res = await app()
    .post('/api/admin/system/maintenance')
    .set('Authorization', `Bearer ${adminToken}`);

  assert.equal(res.status, 200);
  assert.ok(res.body.purged);
  assert.equal(typeof res.body.purged.account_auth_challenges, 'number');
  assert.equal(typeof res.body.purged.admin_2fa_challenges, 'number');
  assert.ok(res.body.duration_ms >= 0);

  // Service function works directly
  const directResult = await runMaintenanceTasks({ actor: 'test-direct' });
  assert.ok(directResult.purged);
  const diag = await getSystemDiagnostics();
  assert.equal(diag.status, 'healthy');
});
