'use strict';

const { pool } = require('../db/pool');
const { E } = require('../lib/errors');
const config = require('./configService');

async function markets() {
  const { rows } = await pool.query(
    `SELECT mm.id, mm.name, mm.slug, mm.summary,
      latest.price_per_sqft, latest.as_of, latest.source_name, latest.source_url,
      latest.stale
     FROM micro_markets mm
     LEFT JOIN LATERAL (
       SELECT pp.price_per_sqft, pp.as_of, ds.name AS source_name, ds.url AS source_url,
         (pp.as_of < CURRENT_DATE - make_interval(days => COALESCE(pp.freshness_days, ds.freshness_days))) AS stale
       FROM price_points pp JOIN data_sources ds ON ds.id=pp.source_id
       WHERE pp.micro_market_id=mm.id ORDER BY pp.as_of DESC, pp.created_at DESC LIMIT 1
     ) latest ON true
     ORDER BY mm.name`);
  return rows;
}

async function marketBySlug(slug) {
  const { rows } = await pool.query('SELECT id,name,slug,summary,geography,supply_notes,infrastructure_notes FROM micro_markets WHERE slug=$1', [slug]);
  const market = rows[0];
  if (!market) throw E.notFound('Micro-market not found.', 'MARKET_NOT_FOUND');
  const [history, projects] = await Promise.all([
    pool.query(`SELECT pp.price_per_sqft,pp.as_of,ds.name AS source_name,ds.url AS source_url,
      (pp.as_of < CURRENT_DATE - make_interval(days => COALESCE(pp.freshness_days,ds.freshness_days))) AS stale
      FROM price_points pp JOIN data_sources ds ON ds.id=pp.source_id
      WHERE pp.micro_market_id=$1 ORDER BY pp.as_of ASC`, [market.id]),
    pool.query(`SELECT p.slug,p.name,p.status,d.name AS developer FROM projects p JOIN developers d ON d.id=p.developer_id
      WHERE p.micro_market_id=$1 AND p.published AND d.status='active' ORDER BY p.name`, [market.id]),
  ]);
  return { market, price_history: history.rows, projects: projects.rows };
}

async function issues({ page = 1, page_size = 12 }) {
  const offset = (page - 1) * page_size;
  const [data, count] = await Promise.all([
    pool.query(`SELECT slug,title,summary,cover_image_url,contents,access_level,published_at
      FROM magazine_issues WHERE is_published ORDER BY published_at DESC LIMIT $1 OFFSET $2`, [page_size, offset]),
    pool.query('SELECT count(*)::int AS total FROM magazine_issues WHERE is_published'),
  ]);
  return { items: data.rows, total: count.rows[0].total };
}

async function issueBySlug(slug) {
  const { rows } = await pool.query(`SELECT slug,title,summary,cover_image_url,contents,access_level,published_at
    FROM magazine_issues WHERE slug=$1 AND is_published`, [slug]);
  if (!rows[0]) throw E.notFound('Magazine issue not found.', 'ISSUE_NOT_FOUND');
  const articles = await pool.query(`SELECT slug,title,excerpt,access_level,published_at FROM articles
    WHERE issue_id=(SELECT id FROM magazine_issues WHERE slug=$1) AND type='magazine' AND status='published'
    ORDER BY published_at`, [slug]);
  if (rows[0].access_level === 'premium') return { ...rows[0], contents: [], locked: true, articles: articles.rows };
  return { ...rows[0], articles: articles.rows };
}

async function articleBySlug(slug) {
  const { rows } = await pool.query(`SELECT slug,type,topic,title,excerpt,body,access_level,published_at
    FROM articles WHERE slug=$1 AND status='published'
      AND (type <> 'magazine' OR issue_id IS NULL OR EXISTS (SELECT 1 FROM magazine_issues mi WHERE mi.id=articles.issue_id AND mi.is_published))`, [slug]);
  if (!rows[0]) throw E.notFound('Article not found.', 'ARTICLE_NOT_FOUND');
  if (rows[0].access_level === 'premium') return { slug: rows[0].slug, type: rows[0].type, topic: rows[0].topic, title: rows[0].title, excerpt: rows[0].excerpt, access_level: 'premium', locked: true, published_at: rows[0].published_at };
  return rows[0];
}

async function founderAnswers({ topic, q, page = 1, page_size = 12 }) {
  const values = [];
  const where = ["a.type='founder_answer'", "a.status='published'", 'fq.status=\'answered\'', 'fq.consent_publish=true'];
  if (topic) { values.push(topic); where.push(`fq.topic=$${values.length}`); }
  if (q) { values.push(`%${q.replace(/[\\%_]/g, '\\$&')}%`); where.push(`(a.title ILIKE $${values.length} OR a.body ILIKE $${values.length})`); }
  values.push(page_size, (page - 1) * page_size);
  const { rows } = await pool.query(`SELECT a.slug,a.title,a.excerpt,a.published_at,fq.topic
    FROM founder_questions fq JOIN articles a ON a.id=fq.answer_article_id
    WHERE ${where.join(' AND ')} ORDER BY a.published_at DESC LIMIT $${values.length - 1} OFFSET $${values.length}`, values);
  return { items: rows };
}

async function publicPage(slug) {
  const { rows } = await pool.query(`SELECT slug,title,excerpt,body,published_at FROM articles
    WHERE slug=$1 AND type='page' AND status='published'`, [slug]);
  if (!rows[0]) throw E.notFound('Page content is not published yet.', 'PAGE_NOT_PUBLISHED');
  return rows[0];
}

async function pricing() {
  try { return await config.get('prices'); }
  catch (err) {
    if (err && err.code === 'CONFIG_MISSING') return { configured: false, message: 'Pricing has not yet been configured.' };
    throw err;
  }
}

module.exports = { markets, marketBySlug, issues, issueBySlug, articleBySlug, founderAnswers, publicPage, pricing };
