'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');

before(() => h.resetDb());
after(() => h.pool.end());

const get = (path) => h.app().get(path);

// ───────────── 6.1 Home + Pricing Pulse ─────────────
test('6.1 home returns every section from the database, one click CTA to the request form', async () => {
  const { status, body } = await get('/api/home');
  assert.equal(status, 200);
  assert.equal(body.hero.headline, 'Know before you buy');
  assert.equal(body.primary_cta.path, '/request-report');
  assert.equal(body.six_layers.length, 6);
  assert.equal(body.featured_listings.items.length, 3);
  assert.ok(body.leaderboard_teaser.rows.length > 0);
  assert.ok(body.tools_teaser.every((t) => t.available));
  assert.equal(body.report_comparison.tiers.find((t) => t.key === 'lite').price_paise, 0);
  assert.equal(body.report_comparison.tiers.find((t) => t.key === 'full').price_paise, 199900);
  assert.ok(body.disclaimer.includes('not investment advice'));
  assert.ok(body.pricing_pulse.items.length > 0);
});

test('6.1 featured listings are exactly the top of the listings ranking', async () => {
  const home = (await get('/api/home')).body.featured_listings.items.map((i) => i.slug);
  const list = (await get('/api/listings?page_size=3')).body.items.map((i) => i.slug);
  assert.deepEqual(home, list);
});

test('5.1 pricing pulse: sourced values only, stale marked, unsourced market omitted, change from real earlier point', async () => {
  const { body } = await get('/api/pricing-pulse');
  const slugs = body.items.map((i) => i.micro_market.slug);
  assert.ok(!slugs.includes('spr-corridor'), 'a market with no sourced price must not appear');
  for (const i of body.items) {
    assert.ok(i.source.name && i.as_of, 'every item has a source and as-of date');
    assert.ok(i.price_per_sqft > 0);
  }
  const dwarka = body.items.find((i) => i.micro_market.slug === 'dwarka-expressway');
  assert.equal(dwarka.stale, false);
  assert.equal(dwarka.change_pct, 2.86); // 10500 -> 10800
  const sohna = body.items.find((i) => i.micro_market.slug === 'sohna-road');
  assert.equal(sohna.stale, true);
  assert.equal(body.any_stale, true);
  assert.equal(body.latest_as_of, body.items.map((i) => i.as_of).sort().pop());
});

test('5.1 a market with a single price point shows no change instead of inventing one', async () => {
  const mm = (await h.pool.query(`SELECT id FROM micro_markets WHERE slug='spr-corridor'`)).rows[0].id;
  const src = (await h.pool.query(`SELECT id FROM data_sources LIMIT 1`)).rows[0].id;
  await h.pool.query(`INSERT INTO price_points (micro_market_id, price_per_sqft, source_id, as_of) VALUES ($1, 12000, $2, CURRENT_DATE)`, [mm, src]);
  const spr = (await get('/api/pricing-pulse')).body.items.find((i) => i.micro_market.slug === 'spr-corridor');
  assert.equal(spr.change_pct, null);
});

test('price points without a source or as-of date cannot be stored', async () => {
  const mm = (await h.pool.query(`SELECT id FROM micro_markets LIMIT 1`)).rows[0].id;
  await assert.rejects(h.pool.query(`INSERT INTO price_points (micro_market_id, price_per_sqft, as_of) VALUES ($1, 100, CURRENT_DATE)`, [mm]));
});

// ───────────── 6.3 Listings ─────────────
test('6.3 default order is base-case appreciation desc, then score desc, then name; matches the model', async () => {
  const { body } = await get('/api/listings?page_size=50');
  assert.equal(body.items.length, 8);
  const expected = [...body.items].sort((a, b) => b.projection.base - a.projection.base || b.score.total - a.score.total || a.name.localeCompare(b.name));
  assert.deepEqual(body.items.map((i) => i.slug), expected.map((i) => i.slug));
  assert.ok(body.ranking_rule.includes('No paid placement'));
  // tie on base=9 between Alpha Towers (83.2) and Alpha One (79.5): higher score first
  const slugs = body.items.map((i) => i.slug);
  assert.ok(slugs.indexOf('demo-alpha-towers') < slugs.indexOf('demo-alpha-one'));
});

test('6.3 every item carries range, assumptions and the disclaimer', async () => {
  const it = (await get('/api/listings')).body.items[0];
  assert.ok(it.projection.conservative <= it.projection.base && it.projection.base <= it.projection.optimistic);
  assert.ok(it.projection.assumptions.length > 10);
  assert.ok(it.projection.disclaimer.includes('not guarantees'));
  assert.equal(it.projection.is_forecast, false);
  assert.ok(it.request_report_path.startsWith('/request-report?project='));
});

test('6.3 sort by score', async () => {
  const { body } = await get('/api/listings?sort=score&page_size=50');
  const totals = body.items.map((i) => i.score.total);
  assert.deepEqual(totals, [...totals].sort((a, b) => b - a));
});

test('6.3 filters and sort work together; values in one filter are OR, across filters AND', async () => {
  let r = (await get('/api/listings?micro_market=dwarka-expressway&sort=score')).body;
  assert.ok(r.items.length >= 2 && r.items.every((i) => i.micro_market.slug === 'dwarka-expressway'));
  assert.deepEqual(r.items.map((i) => i.score.total), r.items.map((i) => i.score.total).sort((a, b) => b - a));

  r = (await get('/api/listings?micro_market=dwarka-expressway,sohna-road&status=under_construction&grade=a,b')).body;
  assert.ok(r.items.length > 0);
  assert.ok(r.items.every((i) => ['dwarka-expressway', 'sohna-road'].includes(i.micro_market.slug) && i.status === 'under_construction' && ['A', 'B'].includes(i.score.grade)));

  r = (await get('/api/listings?developer=demo-alpha-builders&status=ready')).body;
  assert.deepEqual(r.items.map((i) => i.slug), ['demo-alpha-greens']);

  r = (await get('/api/listings?q=gamma')).body;
  assert.equal(r.items.length, 2);
  assert.equal(r.meta.total, 2);
});

test('6.3 budget band filter', async () => {
  const r = (await get('/api/listings?budget=under-1cr&page_size=50')).body;
  assert.ok(r.items.length > 0);
  assert.ok(r.items.every((i) => i.budget.min_inr < 10000000));
  const big = (await get('/api/listings?budget=4cr-plus')).body;
  assert.equal(big.items.length, 0);
  assert.equal(big.meta.total, 0);
});

test('6.3 pagination keeps order stable and totals right', async () => {
  const all = (await get('/api/listings?page_size=50')).body.items.map((i) => i.slug);
  const p1 = (await get('/api/listings?page_size=3&page=1')).body;
  const p2 = (await get('/api/listings?page_size=3&page=2')).body;
  const p3 = (await get('/api/listings?page_size=3&page=3')).body;
  assert.deepEqual([...p1.items, ...p2.items, ...p3.items].map((i) => i.slug), all);
  assert.equal(p1.meta.total, 8);
  assert.equal(p1.meta.total_pages, 3);
  const beyond = (await get('/api/listings?page_size=3&page=9')).body;
  assert.equal(beyond.items.length, 0);
  assert.equal(beyond.meta.total, 8); // total still reported past the last page
});

test('6.3 bad query values are rejected clearly; SQL-ish input is harmless', async () => {
  let r = await get('/api/listings?sort=paid_boost');
  assert.equal(r.status, 400);
  assert.equal(r.body.error.code, 'VALIDATION_FAILED');
  r = await get('/api/listings?status=sold');
  assert.equal(r.status, 400);
  r = await get(`/api/listings?q=${encodeURIComponent("'; DROP TABLE projects;--")}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.items.length, 0);
  r = await get('/api/listings?q=%25');
  assert.equal(r.body.items.length, 0, '% is matched literally, not as a wildcard');
});

test('6.3 projects without a published score or projection never appear in listings', async () => {
  const dev = (await h.pool.query(`SELECT id FROM developers WHERE slug='demo-epsilon-realty'`)).rows[0].id;
  const mm = (await h.pool.query(`SELECT id FROM micro_markets WHERE slug='sohna-road'`)).rows[0].id;
  await h.pool.query(`INSERT INTO projects (developer_id, micro_market_id, name, slug, status, published) VALUES ($1,$2,'Demo Unrated','demo-unrated','ready',true)`, [dev, mm]);
  const r = (await get('/api/listings?page_size=50')).body;
  assert.ok(!r.items.some((i) => i.slug === 'demo-unrated'));
});

test('6.3 filter options come with counts', async () => {
  const f = (await get('/api/listings/filters')).body;
  assert.equal(f.micro_markets.reduce((a, m) => a + m.count, 0), 8);
  assert.ok(f.budget_bands.length === 4);
  assert.ok(f.statuses.some((s) => s.value === 'ready'));
});

// ───────────── 6.4 Project detail ─────────────
test('6.4 project detail: summary, RERA link, builder, benchmark, layers, scenarios, flags, sources, related', async () => {
  const { status, body } = await get('/api/listings/demo-alpha-towers');
  assert.equal(status, 200);
  assert.equal(body.rera.official_record_url, 'https://haryanarera.gov.in/');
  assert.equal(body.rera.status, 'registered');
  assert.equal(body.builder.slug, 'demo-alpha-builders');
  assert.equal(body.builder.score.grade, 'A');
  assert.equal(body.builder.delivery_record.source.name.startsWith('DEMO DATA'), true);
  assert.equal(body.price_benchmark.project.price_per_sqft, 11200);
  assert.equal(body.price_benchmark.micro_market.price_per_sqft, 10800);
  assert.equal(body.price_benchmark.premium_to_market_pct, 3.7);
  assert.equal(body.score.layers.length, 6);
  assert.equal(body.score.layers[0].weight_pct > 0, true);
  assert.deepEqual(body.projection.scenarios.map((s) => s.scenario), ['conservative', 'base', 'optimistic']);
  assert.equal(body.projection.scenarios[1].value_multiple, 1.54); // 1.09^5
  assert.ok(body.projection.disclaimer);
  assert.ok(body.data_sources.length >= 2 && body.data_sources.every((s) => s.name && s.as_of));
  assert.ok(body.related_projects.length > 0 && !body.related_projects.some((p) => p.slug === 'demo-alpha-towers'));
});

test('6.4 free summary never leaks paid evidence', async () => {
  const text = JSON.stringify((await get('/api/listings/demo-alpha-towers')).body);
  assert.ok(!text.includes('Demo evidence summary'));
  assert.ok(!text.includes('Demo fact for the paid report'));
  assert.ok(text.includes('evidence_items')); // listed as locked
});

test('6.4 risk flags follow the documented rules', async () => {
  const bad = (await get('/api/listings/demo-delta-vista')).body;
  const codes = bad.risk_flags.map((f) => f.code);
  assert.ok(codes.includes('RERA_STATUS'));
  assert.ok(codes.includes('POSSESSION_DATE_PASSED'));
  assert.ok(codes.includes('LOW_BUILDER_LAYER'));
  assert.ok(codes.includes('BUILDER_DELAYS'));
  assert.equal(bad.risk_flags[0].severity, 'high'); // most severe first
  const good = (await get('/api/listings/demo-alpha-towers')).body;
  assert.deepEqual(good.risk_flags, []);
  const stale = (await get('/api/listings/demo-beta-square')).body; // sohna road price is stale
  assert.ok(stale.risk_flags.some((f) => f.code === 'STALE_PRICE_DATA'));
});

test('6.4 unknown, unpublished and malformed slugs', async () => {
  assert.equal((await get('/api/projects/nope')).status, 404);
  assert.equal((await get('/api/projects/BAD SLUG')).status, 400);
  await h.pool.query(`UPDATE projects SET published=false WHERE slug='demo-alpha-greens'`);
  assert.equal((await get('/api/projects/demo-alpha-greens')).status, 404);
  assert.ok(!(await get('/api/listings?page_size=50')).body.items.some((i) => i.slug === 'demo-alpha-greens'));
  await h.pool.query(`UPDATE projects SET published=true WHERE slug='demo-alpha-greens'`);
});

test('6.4 /listings/:slug and /projects/:slug return the same data', async () => {
  const a = (await get('/api/listings/demo-beta-heights')).body;
  const b = (await get('/api/projects/demo-beta-heights')).body;
  assert.deepEqual(a, b);
});

// ───────────── 6.5 Builders ─────────────
test('6.5 directory: search, grade filter, unrated builders shown as not rated', async () => {
  let r = (await get('/api/builders?page_size=50')).body;
  assert.equal(r.meta.total, 5);
  assert.deepEqual(r.items.map((b) => b.name), [...r.items.map((b) => b.name)].sort());
  assert.equal(r.items.find((b) => b.slug === 'demo-epsilon-realty').rated, false);
  assert.equal(r.items.find((b) => b.slug === 'demo-epsilon-realty').score, null);
  r = (await get('/api/builders?q=beta')).body;
  assert.deepEqual(r.items.map((b) => b.slug), ['demo-beta-developers']);
  r = (await get('/api/builders?grade=a,b&sort=score')).body;
  assert.ok(r.items.every((b) => ['A', 'B'].includes(b.score.grade)));
  r = (await get('/api/builders?micro_market=golf-course-extension')).body;
  assert.deepEqual(r.items.map((b) => b.slug).sort(), ['demo-alpha-builders', 'demo-gamma-estates']);
});

test('6.5 profile: grade, layers, delivery with source, projects, last updated, right of reply', async () => {
  const { status, body } = await get('/api/builders/demo-gamma-estates');
  assert.equal(status, 200);
  assert.equal(body.score.grade, 'C');
  assert.equal(body.score.layers.length, 6);
  assert.deepEqual([body.delivery_record.delivered, body.delivery_record.delayed, body.delivery_record.ongoing], [4, 3, 2]);
  assert.ok(body.delivery_record.source.name && body.delivery_record.as_of);
  assert.equal(body.builder.rera_ids[0].source.url, 'https://haryanarera.gov.in/');
  assert.equal(body.projects.length, 2);
  assert.ok(body.last_updated);
  assert.equal(body.right_of_reply.api, '/api/builders/demo-gamma-estates/corrections');
  assert.ok(!JSON.stringify(body).includes('Demo evidence summary'));
});

test('6.5 an unrated builder has no invented score or delivery record', async () => {
  const { body } = await get('/api/builders/demo-epsilon-realty');
  assert.equal(body.score, null);
  assert.equal(body.delivery_record, null);
});

test('6.5 corrections: stored for review, validated, 404 for unknown builder', async () => {
  const ok = await h.app().post('/api/builders/demo-gamma-estates/corrections').send({ name: 'A Representative', role: 'builder', email: 'a@example.com', message: 'The delivered count is out of date; see attached RERA filing.', evidence_url: 'https://example.com/filing' });
  assert.equal(ok.status, 201);
  const row = (await h.pool.query(`SELECT kind, status, payload FROM enquiries WHERE id=$1`, [ok.body.id])).rows[0];
  assert.equal(row.kind, 'builder_correction');
  assert.equal(row.status, 'new');
  assert.equal(row.payload.developer_slug, 'demo-gamma-estates');
  assert.equal((await h.app().post('/api/builders/demo-gamma-estates/corrections').send({ name: 'X Y', message: 'too short' })).status, 400);
  assert.equal((await h.app().post('/api/builders/demo-gamma-estates/corrections').send({ name: 'X Y', message: 'A long enough message about a correction here.' })).status, 400, 'needs a way to reply');
  assert.equal((await h.app().post('/api/builders/nope/corrections').send({ name: 'X Y', email: 'a@example.com', message: 'A long enough message about a correction here.' })).status, 404);
});

// ───────────── 6.6 Score page ─────────────
test('6.6 score page reads weights, bands and copy from config', async () => {
  const { body } = await get('/api/score');
  assert.equal(body.out_of, 100);
  assert.equal(body.layers.length, 6);
  assert.ok(Math.abs(body.layers.reduce((a, l) => a + l.weight_pct, 0) - 100) < 0.05);
  assert.deepEqual(body.grade_bands.bands.map((b) => b.grade), ['A', 'B', 'C', 'D']);
  assert.equal(body.grade_bands.bands[0].max, 100);
  assert.equal(body.worked_example.is_real_project, false);
  assert.ok(body.limits.length > 0 && body.update_frequency);
  assert.ok(body.ranking_rule);
});

test('6.6 the page changes when approved config changes', async () => {
  const cur = (await h.config.get('grade_bands')).bands.map((b) => (b.grade === 'A' ? { ...b, min: 90 } : b));
  await h.config.publish('grade_bands', { bands: cur }, { actor: 'founder' });
  const { body } = await get('/api/score');
  assert.equal(body.grade_bands.bands[0].min, 90);
  assert.equal(body.grade_bands.bands[1].max, 89.9);
  assert.equal(body.grade_bands.version, 2);
});

// ───────────── 6.7 Leaderboard ─────────────
test('6.7 leaderboard: ranked by score, tie-aware rank, filters', async () => {
  const { body } = await get('/api/leaderboard');
  const scores = body.rows.map((r) => r.score);
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a));
  assert.equal(body.rows[0].rank, 1);
  assert.ok(body.rows.every((r) => r.builder.path.startsWith('/builders/') && r.last_updated));
  assert.equal(body.rows.length, 4, 'unrated builders are not on the board');
  assert.ok(body.note.includes('report'));

  let r = (await get('/api/leaderboard?micro_market=dwarka-expressway')).body;
  assert.deepEqual(r.rows.map((x) => x.builder.slug).sort(), ['demo-alpha-builders', 'demo-beta-developers', 'demo-delta-homes']);
  assert.deepEqual(r.rows.map((x) => x.rank), [1, 2, 3], 'rank is within the filtered set');

  r = (await get('/api/leaderboard?grade=c,d&sort=name')).body;
  assert.deepEqual(r.rows.map((x) => x.builder.name), ['Demo Delta Homes', 'Demo Gamma Estates']);
  assert.deepEqual(r.rows.map((x) => x.rank), [4, 3].map((n, i) => (i === 0 ? 2 : 1)), 'rank still follows score when sorted by name');
});

test('6.7 trend appears after a real score change and is absent for new entries', async () => {
  const dev = (await h.pool.query(`SELECT id FROM developers WHERE slug='demo-gamma-estates'`)).rows[0].id;
  await h.pool.query(`INSERT INTO layer_scores (subject_type, subject_id, layer, score, version, as_of, published_at) VALUES ('developer',$1,'builder',20,2,CURRENT_DATE,now())`, [dev]);
  await require('../src/services/scoring').recomputeSubject('developer', dev, { actor: 'analyst' });
  const { body } = await get('/api/leaderboard');
  const gamma = body.rows.find((r) => r.builder.slug === 'demo-gamma-estates');
  assert.equal(gamma.trend.direction, 'down');
  assert.ok(gamma.trend.change < 0);
  assert.equal(body.rows.find((r) => r.builder.slug === 'demo-alpha-builders').trend.direction, 'new');
  const byTrend = (await get('/api/leaderboard?sort=trend&order=asc')).body.rows;
  assert.equal(byTrend[0].builder.slug, 'demo-gamma-estates');
});

test('6.7 leaderboard, profile and project pages show the same numbers', async () => {
  const lb = (await get('/api/leaderboard')).body.rows.find((r) => r.builder.slug === 'demo-beta-developers');
  const prof = (await get('/api/builders/demo-beta-developers')).body;
  const proj = (await get('/api/listings/demo-beta-heights')).body;
  const dir = (await get('/api/builders?q=beta')).body.items[0];
  assert.equal(lb.score, prof.score.total);
  assert.equal(lb.grade, prof.score.grade);
  assert.equal(proj.builder.score.total, lb.score);
  assert.equal(dir.score.total, lb.score);
  const listItem = (await get('/api/listings?page_size=50')).body.items.find((i) => i.slug === 'demo-beta-heights');
  assert.equal(listItem.score.total, proj.score.total);
});

// ───────────── 6.8 Tools hub ─────────────
test('6.8 tools hub lists tools with descriptions and availability', async () => {
  const { body } = await get('/api/tools');
  const cmp = body.items.find((t) => t.slug === 'compare');
  assert.equal(cmp.available, true);
  assert.equal(cmp.path, '/tools/compare');
  assert.ok(cmp.description.length > 10);
  assert.ok(body.items.length >= 2);
});

// ───────────── 6.9 Compare ─────────────
test('6.9 compare returns every compared field side by side', async () => {
  const { status, body } = await get('/api/tools/compare?projects=demo-alpha-towers,demo-beta-heights,demo-gamma-park');
  assert.equal(status, 200);
  assert.deepEqual(body.projects.map((p) => p.slug), ['demo-alpha-towers', 'demo-beta-heights', 'demo-gamma-park']);
  const p = body.projects[0];
  assert.equal(p.builder.name, 'Demo Alpha Builders');
  assert.equal(p.score.grade, 'A');
  assert.equal(Object.keys(p.layers).length, 6);
  assert.equal(p.price_per_sqft.price_per_sqft, 11200);
  assert.equal(p.price_per_sqft.basis, 'project');
  assert.equal(p.rera.status, 'registered');
  assert.ok(p.projection.conservative < p.projection.optimistic);
  assert.equal(body.highlights.highest_score, 'demo-alpha-towers');
  assert.equal(body.highlights.highest_base_projection, 'demo-beta-heights');
  assert.equal(body.highlights.lowest_price_per_sqft, 'demo-beta-heights');
  assert.equal(body.printable, true);
  assert.ok(body.disclaimer);
});

test('6.9 compare enforces 2 to 4 unique, existing projects', async () => {
  let r = await get('/api/tools/compare?projects=demo-alpha-towers');
  assert.equal(r.body.error.code, 'COMPARE_COUNT');
  r = await get('/api/tools/compare?projects=a-1,b-1,c-1,d-1,e-1');
  assert.equal(r.status, 400);
  r = await get('/api/tools/compare?projects=demo-alpha-towers,demo-alpha-towers');
  assert.equal(r.body.error.code, 'DUPLICATE_PROJECTS');
  r = await get('/api/tools/compare?projects=demo-alpha-towers,not-real');
  assert.equal(r.status, 404);
  assert.ok(r.body.error.message.includes('not-real'));
  r = await get('/api/tools/compare');
  assert.equal(r.status, 400);
});

test('6.9 share link reproduces the comparison, keeps order, and is reused for the same set', async () => {
  const slugs = ['demo-beta-heights', 'demo-alpha-towers'];
  const a = await h.app().post('/api/tools/compare/share').send({ projects: slugs });
  assert.equal(a.status, 201);
  assert.match(a.body.code, /^[A-Z0-9]{8}$/);
  assert.equal(a.body.url, `https://nextmillion.test/tools/compare?c=${a.body.code}`);
  const b = await h.app().post('/api/tools/compare/share').send({ projects: slugs });
  assert.equal(b.body.code, a.body.code);
  const reversed = await h.app().post('/api/tools/compare/share').send({ projects: [...slugs].reverse() });
  assert.notEqual(reversed.body.code, a.body.code);

  const direct = (await get(`/api/tools/compare?projects=${slugs.join(',')}`)).body;
  const shared = (await get(`/api/tools/compare?c=${a.body.code.toLowerCase()}`)).body;
  assert.deepEqual(shared.projects, direct.projects);
  assert.deepEqual(shared.share.slugs, slugs);
  assert.equal((await get('/api/tools/compare?c=ZZZZZZZZ')).status, 404);
  assert.equal((await h.pool.query(`SELECT hits FROM shared_comparisons WHERE code=$1`, [a.body.code])).rows[0].hits, 1);
});

test('6.9 shared link shows live numbers and goes 410 when too few projects remain', async () => {
  const slugs = ['demo-alpha-towers', 'demo-beta-heights'];
  const { body: s } = await h.app().post('/api/tools/compare/share').send({ projects: slugs });
  const dev = (await h.pool.query(`SELECT id FROM developers WHERE slug='demo-alpha-builders'`)).rows[0].id;
  await h.pool.query(`INSERT INTO layer_scores (subject_type, subject_id, layer, score, version, as_of, published_at) VALUES ('project',(SELECT id FROM projects WHERE slug='demo-alpha-towers'),'price',10,2,CURRENT_DATE,now())`);
  await require('../src/services/scoring').recomputeSubject('project', (await h.pool.query(`SELECT id FROM projects WHERE slug='demo-alpha-towers'`)).rows[0].id);
  const after = (await get(`/api/tools/compare?c=${s.code}`)).body;
  const live = (await get('/api/listings/demo-alpha-towers')).body;
  assert.equal(after.projects[0].score.total, live.score.total);
  void dev;

  await h.pool.query(`UPDATE projects SET published=false WHERE slug='demo-beta-heights'`);
  const gone = await get(`/api/tools/compare?c=${s.code}`);
  assert.equal(gone.status, 410);
  await h.pool.query(`UPDATE projects SET published=true WHERE slug='demo-beta-heights'`);
});

test('6.9 compare works for a project that is not yet scored (nulls, not invented values)', async () => {
  const { body } = await get('/api/tools/compare?projects=demo-unrated,demo-alpha-towers');
  const u = body.projects.find((p) => p.slug === 'demo-unrated');
  assert.equal(u.score, null);
  assert.equal(u.projection, null);
  assert.deepEqual(Object.values(u.layers).filter((v) => v !== null), []);
  assert.equal(body.highlights.highest_score, null, 'no "best" from a single rated project');
});

test('unknown routes and bad JSON use the standard error shape', async () => {
  const r = await h.app().get('/api/nothing-here');
  assert.equal(r.status, 404);
  assert.equal(r.body.error.code, 'ROUTE_NOT_FOUND');
  const bad = await h.app().post('/api/tools/compare/share').set('Content-Type', 'application/json').send('{oops');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'INVALID_JSON');
});
