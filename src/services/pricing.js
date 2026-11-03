'use strict';

/**
 * Pricing Pulse (spec 5.1). Only sourced values with an as-of date are ever returned.
 * A micro-market with no sourced price is left out: we never show an empty or invented number.
 * Stale values (older than the source's freshness window) are returned with stale: true.
 */

const { pool } = require('../db/pool');

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

async function pricingPulse({ limit = 20 } = {}) {
  const { rows } = await pool.query(
    `WITH ranked AS (
       SELECT pp.*, row_number() OVER (PARTITION BY pp.micro_market_id ORDER BY pp.as_of DESC, pp.created_at DESC) AS rn
       FROM price_points pp WHERE pp.micro_market_id IS NOT NULL
     )
     SELECT mm.slug, mm.name, cur.price_per_sqft, prev.price_per_sqft AS prev_price, cur.as_of, prev.as_of AS prev_as_of,
            ds.id AS source_id, ds.name AS source_name, ds.url AS source_url,
            ((cur.as_of + COALESCE(cur.freshness_days, ds.freshness_days)) < CURRENT_DATE) AS stale
     FROM micro_markets mm
     JOIN ranked cur ON cur.micro_market_id = mm.id AND cur.rn = 1
     LEFT JOIN ranked prev ON prev.micro_market_id = mm.id AND prev.rn = 2
     JOIN data_sources ds ON ds.id = cur.source_id
     ORDER BY mm.name
     LIMIT $1`,
    [limit]
  );
  const items = rows.map((r) => ({
    micro_market: { slug: r.slug, name: r.name, path: `/markets/${r.slug}` },
    price_per_sqft: r.price_per_sqft,
    // null when there is no earlier sourced point to compare against; never guessed
    change_pct: r.prev_price ? round2(((r.price_per_sqft - r.prev_price) / r.prev_price) * 100) : null,
    change_since: r.prev_as_of || null,
    as_of: r.as_of,
    stale: r.stale,
    source: { id: r.source_id, name: r.source_name, url: r.source_url },
  }));
  const latest = items.reduce((m, i) => (!m || i.as_of > m ? i.as_of : m), null);
  return { items, latest_as_of: latest, sources_path: '/api/data-sources', any_stale: items.some((i) => i.stale) };
}

async function listDataSources() {
  const { rows } = await pool.query(
    `SELECT id, name, type, url, terms_note, refresh_schedule, freshness_days, last_success FROM data_sources ORDER BY name`
  );
  return rows;
}

/** Latest price point for a project or micro-market, with source and staleness. */
async function latestPrice({ projectId, microMarketId }, client = pool) {
  const col = projectId ? 'project_id' : 'micro_market_id';
  const { rows } = await client.query(
    `SELECT pp.price_per_sqft, pp.as_of, ds.id AS source_id, ds.name AS source_name, ds.url AS source_url,
            ((pp.as_of + COALESCE(pp.freshness_days, ds.freshness_days)) < CURRENT_DATE) AS stale
     FROM price_points pp JOIN data_sources ds ON ds.id = pp.source_id
     WHERE pp.${col} = $1 ORDER BY pp.as_of DESC, pp.created_at DESC LIMIT 1`,
    [projectId || microMarketId]
  );
  const r = rows[0];
  if (!r) return null;
  return { price_per_sqft: r.price_per_sqft, as_of: r.as_of, stale: r.stale, source: { id: r.source_id, name: r.source_name, url: r.source_url } };
}

module.exports = { pricingPulse, listDataSources, latestPrice };
