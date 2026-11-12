'use strict';

const { pool } = require('../db/pool');
const { E } = require('../lib/errors');
const { audit } = require('./audit');

// PRD Section 6.3 & 12: Absolute prohibition of manual ranking / boosting
const FORBIDDEN_RANK_FIELDS = ['rank', 'ranking', 'boost', 'manual_rank', 'priority', 'order_override', 'sponsored', 'featured_override'];

function assertNoRankOverride(input) {
  for (const field of FORBIDDEN_RANK_FIELDS) {
    if (Object.hasOwn(input, field)) {
      throw E.badRequest(
        `Field "${field}" is prohibited. Per NextMillion Realty Independence Policy (PRD 6.3 & 12), rankings are strictly rule-based and computed from model output; manual ranking overrides do not exist.`,
        'RANK_OVERRIDE_FORBIDDEN'
      );
    }
  }
}

// ───────────────────────── Projects ─────────────────────────

async function listProjects({ q, developer_id, micro_market_id, status, published, page = 1, page_size = 20 }) {
  const where = [];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (q) {
    where.push(`(p.name ILIKE ${add(`%${q}%`)} OR p.slug ILIKE ${add(`%${q}%`)})`);
  }
  if (developer_id) {
    where.push(`p.developer_id = ${add(developer_id)}`);
  }
  if (micro_market_id) {
    where.push(`p.micro_market_id = ${add(micro_market_id)}`);
  }
  if (status) {
    where.push(`p.status = ${add(status)}`);
  }
  if (typeof published === 'boolean') {
    where.push(`p.published = ${add(published)}`);
  }

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT p.*,
            d.name AS developer_name, d.slug AS developer_slug,
            mm.name AS micro_market_name, mm.slug AS micro_market_slug,
            s.total AS score_total, s.grade AS score_grade,
            proj.base AS projected_base,
            count(*) OVER() AS total_count
     FROM projects p
     JOIN developers d ON d.id = p.developer_id
     JOIN micro_markets mm ON mm.id = p.micro_market_id
     LEFT JOIN nextmillion_scores s ON s.subject_type = 'project' AND s.subject_id = p.id AND s.is_current
     LEFT JOIN projections proj ON proj.project_id = p.id AND proj.is_current
     ${whereClause}
     ORDER BY p.name ASC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

async function getProjectById(id) {
  const { rows } = await pool.query(
    `SELECT p.*,
            d.name AS developer_name, d.slug AS developer_slug,
            mm.name AS micro_market_name, mm.slug AS micro_market_slug,
            s.total AS score_total, s.grade AS score_grade, s.computed_at AS score_as_of,
            proj.conservative AS proj_conservative, proj.base AS proj_base, proj.optimistic AS proj_optimistic
     FROM projects p
     JOIN developers d ON d.id = p.developer_id
     JOIN micro_markets mm ON mm.id = p.micro_market_id
     LEFT JOIN nextmillion_scores s ON s.subject_type = 'project' AND s.subject_id = p.id AND s.is_current
     LEFT JOIN projections proj ON proj.project_id = p.id AND proj.is_current
     WHERE p.id = $1`,
    [id]
  );
  if (!rows[0]) throw E.notFound('Project not found.', 'PROJECT_NOT_FOUND');
  return rows[0];
}

async function createProject(input, actor = 'founder') {
  assertNoRankOverride(input);

  const { rows } = await pool.query(
    `INSERT INTO projects (
       developer_id, micro_market_id, name, slug, rera_number, rera_url, rera_status,
       rera_verified_at, status, launch_date, promised_possession_date, unit_types,
       budget_min_inr, budget_max_inr, published
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING *`,
    [
      input.developer_id,
      input.micro_market_id,
      input.name.trim(),
      input.slug.trim().toLowerCase(),
      input.rera_number || null,
      input.rera_url || null,
      input.rera_status || 'pending',
      input.rera_verified_at || null,
      input.status,
      input.launch_date || null,
      input.promised_possession_date || null,
      input.unit_types || [],
      input.budget_min_inr || null,
      input.budget_max_inr || null,
      Boolean(input.published),
    ]
  );

  await audit({
    actor,
    action: 'project.created',
    entity: `project:${rows[0].id}`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

async function updateProject(id, input, actor = 'founder') {
  assertNoRankOverride(input);

  const curRes = await pool.query('SELECT * FROM projects WHERE id = $1', [id]);
  const cur = curRes.rows[0];
  if (!cur) throw E.notFound('Project not found.', 'PROJECT_NOT_FOUND');

  const { rows } = await pool.query(
    `UPDATE projects SET
       developer_id = COALESCE($2, developer_id),
       micro_market_id = COALESCE($3, micro_market_id),
       name = COALESCE($4, name),
       slug = COALESCE($5, slug),
       rera_number = CASE WHEN $6::boolean THEN $7 ELSE rera_number END,
       rera_url = CASE WHEN $8::boolean THEN $9 ELSE rera_url END,
       rera_status = COALESCE($10, rera_status),
       rera_verified_at = CASE WHEN $11::boolean THEN $12 ELSE rera_verified_at END,
       status = COALESCE($13, status),
       launch_date = CASE WHEN $14::boolean THEN $15 ELSE launch_date END,
       promised_possession_date = CASE WHEN $16::boolean THEN $17 ELSE promised_possession_date END,
       unit_types = COALESCE($18, unit_types),
       budget_min_inr = CASE WHEN $19::boolean THEN $20 ELSE budget_min_inr END,
       budget_max_inr = CASE WHEN $21::boolean THEN $22 ELSE budget_max_inr END,
       published = COALESCE($23, published)
     WHERE id = $1 RETURNING *`,
    [
      id,
      input.developer_id || null,
      input.micro_market_id || null,
      input.name?.trim() || null,
      input.slug?.trim().toLowerCase() || null,
      Object.hasOwn(input, 'rera_number'),
      input.rera_number ?? null,
      Object.hasOwn(input, 'rera_url'),
      input.rera_url ?? null,
      input.rera_status || null,
      Object.hasOwn(input, 'rera_verified_at'),
      input.rera_verified_at ?? null,
      input.status || null,
      Object.hasOwn(input, 'launch_date'),
      input.launch_date ?? null,
      Object.hasOwn(input, 'promised_possession_date'),
      input.promised_possession_date ?? null,
      input.unit_types || null,
      Object.hasOwn(input, 'budget_min_inr'),
      input.budget_min_inr ?? null,
      Object.hasOwn(input, 'budget_max_inr'),
      input.budget_max_inr ?? null,
      typeof input.published === 'boolean' ? input.published : null,
    ]
  );

  await audit({
    actor,
    action: 'project.updated',
    entity: `project:${id}`,
    before: cur,
    after: rows[0],
  });

  return rows[0];
}

// ───────────────────────── Developers ─────────────────────────

async function listDevelopers({ q, status, page = 1, page_size = 20 }) {
  const where = [];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (q) {
    where.push(`(d.name ILIKE ${add(`%${q}%`)} OR d.slug ILIKE ${add(`%${q}%`)})`);
  }
  if (status) {
    where.push(`d.status = ${add(status)}`);
  }

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT d.*,
            s.total AS score_total, s.grade AS score_grade,
            (SELECT count(*)::int FROM projects p WHERE p.developer_id = d.id) AS project_count,
            count(*) OVER() AS total_count
     FROM developers d
     LEFT JOIN nextmillion_scores s ON s.subject_type = 'developer' AND s.subject_id = d.id AND s.is_current
     ${whereClause}
     ORDER BY d.name ASC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

async function getDeveloperById(id) {
  const { rows } = await pool.query(
    `SELECT d.*,
            s.total AS score_total, s.grade AS score_grade, s.computed_at AS score_as_of
     FROM developers d
     LEFT JOIN nextmillion_scores s ON s.subject_type = 'developer' AND s.subject_id = d.id AND s.is_current
     WHERE d.id = $1`,
    [id]
  );
  if (!rows[0]) throw E.notFound('Developer not found.', 'DEVELOPER_NOT_FOUND');

  const deliveryRes = await pool.query(
    `SELECT dr.*, ds.name AS source_name
     FROM developer_delivery_records dr
     JOIN data_sources ds ON ds.id = dr.source_id
     WHERE dr.developer_id = $1 ORDER BY dr.as_of DESC`,
    [id]
  );

  return { ...rows[0], delivery_records: deliveryRes.rows };
}

async function createDeveloper(input, actor = 'founder') {
  const { rows } = await pool.query(
    `INSERT INTO developers (name, slug, rera_ids, headquarters, description, status)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      input.name.trim(),
      input.slug.trim().toLowerCase(),
      input.rera_ids || [],
      input.headquarters || null,
      input.description || null,
      input.status || 'active',
    ]
  );

  await audit({
    actor,
    action: 'developer.created',
    entity: `developer:${rows[0].id}`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

async function updateDeveloper(id, input, actor = 'founder') {
  const curRes = await pool.query('SELECT * FROM developers WHERE id = $1', [id]);
  const cur = curRes.rows[0];
  if (!cur) throw E.notFound('Developer not found.', 'DEVELOPER_NOT_FOUND');

  const { rows } = await pool.query(
    `UPDATE developers SET
       name = COALESCE($2, name),
       slug = COALESCE($3, slug),
       rera_ids = COALESCE($4, rera_ids),
       headquarters = CASE WHEN $5::boolean THEN $6 ELSE headquarters END,
       description = CASE WHEN $7::boolean THEN $8 ELSE description END,
       status = COALESCE($9, status)
     WHERE id = $1 RETURNING *`,
    [
      id,
      input.name?.trim() || null,
      input.slug?.trim().toLowerCase() || null,
      input.rera_ids || null,
      Object.hasOwn(input, 'headquarters'),
      input.headquarters ?? null,
      Object.hasOwn(input, 'description'),
      input.description ?? null,
      input.status || null,
    ]
  );

  await audit({
    actor,
    action: 'developer.updated',
    entity: `developer:${id}`,
    before: cur,
    after: rows[0],
  });

  return rows[0];
}

// ───────────────────────── Delivery Records ─────────────────────────

async function createDeliveryRecord({ developerId, delivered, delayed, ongoing, sourceId, asOf, actor = 'analyst' }) {
  if (delivered < 0 || delayed < 0 || ongoing < 0) {
    throw E.badRequest('Delivery counts cannot be negative.', 'INVALID_COUNTS');
  }
  if (!sourceId) throw E.badRequest('Source is mandatory for delivery records.', 'SOURCE_REQUIRED');
  if (!asOf) throw E.badRequest('As-of date is mandatory.', 'DATE_REQUIRED');

  const { rows } = await pool.query(
    `INSERT INTO developer_delivery_records (developer_id, delivered, delayed, ongoing, source_id, as_of)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [developerId, delivered, delayed, ongoing, sourceId, asOf]
  );

  await audit({
    actor,
    action: 'developer_delivery.created',
    entity: `developer:${developerId}:delivery`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

async function deleteDeliveryRecord(id, actor = 'analyst') {
  const { rows } = await pool.query('DELETE FROM developer_delivery_records WHERE id = $1 RETURNING *', [id]);
  if (!rows[0]) throw E.notFound('Delivery record not found.', 'RECORD_NOT_FOUND');

  await audit({
    actor,
    action: 'developer_delivery.deleted',
    entity: `delivery_record:${id}`,
    before: rows[0],
    after: null,
  });

  return { success: true };
}

// ───────────────────────── Micro-Markets ─────────────────────────

async function listMicroMarkets() {
  const { rows } = await pool.query(
    `SELECT mm.*,
            (SELECT count(*)::int FROM projects p WHERE p.micro_market_id = mm.id) AS project_count,
            latest.price_per_sqft AS current_price_per_sqft, latest.as_of AS price_as_of, latest.stale
     FROM micro_markets mm
     LEFT JOIN LATERAL (
       SELECT pp.price_per_sqft, pp.as_of,
              ((pp.as_of + COALESCE(pp.freshness_days, ds.freshness_days)) < CURRENT_DATE) AS stale
       FROM price_points pp JOIN data_sources ds ON ds.id = pp.source_id
       WHERE pp.micro_market_id = mm.id ORDER BY pp.as_of DESC, pp.created_at DESC LIMIT 1
     ) latest ON true
     ORDER BY mm.name ASC`
  );
  return rows;
}

async function getMicroMarketById(id) {
  const { rows } = await pool.query('SELECT * FROM micro_markets WHERE id = $1', [id]);
  if (!rows[0]) throw E.notFound('Micro-market not found.', 'MARKET_NOT_FOUND');
  return rows[0];
}

async function createMicroMarket(input, actor = 'founder') {
  const { rows } = await pool.query(
    `INSERT INTO micro_markets (name, slug, summary, geography, supply_notes, infrastructure_notes)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [
      input.name.trim(),
      input.slug.trim().toLowerCase(),
      input.summary || null,
      input.geography ? JSON.stringify(input.geography) : null,
      input.supply_notes || null,
      input.infrastructure_notes || null,
    ]
  );

  await audit({
    actor,
    action: 'micro_market.created',
    entity: `micro_market:${rows[0].id}`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

async function updateMicroMarket(id, input, actor = 'founder') {
  const curRes = await pool.query('SELECT * FROM micro_markets WHERE id = $1', [id]);
  const cur = curRes.rows[0];
  if (!cur) throw E.notFound('Micro-market not found.', 'MARKET_NOT_FOUND');

  const { rows } = await pool.query(
    `UPDATE micro_markets SET
       name = COALESCE($2, name),
       slug = COALESCE($3, slug),
       summary = CASE WHEN $4::boolean THEN $5 ELSE summary END,
       supply_notes = CASE WHEN $6::boolean THEN $7 ELSE supply_notes END,
       infrastructure_notes = CASE WHEN $8::boolean THEN $9 ELSE infrastructure_notes END,
       geography = CASE WHEN $10::boolean THEN $11 ELSE geography END
     WHERE id = $1 RETURNING *`,
    [
      id,
      input.name?.trim() || null,
      input.slug?.trim().toLowerCase() || null,
      Object.hasOwn(input, 'summary'),
      input.summary ?? null,
      Object.hasOwn(input, 'supply_notes'),
      input.supply_notes ?? null,
      Object.hasOwn(input, 'infrastructure_notes'),
      input.infrastructure_notes ?? null,
      Object.hasOwn(input, 'geography'),
      input.geography ? JSON.stringify(input.geography) : null,
    ]
  );

  await audit({
    actor,
    action: 'micro_market.updated',
    entity: `micro_market:${id}`,
    before: cur,
    after: rows[0],
  });

  return rows[0];
}

module.exports = {
  listProjects,
  getProjectById,
  createProject,
  updateProject,
  listDevelopers,
  getDeveloperById,
  createDeveloper,
  updateDeveloper,
  createDeliveryRecord,
  deleteDeliveryRecord,
  listMicroMarkets,
  getMicroMarketById,
  createMicroMarket,
  updateMicroMarket,
};
