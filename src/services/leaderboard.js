'use strict';

/** Public leaderboard (spec 6.7): builders by NextMillion Score, with trend since last update. */

const { pool } = require('../db/pool');
const { trend } = require('./builders');

const SORTS = {
  score: (dir) => `s.total ${dir}, d.name ASC`,
  trend: (dir) => `(s.total - s.previous_total) ${dir} NULLS LAST, s.total DESC, d.name ASC`,
  name: (dir) => `d.name ${dir}`,
  updated: (dir) => `s.computed_at ${dir}, d.name ASC`,
};

async function list({ grade = [], micro_market = [], sort = 'score', order = 'desc', page = 1, page_size = 25 }) {
  const params = [];
  const add = (v) => params.push(v) && `$${params.length}`;
  const where = [`d.status = 'active'`];
  if (grade.length) where.push(`s.grade = ANY(${add(grade.map((g) => g.toUpperCase()))})`);
  if (micro_market.length)
    where.push(`EXISTS (SELECT 1 FROM projects p JOIN micro_markets m ON m.id=p.micro_market_id WHERE p.developer_id=d.id AND p.published AND m.slug = ANY(${add(micro_market)}))`);
  const dir = order === 'asc' ? 'ASC' : 'DESC';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  // rank is always by score within the filtered set, whatever column the table is sorted by
  const { rows } = await pool.query(
    `SELECT d.slug, d.name, s.total, s.grade, s.previous_total, s.computed_at,
            RANK() OVER (ORDER BY s.total DESC) AS rank,
            count(*) OVER() AS total_count
     FROM developers d
     JOIN nextmillion_scores s ON s.subject_type='developer' AND s.subject_id=d.id AND s.is_current
     WHERE ${where.join(' AND ')}
     ORDER BY ${SORTS[sort](dir)}
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );
  // NOTE: RANK() is evaluated before LIMIT/OFFSET, so paging never changes a row's rank.
  return {
    total: rows.length ? Number(rows[0].total_count) : 0,
    rows: rows.map((r) => ({
      rank: Number(r.rank),
      builder: { slug: r.slug, name: r.name, path: `/builders/${r.slug}` },
      grade: r.grade,
      score: r.total,
      trend: trend(r.total, r.previous_total),
      last_updated: r.computed_at,
    })),
  };
}

module.exports = { list, SORTS };
