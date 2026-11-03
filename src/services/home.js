'use strict';

/**
 * Home page payload (spec 6.1). Acceptance: all content comes from the database or CMS config,
 * no hardcoded figures. Featured listings and the leaderboard teaser are live queries.
 */

const config = require('./configService');
const listings = require('./listings');
const leaderboard = require('./leaderboard');
const pricing = require('./pricing');
const { toolsList } = require('./tools');

async function build() {
  const [content, layers, prices, tiers, turnaround, disclaimer] = await Promise.all([
    config.get('home_content'),
    config.get('score_layers'),
    config.get('prices'),
    config.get('report_tiers'),
    config.get('turnaround'),
    listings.getDisclaimer(),
  ]);
  const [pulse, featured, board, tools] = await Promise.all([
    pricing.pricingPulse({ limit: content.pulse_items || 12 }),
    listings.top(content.featured_count || 3),
    leaderboard.list({ sort: 'score', order: 'desc', page: 1, page_size: content.leaderboard_teaser_count || 5 }),
    toolsList(),
  ]);

  const priceFor = { lite_first: prices.lite_first_paise, lite_extra: prices.lite_extra_paise, full: prices.full_paise };

  return {
    hero: content.hero,
    taglines: content.taglines,
    pricing_pulse: pulse,
    six_layers: layers.layers.map((l) => ({ key: l.key, name: l.name, description: l.description })),
    featured_listings: { items: featured, see_all_path: '/listings', ranking_rule: listings.RANKING_RULE },
    leaderboard_teaser: { rows: board.rows, see_all_path: '/leaderboard' },
    tools_teaser: tools.filter((t) => t.available).slice(0, 4),
    signature_series: content.signature_series,
    independence_summary: content.independence_summary,
    report_comparison: {
      currency: prices.currency,
      tiers: tiers.tiers.map((t) => ({ key: t.key, name: t.name, features: t.features, price_paise: priceFor[t.price_key] ?? null })),
      sample_report_path: '/sample-report',
      turnaround: turnaround.text,
    },
    primary_cta: { label: content.primary_cta.label, path: '/request-report' }, // one click to the request form
    final_cta: content.final_cta,
    disclaimer,
  };
}

module.exports = { build };
