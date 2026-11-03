'use strict';

/**
 * Compare Projects (spec 6.9): 2 to 4 projects side by side, shareable link, print-friendly data.
 * The share link stores only the ordered list of projects. The numbers are always read live from the
 * same tables as the listings, so a shared link never shows stale or divergent figures.
 */

const crypto = require('crypto');
const { pool } = require('../db/pool');
const config = require('./configService');
const listings = require('./listings');
const { latestPrice } = require('./pricing');
const env = require('../config/env');
const { E } = require('../lib/errors');

const { LAYERS } = config;
const MIN = 2;
const MAX = 4;
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789'; // no look-alike characters

const LAYER_NAMES = { builder: 'Builder', price: 'Price', rera: 'RERA', market: 'Market', investment: 'Investment', digital: 'Digital efforts' };

async function resolveSlugs(slugs) {
  const unique = [...new Set(slugs)];
  if (unique.length !== slugs.length) throw E.badRequest('Each project can only be compared once.', 'DUPLICATE_PROJECTS');
  if (unique.length < MIN || unique.length > MAX) throw E.badRequest(`Choose between ${MIN} and ${MAX} projects to compare.`, 'COMPARE_COUNT');
  const { rows } = await pool.query(
    `SELECT p.id, p.slug FROM projects p JOIN developers d ON d.id=p.developer_id AND d.status='active' WHERE p.published AND p.slug = ANY($1)`,
    [unique]
  );
  const found = new Map(rows.map((r) => [r.slug, r.id]));
  const missing = unique.filter((s) => !found.has(s));
  if (missing.length) throw E.notFound(`Project not found: ${missing.join(', ')}`, 'PROJECT_NOT_FOUND');
  return unique.map((s) => ({ slug: s, id: found.get(s) }));
}

async function buildComparison(projectIds) {
  const [{ rows }, layerRows, disclaimer, rera] = await Promise.all([
    pool.query(
      `SELECT p.id, p.slug, p.name, p.status, p.rera_number, p.rera_status, p.rera_verified_at, p.rera_url, p.micro_market_id,
              d.slug AS dev_slug, d.name AS dev_name, mm.slug AS mm_slug, mm.name AS mm_name,
              s.total AS score_total, s.grade AS score_grade, s.computed_at AS score_as_of,
              ds.total AS dev_total, ds.grade AS dev_grade,
              pr.conservative, pr.base, pr.optimistic, pr.horizon_years, pr.assumptions, pr.model_version, pr.as_of AS projection_as_of
       FROM projects p
       JOIN developers d ON d.id=p.developer_id
       JOIN micro_markets mm ON mm.id=p.micro_market_id
       LEFT JOIN nextmillion_scores s  ON s.subject_type='project'   AND s.subject_id=p.id AND s.is_current
       LEFT JOIN nextmillion_scores ds ON ds.subject_type='developer' AND ds.subject_id=d.id AND ds.is_current
       LEFT JOIN projections pr ON pr.project_id=p.id AND pr.is_current
       WHERE p.id = ANY($1) AND p.published AND d.status = 'active'`,
      [projectIds]
    ),
    pool.query(`SELECT subject_id, layer, score FROM current_layer_scores WHERE subject_type='project' AND subject_id = ANY($1)`, [projectIds]),
    listings.getDisclaimer(),
    config.get('rera_portal'),
  ]);

  const byId = new Map(rows.map((r) => [r.id, r]));
  const layersBy = new Map();
  for (const l of layerRows.rows) {
    if (!layersBy.has(l.subject_id)) layersBy.set(l.subject_id, {});
    layersBy.get(l.subject_id)[l.layer] = l.score;
  }

  const projects = [];
  for (const id of projectIds) {
    const r = byId.get(id);
    if (!r) continue; // removed after the link was shared
    const own = await latestPrice({ projectId: id });
    const market = own ? null : await latestPrice({ microMarketId: r.micro_market_id });
    const price = own ? { basis: 'project', ...own } : market ? { basis: 'micro_market', ...market } : null;
    const layers = layersBy.get(id) || {};
    projects.push({
      slug: r.slug,
      name: r.name,
      path: `/listings/${r.slug}`,
      status: r.status,
      status_label: listings.STATUS_LABEL[r.status],
      micro_market: { slug: r.mm_slug, name: r.mm_name },
      builder: { slug: r.dev_slug, name: r.dev_name, path: `/builders/${r.dev_slug}`, score: r.dev_total === null ? null : r.dev_total, grade: r.dev_grade },
      score: r.score_total === null ? null : { total: r.score_total, grade: r.score_grade, as_of: r.score_as_of },
      layers: Object.fromEntries(LAYERS.map((l) => [l, layers[l] === undefined ? null : layers[l]])),
      price_per_sqft: price, // basis tells the reader if it is the project's own price or the micro-market benchmark
      rera: { number: r.rera_number, status: r.rera_status, verified_on: r.rera_verified_at, official_record_url: r.rera_url || rera.url },
      projection: r.base === null ? null : {
        unit: 'percent_per_year',
        conservative: r.conservative,
        base: r.base,
        optimistic: r.optimistic,
        horizon_years: r.horizon_years,
        model_version: r.model_version,
        as_of: r.projection_as_of,
        assumptions: r.assumptions,
        is_forecast: false,
      },
    });
  }

  const best = (pick, dir) => {
    const cands = projects.map((p) => ({ slug: p.slug, v: pick(p) })).filter((x) => typeof x.v === 'number');
    if (cands.length < 2) return null;
    const top = cands.reduce((a, b) => (dir === 'max' ? (b.v > a.v ? b : a) : b.v < a.v ? b : a));
    // a tie is not a "best"
    return cands.filter((c) => c.v === top.v).length > 1 ? null : top.slug;
  };

  return {
    projects,
    layers: LAYERS.map((l) => ({ key: l, name: LAYER_NAMES[l] })),
    highlights: {
      highest_score: best((p) => p.score && p.score.total, 'max'),
      highest_base_projection: best((p) => p.projection && p.projection.base, 'max'),
      lowest_price_per_sqft: best((p) => p.price_per_sqft && p.price_per_sqft.price_per_sqft, 'min'),
    },
    ranking_note: 'Highlights are read straight from the model and data. They are not recommendations.',
    disclaimer,
    printable: true,
  };
}

async function compareBySlugs(slugs) {
  const resolved = await resolveSlugs(slugs);
  const data = await buildComparison(resolved.map((r) => r.id));
  return { ...data, share: { slugs: resolved.map((r) => r.slug) } };
}

function randomCode(len = 8) {
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** Create (or reuse) a short code for an ordered set of projects. */
async function createShareLink(slugs) {
  const resolved = await resolveSlugs(slugs);
  const ids = resolved.map((r) => r.id);
  const existing = await pool.query('SELECT code FROM shared_comparisons WHERE project_ids = $1::uuid[]', [ids]);
  let code = existing.rows[0] && existing.rows[0].code;
  for (let i = 0; !code && i < 5; i += 1) {
    const candidate = randomCode();
    const ins = await pool.query(
      `INSERT INTO shared_comparisons (code, project_ids) VALUES ($1, $2::uuid[]) ON CONFLICT DO NOTHING RETURNING code`,
      [candidate, ids]
    );
    if (ins.rows[0]) code = ins.rows[0].code;
    else {
      const again = await pool.query('SELECT code FROM shared_comparisons WHERE project_ids = $1::uuid[]', [ids]);
      if (again.rows[0]) code = again.rows[0].code;
    }
  }
  if (!code) throw E.unavailable('Could not create a share link. Please try again.', 'SHARE_FAILED');
  return { code, url: `${env.PUBLIC_BASE_URL.replace(/\/$/, '')}/tools/compare?c=${code}`, slugs: resolved.map((r) => r.slug) };
}

async function compareByCode(code) {
  const { rows } = await pool.query('UPDATE shared_comparisons SET hits = hits + 1 WHERE code = $1 RETURNING project_ids', [code.toUpperCase()]);
  if (!rows[0]) throw E.notFound('This comparison link is not valid.', 'SHARE_NOT_FOUND');
  const data = await buildComparison(rows[0].project_ids);
  if (data.projects.length < MIN) throw E.gone('Some projects in this comparison are no longer available.', 'COMPARISON_UNAVAILABLE');
  return { ...data, share: { code, slugs: data.projects.map((p) => p.slug) } };
}

module.exports = { compareBySlugs, compareByCode, createShareLink, MIN, MAX };
