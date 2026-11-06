'use strict';

/**
 * Required configuration for every environment. Inserted only when a key has no active version yet,
 * so re-running never overwrites values approved in the admin console.
 *
 * Items marked PLACEHOLDER are waiting on the founder (spec sections 9, 16, 19) and must be replaced
 * through configService.publish() before launch.
 */

const DISCLAIMER =
  'All appreciation figures are projections based on stated assumptions. They are estimates, not guarantees, and not investment advice. ' +
  "Users should verify every detail independently before investing. Final wording to be approved by the founder's legal reviewer.";

module.exports = {
  // Section 9 recommended default: equal weights, clearly provisional.
  score_weights: {
    version_label: 'provisional-equal-weights',
    provisional: true,
    weights: { builder: 1, price: 1, rera: 1, market: 1, investment: 1, digital: 1 },
  },

  // Section 9 starting values (to be confirmed by the founder). Defined by band minimum.
  grade_bands: {
    bands: [
      { grade: 'A', min: 80, label: 'Strong', meaning: 'Evidence is strong across most layers. Fewer open questions, but still verify before you buy.' },
      { grade: 'B', min: 65, label: 'Good', meaning: 'Solid overall with some areas that deserve a closer look in the full report.' },
      { grade: 'C', min: 50, label: 'Mixed', meaning: 'Real strengths and real concerns. Understand the weak layers before committing.' },
      { grade: 'D', min: 0, label: 'Weak', meaning: 'Significant concerns on the evidence available. Proceed with great care.' },
    ],
  },

  score_layers: {
    layers: [
      { key: 'builder', name: 'Builder', description: 'Track record of the developer: delivery history, delays and disclosed disputes.' },
      { key: 'price', name: 'Price', description: 'How the project price compares with sourced benchmarks for its micro-market.' },
      { key: 'rera', name: 'RERA', description: 'Registration status, approvals, filing timeliness and complaints on the regulator record.' },
      { key: 'market', name: 'Market', description: 'Demand, supply and infrastructure in the micro-market around the project.' },
      { key: 'investment', name: 'Investment', description: 'Fundamentals behind the appreciation range: entry price, location and liquidity.' },
      { key: 'digital', name: 'Digital efforts', description: 'How accurate and transparent the builder\'s public marketing and digital disclosures are.' },
    ],
  },

  // PLACEHOLDER copy until the founder approves the methodology text.
  score_page: {
    title: 'The NextMillion Score',
    intro: 'A single score out of 100 built from six layers of evidence. It shows how well the evidence supports a project or builder. It is not a promise of returns.',
    limits: [
      'The score reflects evidence available on the as-of date and can change when new evidence arrives.',
      'It is only as good as its sources. Every fact is tied to a source and a date.',
      'It does not predict returns. Appreciation is shown separately as a range with its assumptions.',
      'No payment, advertising or developer relationship is an input to any score.',
    ],
    update_frequency: 'Scores are recomputed whenever evidence or approved weightings change, and reviewed at least every quarter.',
    worked_example: {
      description: 'An illustrative example with made-up numbers, not a real project.',
      layers: { builder: 72, price: 65, rera: 90, market: 70, investment: 60, digital: 80 },
    },
  },

  prices: {
    currency: 'INR',
    lite_first_paise: 0,
    lite_extra_paise: 49900, // PLACEHOLDER: founder to set
    full_paise: 199900, // PLACEHOLDER: founder to set
    note: 'Prices include applicable taxes. GST invoice format to be confirmed with the accountant.',
  },

  request_rules: {
    otp_ttl_seconds: 300,
    otp_max_attempts: 5,
    otp_resend_cooldown_seconds: 60,
    otp_max_sends_per_window: 5,
    otp_window_minutes: 60,
    duplicate_window_hours: 72,
    max_requests_per_phone_per_day: 5,
  },

  turnaround: { text: 'within 3 working days', provisional: true }, // PLACEHOLDER: founder to set

  disclaimer: { text: DISCLAIMER, pending_legal_review: true },

  rera_portal: { url: 'https://haryanarera.gov.in/' },

  budget_bands: {
    bands: [
      { key: 'under-1cr', label: 'Under ₹1 crore', min_inr: 0, max_inr: 10000000 },
      { key: '1-2cr', label: '₹1 to 2 crore', min_inr: 10000000, max_inr: 20000000 },
      { key: '2-4cr', label: '₹2 to 4 crore', min_inr: 20000000, max_inr: 40000000 },
      { key: '4cr-plus', label: '₹4 crore and above', min_inr: 40000000, max_inr: null },
    ],
  },

  report_tiers: {
    tiers: [
      { key: 'lite', name: 'Report Lite', price_key: 'lite_first', features: ['Builder Report Card summary', 'NextMillion Score and grade', 'Appreciation range with assumptions', 'First one free per verified number'] },
      { key: 'full', name: 'Full report', price_key: 'full', features: ['Everything in Report Lite', 'Evidence and sources for every layer', 'Detailed risk analysis', 'PDF delivered on WhatsApp'] },
    ],
  },

  tools: {
    tools: [
      { slug: 'compare', title: 'Compare projects', description: 'Put two to four projects side by side on score, price, RERA and projected range.', path: '/tools/compare', available: true },
      { slug: 'appreciation-calculator', title: 'Appreciation calculator', description: 'Test your own growth assumptions on an investment amount and holding period.', path: '/tools/appreciation-calculator', available: true },
    ],
  },

  // PLACEHOLDER copy: replace with founder-approved text via the admin console.
  home_content: {
    featured_count: 3,
    leaderboard_teaser_count: 5,
    pulse_items: 12,
    hero: {
      headline: 'Know before you buy',
      subheadline: 'Independent real estate intelligence for Gurgaon. We look beyond the sales pitch.',
      primary_cta: { label: 'Get free report', path: '/request-report' },
      secondary_cta: { label: 'See how we score', path: '/score' },
    },
    taglines: ['We look beyond the sales pitch', 'Real Estate Intelligence for your next million', 'Know before you buy'],
    primary_cta: { label: 'Get free report' },
    signature_series: { title: 'Signature Series', summary: 'In-depth studies of Gurgaon micro-markets and builders. Content to be supplied by the founder.', path: '/magazine' },
    independence_summary: { title: 'Independent by design', summary: 'No paid listings, no commissions. Ratings change only when evidence changes.', path: '/independence-policy' },
    final_cta: { headline: 'Ready to know before you buy?', label: 'Get free report', path: '/request-report' },
  },

  sample_report: {
    title: 'NextMillion Sample Builder Report Card',
    description: 'A complete, fully sourced demonstration evaluation of a representative Gurgaon luxury residential project across all six intelligence layers.',
    version: '1.0',
    published_at: '2026-10-27T00:00:00.000Z',
    project: {
      name: 'Alpha Horizon Towers',
      developer: 'Alpha Infrastructure Developers',
      micro_market: 'Dwarka Expressway, Gurgaon',
      rera_number: 'HRERA-PKL-GGM-1234-2024',
    },
    scores: {
      total: 84.5,
      grade: 'A',
      layers: {
        builder: 88,
        price: 80,
        rera: 92,
        market: 78,
        investment: 76,
        digital: 85,
      },
    },
    projected_appreciation: {
      conservative_annual_pct: 6.5,
      base_annual_pct: 9.2,
      optimistic_annual_pct: 12.8,
      horizon_years: 5,
    },
    download: {
      path: '/api/sample-report/download',
      format: 'PDF',
    },
  },
};
