'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { app, resetDb } = require('./helpers');
const { pool } = require('../src/db/pool');
const { runMaintenanceTasks, getSystemDiagnostics } = require('../src/services/maintenance');

test.after(async () => {
  await pool.end();
});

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

test('14. SEO: /robots.txt provides crawler directives, and links sitemap', async () => {
  const res = await app().get('/robots.txt');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /text\/plain/);
  assert.ok(res.text.includes('User-agent: *'));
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

test('15. Standalone maintenance purges expired customer authentication data', async () => {
  const result = await runMaintenanceTasks({ actor: 'test-direct' });
  assert.equal(typeof result.purged.account_auth_challenges, 'number');
  assert.equal(typeof result.purged.otp_challenges, 'number');
  assert.equal(typeof result.purged.user_sessions, 'number');
  assert.ok(result.duration_ms >= 0);

  const diagnostics = await getSystemDiagnostics();
  assert.equal(diagnostics.status, 'healthy');
  assert.ok(diagnostics.database_entities.published_projects > 0);
});
