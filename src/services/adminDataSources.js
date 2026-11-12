'use strict';

const { pool } = require('../db/pool');
const { E } = require('../lib/errors');
const { audit } = require('./audit');

// ───────────────────────── Data Sources ─────────────────────────

async function listDataSources() {
  const { rows } = await pool.query(
    `SELECT ds.*,
            (SELECT count(*)::int FROM price_points pp WHERE pp.source_id = ds.id) AS price_points_count,
            (SELECT count(*)::int FROM evidence_items ei WHERE ei.source_id = ds.id) AS evidence_count
     FROM data_sources ds
     ORDER BY ds.name ASC`
  );
  return rows;
}

async function createDataSource(input, actor = 'founder') {
  if (!input.name || !input.name.trim()) throw E.badRequest('Source name is required.', 'NAME_REQUIRED');
  if (!input.type || !input.type.trim()) throw E.badRequest('Source type is required.', 'TYPE_REQUIRED');

  const { rows } = await pool.query(
    `INSERT INTO data_sources (name, type, url, terms_note, refresh_schedule, freshness_days, last_success)
     VALUES ($1, $2, $3, $4, $5, $6, now())
     RETURNING *`,
    [
      input.name.trim(),
      input.type.trim(),
      input.url || null,
      input.terms_note || null,
      input.refresh_schedule || null,
      input.freshness_days ? Math.max(1, Number(input.freshness_days)) : 30,
    ]
  );

  await audit({
    actor,
    action: 'data_source.created',
    entity: `data_source:${rows[0].id}`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

async function updateDataSource(id, input, actor = 'founder') {
  const curRes = await pool.query('SELECT * FROM data_sources WHERE id = $1', [id]);
  const cur = curRes.rows[0];
  if (!cur) throw E.notFound('Data source not found.', 'SOURCE_NOT_FOUND');

  const { rows } = await pool.query(
    `UPDATE data_sources SET
       name = COALESCE($2, name),
       type = COALESCE($3, type),
       url = CASE WHEN $4::boolean THEN $5 ELSE url END,
       terms_note = CASE WHEN $6::boolean THEN $7 ELSE terms_note END,
       refresh_schedule = CASE WHEN $8::boolean THEN $9 ELSE refresh_schedule END,
       freshness_days = COALESCE($10, freshness_days),
       last_success = CASE WHEN $11::boolean THEN now() ELSE last_success END
     WHERE id = $1 RETURNING *`,
    [
      id,
      input.name?.trim() || null,
      input.type?.trim() || null,
      Object.hasOwn(input, 'url'),
      input.url ?? null,
      Object.hasOwn(input, 'terms_note'),
      input.terms_note ?? null,
      Object.hasOwn(input, 'refresh_schedule'),
      input.refresh_schedule ?? null,
      input.freshness_days ? Math.max(1, Number(input.freshness_days)) : null,
      Boolean(input.record_success),
    ]
  );

  await audit({
    actor,
    action: 'data_source.updated',
    entity: `data_source:${id}`,
    before: cur,
    after: rows[0],
  });

  return rows[0];
}

// ───────────────────────── Price Points ─────────────────────────

async function createPricePoint({
  microMarketId = null,
  projectId = null,
  pricePerSqft,
  sourceId,
  asOf,
  freshnessDays = null,
  actor = 'analyst',
}) {
  if ((!microMarketId && !projectId) || (microMarketId && projectId)) {
    throw E.badRequest('Price point must belong to either a micro-market or a project, not both.', 'INVALID_TARGET');
  }
  if (!pricePerSqft || Number(pricePerSqft) <= 0) {
    throw E.badRequest('Price per sqft must be a positive number.', 'INVALID_PRICE');
  }
  if (!sourceId) throw E.badRequest('A reputable data source is mandatory for price points.', 'SOURCE_REQUIRED');
  if (!asOf) throw E.badRequest('As-of date is mandatory.', 'DATE_REQUIRED');

  // Verify source exists
  const src = await pool.query('SELECT id, name FROM data_sources WHERE id = $1', [sourceId]);
  if (!src.rows[0]) throw E.notFound('Data source not found.', 'SOURCE_NOT_FOUND');

  const { rows } = await pool.query(
    `INSERT INTO price_points (micro_market_id, project_id, price_per_sqft, source_id, as_of, freshness_days)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [microMarketId || null, projectId || null, pricePerSqft, sourceId, asOf, freshnessDays ? Number(freshnessDays) : null]
  );

  await audit({
    actor,
    action: 'price_point.created',
    entity: `price_point:${rows[0].id}`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

async function listPricePoints({ microMarketId, projectId, page = 1, page_size = 20 }) {
  const where = [];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (microMarketId) where.push(`pp.micro_market_id = ${add(microMarketId)}`);
  if (projectId) where.push(`pp.project_id = ${add(projectId)}`);

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT pp.*, ds.name AS source_name, ds.url AS source_url,
            ((pp.as_of + COALESCE(pp.freshness_days, ds.freshness_days)) < CURRENT_DATE) AS stale,
            count(*) OVER() AS total_count
     FROM price_points pp
     JOIN data_sources ds ON ds.id = pp.source_id
     ${whereClause}
     ORDER BY pp.as_of DESC, pp.created_at DESC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

// ───────────────────────── Data Freshness Audit Report ─────────────────────────

async function getDataFreshnessReport() {
  const [sources, markets] = await Promise.all([
    pool.query(`SELECT id, name, freshness_days, last_success FROM data_sources ORDER BY name`),
    pool.query(`
      SELECT mm.id, mm.name, mm.slug,
             latest.price_per_sqft, latest.as_of, latest.source_id, latest.source_name,
             latest.freshness_days, latest.stale,
             (CURRENT_DATE - latest.as_of) AS days_since_as_of
      FROM micro_markets mm
      LEFT JOIN LATERAL (
        SELECT pp.price_per_sqft, pp.as_of, ds.id AS source_id, ds.name AS source_name,
               COALESCE(pp.freshness_days, ds.freshness_days) AS freshness_days,
               ((pp.as_of + COALESCE(pp.freshness_days, ds.freshness_days)) < CURRENT_DATE) AS stale
        FROM price_points pp
        JOIN data_sources ds ON ds.id = pp.source_id
        WHERE pp.micro_market_id = mm.id
        ORDER BY pp.as_of DESC, pp.created_at DESC LIMIT 1
      ) latest ON true
      ORDER BY mm.name ASC
    `),
  ]);

  const marketList = markets.rows.map((m) => ({
    micro_market_id: m.id,
    name: m.name,
    slug: m.slug,
    has_price_point: Boolean(m.price_per_sqft),
    price_per_sqft: m.price_per_sqft,
    as_of: m.as_of,
    source_name: m.source_name,
    freshness_days: m.freshness_days,
    days_since_as_of: m.days_since_as_of !== null ? Number(m.days_since_as_of) : null,
    stale: Boolean(m.stale),
  }));

  const staleMarkets = marketList.filter((m) => m.has_price_point && m.stale);
  const unpricedMarkets = marketList.filter((m) => !m.has_price_point);

  return {
    total_sources: sources.rows.length,
    total_markets: marketList.length,
    fresh_markets_count: marketList.filter((m) => m.has_price_point && !m.stale).length,
    stale_markets_count: staleMarkets.length,
    unpriced_markets_count: unpricedMarkets.length,
    markets: marketList,
    sources: sources.rows,
  };
}

module.exports = {
  listDataSources,
  createDataSource,
  updateDataSource,
  createPricePoint,
  listPricePoints,
  getDataFreshnessReport,
};
