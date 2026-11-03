'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const h = require('./helpers');
const scoring = require('../src/services/scoring');

const BANDS = [
  { grade: 'A', min: 80 },
  { grade: 'B', min: 65 },
  { grade: 'C', min: 50 },
  { grade: 'D', min: 0 },
];
const EQUAL = { builder: 1, price: 1, rera: 1, market: 1, investment: 1, digital: 1 };

before(() => h.resetDb());
after(() => h.pool.end());

test('equal weights give the plain average and are deterministic', () => {
  const layers = { builder: 72, price: 65, rera: 90, market: 70, investment: 60, digital: 80 };
  const a = scoring.computeScore(layers, EQUAL, BANDS);
  const b = scoring.computeScore({ ...layers }, EQUAL, BANDS);
  assert.equal(a.total, 72.8);
  assert.deepEqual(a, b);
});

test('weights are relative: 1,1,1,1,1,1 and 5,5,5,5,5,5 are identical', () => {
  const layers = { builder: 10, price: 20, rera: 30, market: 40, investment: 50, digital: 60 };
  const w5 = Object.fromEntries(Object.keys(EQUAL).map((k) => [k, 5]));
  assert.equal(scoring.computeScore(layers, EQUAL, BANDS).total, scoring.computeScore(layers, w5, BANDS).total);
});

test('grade boundaries use band minimums on the rounded total', () => {
  const all = (n) => ({ builder: n, price: n, rera: n, market: n, investment: n, digital: n });
  assert.equal(scoring.computeScore(all(80), EQUAL, BANDS).grade, 'A');
  assert.equal(scoring.computeScore(all(79), EQUAL, BANDS).grade, 'B');
  assert.equal(scoring.computeScore(all(65), EQUAL, BANDS).grade, 'B');
  assert.equal(scoring.computeScore(all(64), EQUAL, BANDS).grade, 'C');
  assert.equal(scoring.computeScore(all(50), EQUAL, BANDS).grade, 'C');
  assert.equal(scoring.computeScore(all(49), EQUAL, BANDS).grade, 'D');
  // 79.5 sits between the "65 to 79" and "80 to 100" labels: it is a B, and displays as 79.5
  const s = scoring.computeScore({ builder: 79.5, price: 79.5, rera: 79.5, market: 79.5, investment: 79.5, digital: 79.5 }, EQUAL, BANDS);
  assert.equal(s.total, 79.5);
  assert.equal(s.grade, 'B');
});

test('incomplete layers are rejected, never guessed', () => {
  assert.throws(() => scoring.computeScore({ builder: 50 }, EQUAL, BANDS), (e) => e.code === 'LAYERS_INCOMPLETE');
});

test('recompute with unchanged inputs and config writes nothing (trend stays honest)', async () => {
  const { rows } = await h.pool.query(`SELECT subject_id FROM nextmillion_scores WHERE subject_type='developer' AND is_current LIMIT 1`);
  const before = (await h.pool.query('SELECT count(*)::int AS n FROM nextmillion_scores')).rows[0].n;
  const res = await scoring.recomputeSubject('developer', rows[0].subject_id);
  assert.equal(res.status, 'unchanged');
  assert.equal((await h.pool.query('SELECT count(*)::int AS n FROM nextmillion_scores')).rows[0].n, before);
});

test('new published layer score creates a new score row with previous_total, and an audit entry', async () => {
  const dev = (await h.pool.query(`SELECT id FROM developers WHERE slug='demo-beta-developers'`)).rows[0].id;
  const old = (await h.pool.query(`SELECT total FROM nextmillion_scores WHERE subject_id=$1 AND is_current`, [dev])).rows[0].total;
  await h.pool.query(`INSERT INTO layer_scores (subject_type, subject_id, layer, score, version, as_of, published_at) VALUES ('developer',$1,'builder',100,2,CURRENT_DATE,now())`, [dev]);
  const res = await scoring.recomputeSubject('developer', dev, { actor: 'analyst-1' });
  assert.equal(res.status, 'updated');
  const cur = (await h.pool.query(`SELECT total, previous_total, weighting_version FROM nextmillion_scores WHERE subject_id=$1 AND is_current`, [dev])).rows[0];
  assert.equal(cur.previous_total, old);
  assert.ok(cur.total > old);
  const log = await h.pool.query(`SELECT actor FROM audit_log WHERE action='score.recomputed' AND entity=$1 ORDER BY id DESC LIMIT 1`, [`developer:${dev}`]);
  assert.equal(log.rows[0].actor, 'analyst-1');
});

test('draft (unpublished) layer scores never affect a score', async () => {
  const dev = (await h.pool.query(`SELECT id FROM developers WHERE slug='demo-alpha-builders'`)).rows[0].id;
  await h.pool.query(`INSERT INTO layer_scores (subject_type, subject_id, layer, score, version, as_of, published_at) VALUES ('developer',$1,'price',0,9,CURRENT_DATE,NULL)`, [dev]);
  assert.equal((await scoring.recomputeSubject('developer', dev)).status, 'unchanged');
});

test('config publish is versioned, validated and audited; changed weights change scores and keep the version used', async () => {
  await assert.rejects(h.config.publish('score_weights', { version_label: 'x', provisional: false, weights: { builder: 1 } }, { actor: 't' }), (e) => e.code === 'CONFIG_INVALID');
  await assert.rejects(h.config.publish('grade_bands', { bands: [{ grade: 'A', min: 50, label: '', meaning: '' }, { grade: 'B', min: 10, label: '', meaning: '' }] }, { actor: 't' }), (e) => e.code === 'CONFIG_INVALID');

  const before = (await h.pool.query(`SELECT weighting_version FROM nextmillion_scores WHERE is_current LIMIT 1`)).rows[0].weighting_version;
  const out = await h.config.publish('score_weights', { version_label: 'builder-heavy', provisional: false, weights: { builder: 5, price: 1, rera: 1, market: 1, investment: 1, digital: 1 } }, { actor: 'founder' });
  assert.equal(out.version, before + 1);
  const res = await scoring.recomputeAll({ actor: 'founder' });
  assert.ok(res.updated > 0);
  const v = (await h.pool.query(`SELECT DISTINCT weighting_version FROM nextmillion_scores WHERE is_current`)).rows;
  assert.deepEqual(v.map((r) => r.weighting_version), [out.version]);
  // old versions are retained so past numbers can be reproduced
  assert.equal((await h.pool.query(`SELECT count(*)::int AS n FROM config WHERE key='score_weights'`)).rows[0].n, 2);
  assert.equal((await h.pool.query(`SELECT count(*)::int AS n FROM audit_log WHERE action='config.publish' AND entity='config:score_weights' AND actor='founder'`)).rows[0].n, 1);

  const page = (await h.app().get('/api/score')).body;
  assert.equal(page.weighting.provisional, false);
  assert.equal(page.weighting.version, out.version);
  assert.equal(page.layers.find((l) => l.key === 'builder').weight_pct, 50); // 5 of 10 total
  assert.equal(page.layers.find((l) => l.key === 'price').weight_pct, 10);
  assert.equal(page.worked_example.total, scoring.computeScore(page.worked_example.layers.reduce((o, l) => ({ ...o, [l.key]: l.score }), {}), { builder: 5, price: 1, rera: 1, market: 1, investment: 1, digital: 1 }, [{ grade: 'A', min: 80 }, { grade: 'B', min: 65 }, { grade: 'C', min: 50 }, { grade: 'D', min: 0 }]).total);
});
