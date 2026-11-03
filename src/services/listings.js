'use strict';

/**
 * Listings (spec 6.3).
 *
 * Ranking rule (published on the Score page and in every response as `ranking_rule`):
 *   1. base-case projected annual appreciation, high to low
 *   2. NextMillion Score, high to low
 *   3. project name, A to Z
 * Nothing else influences order. There is no boost, paid placement or manual rank field
 * anywhere in the schema, so the admin console cannot alter rank outside the model.
 */

const { pool } = require('../db/pool');
const config = require('./configService');

const RANKING_RULE =
  'Projects are ordered by base-case projected annual appreciation (high to low), then by NextMillion Score, then by name. ' +
  'No paid placement and no manual boosting. Order is produced by the published model only.';

const STATUS_LABEL = { under_construction: 'Under construction', ready: 'Ready' };

// Every listing-eligible project must have a published, current score AND a current projection.
const FROM = `
  FROM projects p
  JOIN developers d        ON d.id = p.developer_id AND d.status = 'active'
  JOIN micro_markets mm    ON mm.id = p.micro_market_id
  JOIN nextmillion_scores s ON s.subject_type = 'project' AND s.subject_id = p.id AND s.is_current
  JOIN projections pr      ON pr.project_id = p.id AND pr.is_current
  WHERE p.published`;

const COLUMNS = `
  p.id, p.slug, p.name, p.status, p.rera_status, p.unit_types, p.budget_min_inr, p.budget_max_inr,
  d.slug AS dev_slug, d.name AS dev_name, mm.slug AS mm_slug, mm.name AS mm_name,
  s.total AS score_total, s.grade AS score_grade, s.computed_at AS score_computed_at,
  pr.conservative, pr.base, pr.optimistic, pr.horizon_years, pr.assumptions, pr.model_version, pr.as_of AS projection_as_of`;

const ORDER_BY = (sort, order) => {
  const dir = order === 'asc' ? 'ASC' : 'DESC';
  const primary = sort === 'score' ? `s.total ${dir}, pr.base DESC` : `pr.base ${dir}, s.total DESC`;
  return `ORDER BY ${primary}, p.name ASC, p.id ASC`;
};

function mapListing(r, disclaimer) {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    path: `/listings/${r.slug}`,
    developer: { slug: r.dev_slug, name: r.dev_name, path: `/builders/${r.dev_slug}` },
    micro_market: { slug: r.mm_slug, name: r.mm_name, path: `/markets/${r.mm_slug}` },
    status: r.status,
    status_label: STATUS_LABEL[r.status] || r.status,
    rera_status: r.rera_status,
    unit_types: r.unit_types,
    budget: { min_inr: r.budget_min_inr, max_inr: r.budget_max_inr },
    score: { total: r.score_total, grade: r.score_grade, as_of: r.score_computed_at },
    projection: {
      unit: 'percent_per_year',
      conservative: r.conservative,
      base: r.base,
      optimistic: r.optimistic,
      horizon_years: r.horizon_years,
      model_version: r.model_version,
      as_of: r.projection_as_of,
      assumptions: r.assumptions, // shown on tap
      is_forecast: false,
      disclaimer,
    },
    request_report_path: `/request-report?project=${encodeURIComponent(r.slug)}`,
  };
}

async function getDisclaimer() {
  return (await config.get('disclaimer')).text;
}

async function loadBands() {
  return (await config.get('budget_bands')).bands;
}

/**
 * filters: { q, micro_market[], developer[], status[], grade[], budget[], sort, order, page, page_size }
 * All filters combine with AND; values inside one filter combine with OR.
 */
async function list(filters) {
  const { q, micro_market = [], developer = [], status = [], grade = [], budget = [], sort = 'appreciation', order = 'desc', page = 1, page_size = 12 } = filters;
  const params = [];
  const where = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (q) where.push(`(p.name ILIKE ${add(`%${escapeLike(q)}%`)} OR d.name ILIKE $${params.length})`);
  if (micro_market.length) where.push(`mm.slug = ANY(${add(micro_market)})`);
  if (developer.length) where.push(`d.slug = ANY(${add(developer)})`);
  if (status.length) where.push(`p.status = ANY(${add(status)})`);
  if (grade.length) where.push(`s.grade = ANY(${add(grade.map((g) => g.toUpperCase()))})`);

  if (budget.length) {
    const bands = (await loadBands()).filter((b) => budget.includes(b.key));
    if (bands.length) {
      const ors = bands.map((b) => {
        const lo = add(b.min_inr);
        if (b.max_inr == null) return `(p.budget_max_inr IS NULL OR p.budget_max_inr >= ${lo})`;
        const hi = add(b.max_inr);
        return `(COALESCE(p.budget_max_inr, p.budget_min_inr) >= ${lo} AND COALESCE(p.budget_min_inr, p.budget_max_inr) < ${hi})`;
      });
      where.push(`(${ors.join(' OR ')})`);
    }
  }

  const extra = where.length ? ` AND ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT ${COLUMNS}, count(*) OVER() AS total_count ${FROM}${extra} ${ORDER_BY(sort, order)} LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );
  const disclaimer = await getDisclaimer();
  return {
    total: rows.length ? Number(rows[0].total_count) : await countOnly(extra, params.slice(0, params.length - 2)),
    items: rows.map((r) => mapListing(r, disclaimer)),
    disclaimer,
  };
}

async function countOnly(extra, params) {
  const { rows } = await pool.query(`SELECT count(*) AS n ${FROM}${extra}`, params);
  return Number(rows[0].n);
}

/** Top N by the ranking rule, optionally excluding one project and constrained to a market or developer. */
async function top(limit, { excludeId, microMarketId, developerId } = {}) {
  const params = [];
  const where = [];
  if (excludeId) where.push(`p.id <> $${params.push(excludeId)}`);
  if (microMarketId && developerId) where.push(`(p.micro_market_id = $${params.push(microMarketId)} OR p.developer_id = $${params.push(developerId)})`);
  else if (microMarketId) where.push(`p.micro_market_id = $${params.push(microMarketId)}`);
  else if (developerId) where.push(`p.developer_id = $${params.push(developerId)}`);
  const extra = where.length ? ` AND ${where.join(' AND ')}` : '';
  params.push(limit);
  const { rows } = await pool.query(`SELECT ${COLUMNS} ${FROM}${extra} ${ORDER_BY('appreciation', 'desc')} LIMIT $${params.length}`, params);
  const disclaimer = await getDisclaimer();
  return rows.map((r) => mapListing(r, disclaimer));
}

/** Filter options with counts, computed over all listing-eligible projects. */
async function facets() {
  const q = (sql) => pool.query(sql).then((r) => r.rows);
  const [markets, developers, statuses, grades, bandsCfg] = await Promise.all([
    q(`SELECT mm.slug, mm.name, count(*)::int AS count ${FROM} GROUP BY mm.slug, mm.name ORDER BY mm.name`),
    q(`SELECT d.slug, d.name, count(*)::int AS count ${FROM} GROUP BY d.slug, d.name ORDER BY d.name`),
    q(`SELECT p.status AS value, count(*)::int AS count ${FROM} GROUP BY p.status ORDER BY p.status`),
    q(`SELECT s.grade AS value, count(*)::int AS count ${FROM} GROUP BY s.grade ORDER BY s.grade`),
    loadBands(),
  ]);
  const budgetCounts = await Promise.all(
    bandsCfg.map(async (b) => {
      const params = [b.min_inr];
      let cond;
      if (b.max_inr == null) cond = `(p.budget_max_inr IS NULL OR p.budget_max_inr >= $1)`;
      else {
        params.push(b.max_inr);
        cond = `(COALESCE(p.budget_max_inr, p.budget_min_inr) >= $1 AND COALESCE(p.budget_min_inr, p.budget_max_inr) < $2)`;
      }
      const { rows } = await pool.query(`SELECT count(*)::int AS n ${FROM} AND ${cond}`, params);
      return { key: b.key, label: b.label, count: rows[0].n };
    })
  );
  return {
    micro_markets: markets,
    developers,
    statuses: statuses.map((s) => ({ value: s.value, label: STATUS_LABEL[s.value] || s.value, count: s.count })),
    grades,
    budget_bands: budgetCounts,
  };
}

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

module.exports = { list, top, facets, mapListing, getDisclaimer, RANKING_RULE, STATUS_LABEL, FROM, COLUMNS, escapeLike };
