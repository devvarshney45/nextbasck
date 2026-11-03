'use strict';

/** Builder Directory and Builder Profile (spec 6.5) plus right-of-reply / correction intake. */

const { pool } = require('../db/pool');
const config = require('./configService');
const listings = require('./listings');
const { latestDelivery } = require('./projects');
const { normaliseWeights, loadScoringConfig } = require('./scoring');
const { E } = require('../lib/errors');

const { LAYERS } = config;

async function directory({ q, grade = [], micro_market = [], sort = 'name', order = 'asc', page = 1, page_size = 12 }) {
  const params = [];
  const where = [`d.status = 'active'`];
  const add = (v) => params.push(v) && `$${params.length}`;
  if (q) where.push(`d.name ILIKE ${add(`%${listings.escapeLike(q)}%`)}`);
  if (grade.length) where.push(`s.grade = ANY(${add(grade.map((g) => g.toUpperCase()))})`);
  if (micro_market.length)
    where.push(`EXISTS (SELECT 1 FROM projects p2 JOIN micro_markets m2 ON m2.id=p2.micro_market_id WHERE p2.developer_id=d.id AND p2.published AND m2.slug = ANY(${add(micro_market)}))`);

  const dir = order === 'desc' ? 'DESC' : 'ASC';
  const orderBy =
    sort === 'score' ? `s.total ${dir} NULLS LAST, d.name ASC` : `d.name ${dir}, d.id ASC`;

  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);
  const { rows } = await pool.query(
    `SELECT d.id, d.slug, d.name, d.headquarters, s.total, s.grade, s.computed_at,
            (SELECT count(*)::int FROM projects p WHERE p.developer_id=d.id AND p.published) AS project_count,
            count(*) OVER() AS total_count
     FROM developers d
     LEFT JOIN nextmillion_scores s ON s.subject_type='developer' AND s.subject_id=d.id AND s.is_current
     WHERE ${where.join(' AND ')} ORDER BY ${orderBy} LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );
  const items = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    path: `/builders/${r.slug}`,
    headquarters: r.headquarters,
    project_count: r.project_count,
    score: r.total === null ? null : { total: r.total, grade: r.grade, as_of: r.computed_at },
    rated: r.total !== null,
  }));
  return { items, total: rows.length ? Number(rows[0].total_count) : 0 };
}

async function profile(slug) {
  const { rows } = await pool.query(`SELECT * FROM developers WHERE slug=$1 AND status='active'`, [slug]);
  const d = rows[0];
  if (!d) throw E.notFound('Builder not found.', 'BUILDER_NOT_FOUND');

  const [score, layerRows, delivery, projects, cfg, rera, deliveryHistory] = await Promise.all([
    pool.query(`SELECT total, grade, computed_at, previous_total, weighting_version FROM nextmillion_scores WHERE subject_type='developer' AND subject_id=$1 AND is_current`, [d.id]),
    pool.query(`SELECT layer, score, as_of FROM current_layer_scores WHERE subject_type='developer' AND subject_id=$1`, [d.id]),
    latestDelivery(d.id),
    pool.query(
      `SELECT p.slug, p.name, p.status, p.rera_status, mm.slug AS mm_slug, mm.name AS mm_name, s.total, s.grade
       FROM projects p JOIN micro_markets mm ON mm.id=p.micro_market_id
       LEFT JOIN nextmillion_scores s ON s.subject_type='project' AND s.subject_id=p.id AND s.is_current
       WHERE p.developer_id=$1 AND p.published ORDER BY s.total DESC NULLS LAST, p.name`,
      [d.id]
    ),
    loadScoringConfig(),
    config.get('rera_portal'),
    pool.query(`SELECT MAX(as_of) AS m FROM developer_delivery_records WHERE developer_id=$1`, [d.id]),
  ]);

  const s = score.rows[0];
  const layers = layerRows.rows;
  const pct = normaliseWeights(cfg.weights);
  const lastUpdated = [s && s.computed_at && s.computed_at.toISOString().slice(0, 10), ...layers.map((l) => l.as_of), deliveryHistory.rows[0].m].filter(Boolean).sort().pop() || null;

  return {
    builder: {
      slug: d.slug,
      name: d.name,
      headquarters: d.headquarters,
      description: d.description,
      // Every fact field carries its source. RERA IDs come from the regulator's portal.
      rera_ids: d.rera_ids.map((id) => ({ id, source: { name: 'Haryana RERA portal', url: rera.url } })),
    },
    score: s
      ? {
          total: s.total,
          grade: s.grade,
          as_of: s.computed_at,
          trend: trend(s.total, s.previous_total),
          provisional_weights: cfg.provisional,
          weighting_version: s.weighting_version,
          // summary only: layer scores and weights, never the underlying evidence text
          layers: LAYERS.filter((l) => layers.some((x) => x.layer === l)).map((l) => ({
            layer: l,
            score: layers.find((x) => x.layer === l).score,
            weight_pct: Math.round(pct[l] * 10) / 10,
          })),
        }
      : null,
    delivery_record: delivery, // null when we have no sourced record; never estimated
    projects: projects.rows.map((p) => ({
      slug: p.slug,
      name: p.name,
      path: `/listings/${p.slug}`,
      status: p.status,
      status_label: listings.STATUS_LABEL[p.status],
      rera_status: p.rera_status,
      micro_market: { slug: p.mm_slug, name: p.mm_name },
      score: p.total === null ? null : { total: p.total, grade: p.grade },
    })),
    last_updated: lastUpdated,
    right_of_reply: {
      path: `/builders/${d.slug}/right-of-reply`,
      api: `/api/builders/${d.slug}/corrections`,
      note: 'Builders and the public can submit a correction with evidence. Accepted changes are noted publicly.',
    },
    full_report: { note: 'Full evidence for every layer is available in the paid report.', path: '/pricing' },
    disclaimer: await listings.getDisclaimer(),
  };
}

function trend(total, previous) {
  if (previous === null || previous === undefined) return { direction: 'new', change: null };
  const change = Math.round((total - previous) * 10) / 10;
  return { direction: change > 0 ? 'up' : change < 0 ? 'down' : 'flat', change };
}

/** Right of reply / correction intake. Goes to the enquiries queue as kind builder_correction. */
async function submitCorrection(slug, { name, email, phone, role, message, evidence_url }) {
  const { rows } = await pool.query(`SELECT id, name FROM developers WHERE slug=$1 AND status='active'`, [slug]);
  const d = rows[0];
  if (!d) throw E.notFound('Builder not found.', 'BUILDER_NOT_FOUND');
  const ins = await pool.query(
    `INSERT INTO enquiries (kind, contact, payload) VALUES ('builder_correction', $1, $2) RETURNING id, created_at`,
    [JSON.stringify({ name, email: email || null, phone: phone || null }), JSON.stringify({ developer_id: d.id, developer_slug: slug, role, message, evidence_url: evidence_url || null })]
  );
  return { id: ins.rows[0].id, received_at: ins.rows[0].created_at, message: 'Thank you. Your correction has been received and will be reviewed against the original source.' };
}

module.exports = { directory, profile, submitCorrection, trend };
