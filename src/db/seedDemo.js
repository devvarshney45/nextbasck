'use strict';

/**
 * DEMO DATA ONLY. Every developer, project, price and score below is invented so the API can be
 * developed and tested end to end. Names are deliberately fictional and every source is labelled
 * "DEMO DATA". The seed command refuses to run in production.
 */

const { pool } = require('./pool');
const scoring = require('../services/scoring');

const today = new Date();
const daysAgo = (n) => new Date(today.getTime() - n * 86400000).toISOString().slice(0, 10);
const yearsFrom = (n) => new Date(Date.UTC(today.getUTCFullYear() + n, 5, 30)).toISOString().slice(0, 10);

const MARKETS = [
  { slug: 'dwarka-expressway', name: 'Dwarka Expressway', summary: 'Demo summary.' },
  { slug: 'golf-course-extension', name: 'Golf Course Extension', summary: 'Demo summary.' },
  { slug: 'sohna-road', name: 'Sohna Road', summary: 'Demo summary.' },
  { slug: 'spr-corridor', name: 'SPR Corridor', summary: 'Demo summary (no sourced price on purpose).' },
];

const DEVELOPERS = [
  { slug: 'demo-alpha-builders', name: 'Demo Alpha Builders', hq: 'Gurgaon, Haryana', rera: ['DEMO-RERA-A1'], layers: [88, 80, 92, 78, 76, 85], delivery: [14, 1, 3] },
  { slug: 'demo-beta-developers', name: 'Demo Beta Developers', hq: 'Gurgaon, Haryana', rera: ['DEMO-RERA-B1'], layers: [70, 66, 80, 72, 68, 64], delivery: [8, 3, 4] },
  { slug: 'demo-gamma-estates', name: 'Demo Gamma Estates', hq: 'Delhi NCR', rera: ['DEMO-RERA-G1'], layers: [52, 58, 60, 55, 50, 49], delivery: [4, 3, 2] },
  { slug: 'demo-delta-homes', name: 'Demo Delta Homes', hq: 'Gurgaon, Haryana', rera: [], layers: [40, 44, 38, 50, 42, 35], delivery: [2, 4, 1] },
  { slug: 'demo-epsilon-realty', name: 'Demo Epsilon Realty', hq: 'Gurgaon, Haryana', rera: ['DEMO-RERA-E1'], layers: null, delivery: null }, // unrated builder
];

// [slug, name, developer, market, status, rera_status, layers, [cons, base, opt], price/sqft, budget lakh range, possession offset years]
const PROJECTS = [
  ['demo-alpha-towers', 'Demo Alpha Towers', 'demo-alpha-builders', 'dwarka-expressway', 'under_construction', 'registered', [85, 78, 90, 80, 82, 84], [6, 9, 12], 11200, [1.2, 2.1], 2],
  ['demo-alpha-greens', 'Demo Alpha Greens', 'demo-alpha-builders', 'golf-course-extension', 'ready', 'registered', [86, 70, 92, 76, 70, 82], [4, 6, 8], 21500, [3.5, 6.0], -1],
  ['demo-beta-heights', 'Demo Beta Heights', 'demo-beta-developers', 'dwarka-expressway', 'under_construction', 'registered', [68, 72, 82, 74, 75, 66], [7, 10, 13], 10400, [0.9, 1.6], 3],
  ['demo-beta-square', 'Demo Beta Square', 'demo-beta-developers', 'sohna-road', 'under_construction', 'registered', [64, 60, 78, 66, 62, 60], [5, 8, 11], 9300, [0.8, 1.4], 2],
  ['demo-gamma-residency', 'Demo Gamma Residency', 'demo-gamma-estates', 'sohna-road', 'under_construction', 'pending', [48, 55, 52, 58, 56, 47], [5, 9, 14], 8800, [0.7, 1.2], -1],
  ['demo-gamma-park', 'Demo Gamma Park', 'demo-gamma-estates', 'golf-course-extension', 'ready', 'registered', [54, 50, 66, 52, 48, 50], [3, 5, 7], 19800, [3.0, 5.0], -2],
  ['demo-delta-vista', 'Demo Delta Vista', 'demo-delta-homes', 'dwarka-expressway', 'under_construction', 'lapsed', [38, 46, 30, 52, 44, 33], [4, 10, 16], 9900, [0.9, 1.5], -1],
  ['demo-alpha-one', 'Demo Alpha One', 'demo-alpha-builders', 'sohna-road', 'under_construction', 'registered', [84, 80, 90, 74, 66, 83], [6, 9, 12], 10100, [1.0, 1.8], 3], // same base as alpha-towers: exercises the tie-break
];

async function seedDemo() {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');

    const src = async (name, type, freshDays) =>
      (await c.query(`INSERT INTO data_sources (name, type, url, terms_note, refresh_schedule, freshness_days, last_success) VALUES ($1,$2,'https://example.com/demo-source','Demo data. Not real.','manual',$3,now()) RETURNING id`, [name, type, freshDays])).rows[0].id;
    const srcPrice = await src('DEMO DATA: price feed (not real)', 'manual', 30);
    const srcRera = await src('DEMO DATA: RERA filings (not real)', 'regulator', 90);

    const mm = {};
    for (const m of MARKETS) mm[m.slug] = (await c.query('INSERT INTO micro_markets (name, slug, summary) VALUES ($1,$2,$3) RETURNING id', [m.name, m.slug, m.summary])).rows[0].id;

    // Pricing Pulse: two points per sourced market (one fresh market, one stale on purpose). SPR has none.
    const mp = async (slug, price, as_of) => c.query('INSERT INTO price_points (micro_market_id, price_per_sqft, source_id, as_of) VALUES ($1,$2,$3,$4)', [mm[slug], price, srcPrice, as_of]);
    await mp('dwarka-expressway', 10500, daysAgo(40));
    await mp('dwarka-expressway', 10800, daysAgo(3));
    await mp('golf-course-extension', 20400, daysAgo(35));
    await mp('golf-course-extension', 20900, daysAgo(4));
    await mp('sohna-road', 9000, daysAgo(120));
    await mp('sohna-road', 9100, daysAgo(100)); // older than the 30 day window -> stale

    const devId = {};
    for (const d of DEVELOPERS) {
      devId[d.slug] = (await c.query(`INSERT INTO developers (name, slug, rera_ids, headquarters, description) VALUES ($1,$2,$3,$4,'Demo builder. Fictional.') RETURNING id`, [d.name, d.slug, d.rera, d.hq])).rows[0].id;
      if (d.delivery) await c.query('INSERT INTO developer_delivery_records (developer_id, delivered, delayed, ongoing, source_id, as_of) VALUES ($1,$2,$3,$4,$5,$6)', [devId[d.slug], ...d.delivery, srcRera, daysAgo(20)]);
      if (d.layers) await insertLayers(c, 'developer', devId[d.slug], d.layers, 1);
    }

    for (const [slug, name, dev, market, status, reraStatus, layers, [cons, base, opt], price, [bmin, bmax], possession] of PROJECTS) {
      const id = (
        await c.query(
          `INSERT INTO projects (developer_id, micro_market_id, name, slug, rera_number, rera_status, rera_verified_at, status, launch_date, promised_possession_date, unit_types, budget_min_inr, budget_max_inr, published)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,true) RETURNING id`,
          [devId[dev], mm[market], name, slug, `DEMO-${slug}`, reraStatus, reraStatus === 'registered' ? daysAgo(15) : null, status, yearsFrom(-3), yearsFrom(possession), ['2 BHK', '3 BHK'], Math.round(bmin * 1e5), Math.round(bmax * 1e5)]
        )
      ).rows[0].id;
      await insertLayers(c, 'project', id, layers, 1);
      await c.query('INSERT INTO price_points (project_id, price_per_sqft, source_id, as_of) VALUES ($1,$2,$3,$4)', [id, price, srcPrice, daysAgo(10)]);
      await c.query(
        `INSERT INTO projections (project_id, conservative, base, optimistic, assumptions, horizon_years, model_version, as_of)
         VALUES ($1,$2,$3,$4,$5,5,'demo-model-1',$6)`,
        [id, cons, base, opt, 'DEMO assumptions: steady demand, announced infrastructure delivered on schedule, no major supply shock.', daysAgo(10)]
      );
      await c.query(`INSERT INTO evidence_items (subject_type, subject_id, layer, fact, source_id, source_url, date, verified_by) VALUES ('project',$1,'rera','Demo fact for the paid report.',$2,'https://example.com/demo-source',$3,'demo analyst')`, [id, srcRera, daysAgo(15)]);
    }

    // CMS Pages (PRD 6.16)
    const pages = [
      { slug: 'methodology', title: 'NextMillion Methodology', excerpt: 'How we evaluate builders and projects across six evidence layers.', body: 'The NextMillion Score synthesises six layers of evidence into a 100-point index. Every fact is verified against official records.' },
      { slug: 'independence-policy', title: 'Independence Policy', excerpt: 'Our strict wall between developer commercial services and independent ratings.', body: 'NextMillion accepts no paid listings, commissions or ranking overrides. Ratings change only when evidence changes.' },
      { slug: 'about', title: 'About NextMillion Realty', excerpt: 'Real estate intelligence for your next million in Gurgaon.', body: 'NextMillion is an independent real estate intelligence platform built for homebuyers, NRIs, and serious real estate investors in Gurgaon.' },
      { slug: 'developers', title: 'Marketing Efforts Audit for Developers', excerpt: 'Objective marketing and disclosure audits for developers, strictly walled off from ratings.', body: 'Our developer audit program examines disclosure accuracy and public marketing compliance. It has zero influence on project scores.' },
      { slug: 'privacy', title: 'Privacy Policy', excerpt: 'How NextMillion collects, protects and handles your data.', body: 'We collect phone numbers and optional contact details solely to deliver report cards and account services. We never sell your personal data.' },
      { slug: 'terms', title: 'Terms of Service', excerpt: 'Terms governing the use of NextMillion Realty tools, reports and intelligence.', body: 'All appreciation figures and score analyses are independent estimates for informational purposes and do not constitute investment advice.' },
      { slug: 'disclaimer', title: 'Investment Disclaimer', excerpt: 'Standard disclaimer regarding projections, estimates and investment risks.', body: 'All appreciation figures are projections based on stated assumptions. They are estimates, not guarantees, and not investment advice. Users should verify every detail independently.' },
    ];

    for (const p of pages) {
      await c.query(
        `INSERT INTO articles (slug, type, title, excerpt, body, access_level, status, published_at)
         VALUES ($1, 'page', $2, $3, $4, 'free', 'published', now())
         ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body`,
        [p.slug, p.title, p.excerpt, p.body]
      );
    }

    // Magazine issues and sample articles (PRD 6.12)
    const issueRes = await c.query(
      `INSERT INTO magazine_issues (slug, title, summary, cover_image_url, contents, access_level, is_published, published_at)
       VALUES ('gurgaon-q4-2026', 'NextMillion Quarterly - Q4 2026', 'The Gurgaon Infrastructure & Appreciation Outlook: Dwarka Expressway vs SPR.', 'https://nextmillion.test/images/mag_q4_2026.jpg', '["Dwarka Expressway Corridor Analysis", "Builder Delivery Scorecard 2026", "The True Cost of Delays"]'::jsonb, 'free', true, now())
       ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title RETURNING id`
    );
    const issueId = issueRes.rows[0].id;

    await c.query(
      `INSERT INTO articles (issue_id, slug, type, topic, title, excerpt, body, access_level, status, published_at)
       VALUES ($1, 'dwarka-expressway-deep-dive', 'magazine', 'infrastructure', 'Dwarka Expressway: The Infrastructure Deep Dive', 'Examining real occupancy vs speculative supply.', 'Comprehensive corridor analysis with sourced price histories.', 'free', 'published', now())
       ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title`,
      [issueId]
    );

    // Ask the Founder Q&A (PRD 6.13)
    const answerArticle = (await c.query(
      `INSERT INTO articles (slug, type, topic, title, excerpt, body, access_level, status, published_at)
       VALUES ('founder-answer-nri-investment', 'founder_answer', 'nri', 'Should NRIs invest in Dwarka Expressway pre-launches?', 'Our founder breaks down pre-launch risks vs ready inventory.', 'When evaluating pre-launches, RERA approval is the minimum baseline. Never accept builder allotment letters without verified escrow registrations.', 'free', 'published', now())
       ON CONFLICT (slug) DO UPDATE SET title = EXCLUDED.title RETURNING id`
    )).rows[0].id;

    await c.query(
      `INSERT INTO founder_questions (name, email, topic, question, consent_publish, status, answer_article_id)
       VALUES ('Rahul Sharma', 'rahul@example.com', 'nri', 'As an NRI in Singapore, is Dwarka Expressway still a good investment?', true, 'answered', $1)`,
      [answerArticle]
    );

    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
  return scoring.recomputeAll({ actor: 'seed' });
}

async function insertLayers(c, type, id, scores, version) {
  const layers = ['builder', 'price', 'rera', 'market', 'investment', 'digital'];
  for (let i = 0; i < layers.length; i += 1) {
    await c.query(
      `INSERT INTO layer_scores (subject_type, subject_id, layer, score, evidence_summary, version, as_of, published_at) VALUES ($1,$2,$3,$4,'Demo evidence summary.',$5,$6, now())`,
      [type, id, layers[i], scores[i], version, daysAgo(10)]
    );
  }
}

module.exports = { seedDemo };
