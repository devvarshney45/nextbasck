'use strict';

/** Project search (request form select) and Project Detail (spec 6.2 select, 6.4). */

const { pool } = require('../db/pool');
const config = require('./configService');
const listings = require('./listings');
const { latestPrice } = require('./pricing');
const { describeBands, loadScoringConfig, normaliseWeights } = require('./scoring');
const { E } = require('../lib/errors');

const { LAYERS } = config;
const LAYER_RISK_THRESHOLD = 50; // a layer below this is flagged (same line as the bottom grade band)
const DELAY_SHARE_THRESHOLD = 0.3; // delayed / (delivered + delayed)

async function search(q, limit = 10) {
  const like = q ? `%${listings.escapeLike(q)}%` : '%';
  const { rows } = await pool.query(
    `SELECT p.id, p.slug, p.name, d.name AS developer, mm.name AS micro_market
     FROM projects p JOIN developers d ON d.id=p.developer_id AND d.status='active' JOIN micro_markets mm ON mm.id=p.micro_market_id
     WHERE p.published AND (p.name ILIKE $1 OR d.name ILIKE $1)
     ORDER BY (p.name ILIKE $2) DESC, p.name ASC LIMIT $3`,
    [like, q ? `${listings.escapeLike(q)}%` : '%', limit]
  );
  return rows;
}

/** Deterministic, documented risk rules. Each flag names the evidence it came from. */
function buildRiskFlags({ project, layers, delivery, prices }) {
  const flags = [];
  const today = new Date().toISOString().slice(0, 10);
  if (project.rera_status !== 'registered') {
    flags.push({ code: 'RERA_STATUS', severity: 'high', message: `RERA registration status is "${project.rera_status}".` });
  }
  if (!project.rera_verified_at) {
    flags.push({ code: 'RERA_UNVERIFIED', severity: 'medium', message: 'RERA details have not yet been checked by our team against the official record.' });
  }
  if (project.status === 'under_construction' && project.promised_possession_date && project.promised_possession_date < today) {
    flags.push({ code: 'POSSESSION_DATE_PASSED', severity: 'high', message: `Promised possession date (${project.promised_possession_date}) has passed and the project is still under construction.` });
  }
  for (const l of LAYERS) {
    if (layers[l] !== undefined && layers[l] < LAYER_RISK_THRESHOLD) {
      flags.push({ code: `LOW_${l.toUpperCase()}_LAYER`, severity: 'medium', message: `${l[0].toUpperCase() + l.slice(1)} layer score is low (${layers[l]} out of 100).` });
    }
  }
  if (delivery) {
    const done = delivery.delivered + delivery.delayed;
    if (done > 0 && delivery.delayed / done >= DELAY_SHARE_THRESHOLD) {
      flags.push({ code: 'BUILDER_DELAYS', severity: 'medium', message: `Builder record shows ${delivery.delayed} delayed out of ${done} completed or late projects (source: ${delivery.source.name}, as of ${delivery.as_of}).` });
    }
  }
  if ((prices.project && prices.project.stale) || (prices.micro_market && prices.micro_market.stale)) {
    flags.push({ code: 'STALE_PRICE_DATA', severity: 'low', message: 'Some price data is older than its freshness window and is marked stale.' });
  }
  const order = { high: 0, medium: 1, low: 2 };
  return flags.sort((a, b) => order[a.severity] - order[b.severity] || a.code.localeCompare(b.code));
}

async function latestDelivery(developerId) {
  const { rows } = await pool.query(
    `SELECT r.delivered, r.delayed, r.ongoing, r.as_of, ds.name AS source_name, ds.url AS source_url
     FROM developer_delivery_records r JOIN data_sources ds ON ds.id=r.source_id
     WHERE r.developer_id=$1 ORDER BY r.as_of DESC LIMIT 1`,
    [developerId]
  );
  const r = rows[0];
  return r ? { delivered: r.delivered, delayed: r.delayed, ongoing: r.ongoing, as_of: r.as_of, source: { name: r.source_name, url: r.source_url } } : null;
}

async function getBySlug(slug) {
  const { rows } = await pool.query(
    `SELECT p.*, d.id AS dev_id, d.slug AS dev_slug, d.name AS dev_name, d.status AS dev_status, mm.id AS mm_id, mm.slug AS mm_slug, mm.name AS mm_name
     FROM projects p JOIN developers d ON d.id=p.developer_id JOIN micro_markets mm ON mm.id=p.micro_market_id
     WHERE p.slug=$1 AND p.published AND d.status='active'`,
    [slug]
  );
  const p = rows[0];
  if (!p) throw E.notFound('Project not found.', 'PROJECT_NOT_FOUND');

  const [scoreRow, projRow, layerRows, devScore, delivery, projectPrice, marketPrice, sources, related, cfg, disclaimer, rera] = await Promise.all([
    pool.query(`SELECT total, grade, computed_at, weighting_version, previous_total FROM nextmillion_scores WHERE subject_type='project' AND subject_id=$1 AND is_current`, [p.id]),
    pool.query(`SELECT * FROM projections WHERE project_id=$1 AND is_current`, [p.id]),
    pool.query(`SELECT layer, score, as_of FROM current_layer_scores WHERE subject_type='project' AND subject_id=$1`, [p.id]),
    pool.query(`SELECT total, grade, computed_at FROM nextmillion_scores WHERE subject_type='developer' AND subject_id=$1 AND is_current`, [p.dev_id]),
    latestDelivery(p.dev_id),
    latestPrice({ projectId: p.id }),
    latestPrice({ microMarketId: p.mm_id }),
    pool.query(
      `SELECT DISTINCT ON (name, as_of) name, url, as_of, kind FROM (
         SELECT ds.name, ds.url, pp.as_of, 'price' AS kind FROM price_points pp JOIN data_sources ds ON ds.id=pp.source_id
           WHERE pp.project_id=$1 OR pp.micro_market_id=$2
         UNION ALL
         SELECT ds.name, COALESCE(e.source_url, ds.url), e.date, 'evidence' FROM evidence_items e JOIN data_sources ds ON ds.id=e.source_id
           WHERE e.subject_type='project' AND e.subject_id=$1
       ) x ORDER BY name, as_of DESC`,
      [p.id, p.mm_id]
    ),
    listings.top(4, { excludeId: p.id, microMarketId: p.mm_id, developerId: p.dev_id }),
    loadScoringConfig(),
    listings.getDisclaimer(),
    config.get('rera_portal'),
  ]);

  const layers = Object.fromEntries(layerRows.rows.map((r) => [r.layer, r.score]));
  const pct = normaliseWeights(cfg.weights);
  const score = scoreRow.rows[0];
  const pr = projRow.rows[0];
  const prices = { project: projectPrice, micro_market: marketPrice };

  let benchmark = null;
  if (projectPrice || marketPrice) {
    benchmark = {
      project: projectPrice,
      micro_market: marketPrice,
      premium_to_market_pct: projectPrice && marketPrice ? Math.round(((projectPrice.price_per_sqft - marketPrice.price_per_sqft) / marketPrice.price_per_sqft) * 1000) / 10 : null,
    };
  }

  return {
    project: {
      id: p.id,
      slug: p.slug,
      name: p.name,
      status: p.status,
      status_label: listings.STATUS_LABEL[p.status],
      unit_types: p.unit_types,
      launch_date: p.launch_date,
      promised_possession_date: p.promised_possession_date,
      budget: { min_inr: p.budget_min_inr, max_inr: p.budget_max_inr },
      micro_market: { slug: p.mm_slug, name: p.mm_name, path: `/markets/${p.mm_slug}` },
    },
    rera: {
      number: p.rera_number,
      status: p.rera_status,
      verified_on: p.rera_verified_at,
      official_record_url: p.rera_url || rera.url, // deep link when known, else the official portal
      deep_link: Boolean(p.rera_url),
    },
    builder: {
      slug: p.dev_slug,
      name: p.dev_name,
      path: `/builders/${p.dev_slug}`,
      score: devScore.rows[0] ? { total: devScore.rows[0].total, grade: devScore.rows[0].grade, as_of: devScore.rows[0].computed_at } : null,
      delivery_record: delivery,
    },
    price_benchmark: benchmark,
    score: score
      ? {
          total: score.total,
          grade: score.grade,
          as_of: score.computed_at,
          provisional_weights: cfg.provisional,
          weighting_version: score.weighting_version,
          // free summary: scores and weights only. Evidence text stays inside the paid report.
          layers: LAYERS.filter((l) => layers[l] !== undefined).map((l) => ({ layer: l, score: layers[l], weight_pct: Math.round(pct[l] * 10) / 10 })),
        }
      : null,
    projection: pr
      ? {
          unit: 'percent_per_year',
          horizon_years: pr.horizon_years,
          model_version: pr.model_version,
          as_of: pr.as_of,
          assumptions: pr.assumptions,
          is_forecast: false,
          scenarios: ['conservative', 'base', 'optimistic'].map((k) => ({
            scenario: k,
            annual_rate_pct: pr[k],
            // what 1.00 grows to over the horizon at that user-visible assumed rate
            value_multiple: Math.round(Math.pow(1 + pr[k] / 100, pr.horizon_years) * 100) / 100,
          })),
          disclaimer,
        }
      : null,
    risk_flags: buildRiskFlags({ project: p, layers, delivery, prices }),
    data_sources: sources.rows.map((s) => ({ name: s.name, url: s.url, as_of: s.as_of, used_for: s.kind })),
    related_projects: related,
    full_report: { locked: ['evidence_items', 'layer_evidence_summaries', 'detailed_risk_analysis'], request_report_path: `/request-report?project=${encodeURIComponent(p.slug)}` },
    score_methodology_path: '/score',
    disclaimer,
  };
}

module.exports = { search, getBySlug, latestDelivery, buildRiskFlags, describeBands };
