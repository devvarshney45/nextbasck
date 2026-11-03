'use strict';

/**
 * NextMillion Score engine (spec section 9).
 *
 *  - Total = weighted average of the six layer scores (0-100) using the ACTIVE weighting config.
 *  - Deterministic: same layer scores + same config versions always give the same result.
 *  - Grade comes from the active grade bands, applied to the ROUNDED total so the number
 *    a visitor sees and the grade shown next to it can never disagree.
 *  - Nothing else (payments, advertising, developer relationship, admin fields) is an input.
 *  - Every stored score keeps the config versions used and a snapshot of its inputs.
 */

const { pool, tx } = require('../db/pool');
const config = require('./configService');
const { audit } = require('./audit');
const { E } = require('../lib/errors');

const { LAYERS } = config;

const round1 = (n) => Math.round((n + Number.EPSILON) * 10) / 10;

/** weights: {builder: 1, ...} relative numbers. Returns normalised percentages summing to 100. */
function normaliseWeights(weights) {
  const sum = LAYERS.reduce((a, l) => a + weights[l], 0);
  return Object.fromEntries(LAYERS.map((l) => [l, (weights[l] / sum) * 100]));
}

function gradeFor(total, bands) {
  const sorted = [...bands].sort((a, b) => b.min - a.min);
  const hit = sorted.find((b) => total >= b.min);
  return hit ? hit.grade : sorted[sorted.length - 1].grade;
}

/**
 * Pure function. layers: {builder: 72, price: 65, ...} - all six required.
 * Returns {total, grade, contributions}.
 */
function computeScore(layers, weights, bands) {
  const missing = LAYERS.filter((l) => typeof layers[l] !== 'number' || Number.isNaN(layers[l]));
  if (missing.length) throw E.unprocessable(`Missing layer scores: ${missing.join(', ')}`, 'LAYERS_INCOMPLETE', { missing });
  const pct = normaliseWeights(weights);
  let raw = 0;
  const contributions = {};
  for (const l of LAYERS) {
    const c = (layers[l] * pct[l]) / 100;
    contributions[l] = round1(c);
    raw += c;
  }
  const total = round1(raw);
  return { total, grade: gradeFor(total, bands), contributions };
}

/** Display ranges for bands: "80-100", "65-79.9", ... derived from band minimums. */
function describeBands(bands) {
  const sorted = [...bands].sort((a, b) => b.min - a.min);
  return sorted.map((b, i) => ({
    grade: b.grade,
    label: b.label,
    meaning: b.meaning,
    min: b.min,
    max: i === 0 ? 100 : round1(sorted[i - 1].min - 0.1),
  }));
}

async function loadScoringConfig(client = pool) {
  const [w, b] = await Promise.all([config.getWithVersion('score_weights', client), config.getWithVersion('grade_bands', client)]);
  return {
    weights: w.value.weights,
    weightsVersion: w.version,
    weightsLabel: w.value.version_label,
    provisional: w.value.provisional,
    bands: b.value.bands,
    bandsVersion: b.version,
  };
}

/**
 * Recompute and store the current score for one subject from its latest PUBLISHED layer scores.
 * If inputs and config versions are unchanged nothing is written (so "trend since last update"
 * only moves when evidence or approved configuration really changed).
 */
async function recomputeSubject(subjectType, subjectId, { actor = 'system' } = {}, client = null) {
  const run = async (c) => {
    const cfg = await loadScoringConfig(c);
    const { rows } = await c.query('SELECT layer, score FROM current_layer_scores WHERE subject_type=$1 AND subject_id=$2', [subjectType, subjectId]);
    const layers = Object.fromEntries(rows.map((r) => [r.layer, r.score]));
    if (LAYERS.some((l) => layers[l] === undefined)) return { status: 'incomplete', missing: LAYERS.filter((l) => layers[l] === undefined) };

    const cur = (
      await c.query('SELECT * FROM nextmillion_scores WHERE subject_type=$1 AND subject_id=$2 AND is_current FOR UPDATE', [subjectType, subjectId])
    ).rows[0];
    const result = computeScore(layers, cfg.weights, cfg.bands);

    const sameInputs = cur && cur.weighting_version === cfg.weightsVersion && cur.bands_version === cfg.bandsVersion && JSON.stringify(sortKeys(cur.inputs)) === JSON.stringify(sortKeys(layers));
    if (sameInputs) return { status: 'unchanged', total: cur.total, grade: cur.grade };

    if (cur) await c.query('UPDATE nextmillion_scores SET is_current=false WHERE id=$1', [cur.id]);
    await c.query(
      `INSERT INTO nextmillion_scores (subject_type, subject_id, total, grade, weighting_version, bands_version, inputs, previous_total, is_current)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)`,
      [subjectType, subjectId, result.total, result.grade, cfg.weightsVersion, cfg.bandsVersion, JSON.stringify(layers), cur ? cur.total : null]
    );
    await audit(
      {
        actor,
        action: 'score.recomputed',
        entity: `${subjectType}:${subjectId}`,
        before: cur ? { total: cur.total, grade: cur.grade, weighting_version: cur.weighting_version } : null,
        after: { total: result.total, grade: result.grade, weighting_version: cfg.weightsVersion, bands_version: cfg.bandsVersion },
      },
      c
    );
    return { status: 'updated', total: result.total, grade: result.grade };
  };
  return client ? run(client) : tx(run);
}

/** Recompute everything, e.g. after approved weights or bands change. */
async function recomputeAll(opts = {}) {
  const { rows } = await pool.query('SELECT DISTINCT subject_type, subject_id FROM layer_scores WHERE published_at IS NOT NULL');
  const out = { updated: 0, unchanged: 0, incomplete: 0 };
  for (const r of rows) {
    const res = await recomputeSubject(r.subject_type, r.subject_id, opts);
    out[res.status] += 1;
  }
  return out;
}

function sortKeys(o) {
  return Object.fromEntries(Object.keys(o || {}).sort().map((k) => [k, Number(o[k])]));
}

module.exports = { computeScore, normaliseWeights, gradeFor, describeBands, loadScoringConfig, recomputeSubject, recomputeAll, round1 };
