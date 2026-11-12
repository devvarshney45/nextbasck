'use strict';

const { pool } = require('../db/pool');

/**
 * Searchable record of every sensitive admin and system action (PRD 12 Module 11).
 */
async function searchAuditLogs({
  actor,
  action,
  entity,
  date_from,
  date_to,
  page = 1,
  page_size = 20,
}) {
  const where = [];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (actor) {
    where.push(`actor ILIKE ${add(`%${actor}%`)}`);
  }
  if (action) {
    where.push(`action ILIKE ${add(`%${action}%`)}`);
  }
  if (entity) {
    where.push(`entity ILIKE ${add(`%${entity}%`)}`);
  }
  if (date_from) {
    where.push(`at >= ${add(new Date(date_from))}`);
  }
  if (date_to) {
    where.push(`at <= ${add(new Date(date_to))}`);
  }

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT id, actor, action, entity, before, after, at,
            count(*) OVER() AS total_count
     FROM audit_log
     ${whereClause}
     ORDER BY at DESC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

module.exports = {
  searchAuditLogs,
};
