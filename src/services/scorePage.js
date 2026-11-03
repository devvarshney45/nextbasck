'use strict';

/**
 * NextMillion Score page (spec 6.6). Everything is read from versioned configuration, so a change
 * approved in the admin console shows up here with its version number. The worked example is
 * computed live by the real engine, so the page can never disagree with how scores are made.
 */

const config = require('./configService');
const scoring = require('./scoring');
const listings = require('./listings');

const { LAYERS } = config;

async function build() {
  const [cfg, content, layerCopy, disclaimer] = await Promise.all([
    scoring.loadScoringConfig(),
    config.get('score_page'),
    config.get('score_layers'),
    listings.getDisclaimer(),
  ]);
  const pct = scoring.normaliseWeights(cfg.weights);
  const copy = Object.fromEntries(layerCopy.layers.map((l) => [l.key, l]));

  const ex = content.worked_example;
  const exResult = scoring.computeScore(ex.layers, cfg.weights, cfg.bands);

  return {
    title: content.title,
    intro: content.intro,
    out_of: 100,
    layers: LAYERS.map((k) => ({
      key: k,
      name: copy[k].name,
      description: copy[k].description,
      weight_pct: Math.round(pct[k] * 100) / 100,
    })),
    weighting: {
      label: cfg.weightsLabel,
      version: cfg.weightsVersion,
      provisional: cfg.provisional,
      provisional_note: cfg.provisional ? 'Weightings are provisional until the methodology is approved.' : null,
    },
    grade_bands: { version: cfg.bandsVersion, bands: scoring.describeBands(cfg.bands) },
    limits: content.limits,
    update_frequency: content.update_frequency,
    ranking_rule: listings.RANKING_RULE,
    worked_example: {
      description: ex.description,
      layers: LAYERS.map((k) => ({
        key: k,
        name: copy[k].name,
        score: ex.layers[k],
        weight_pct: Math.round(pct[k] * 100) / 100,
        contribution: exResult.contributions[k],
      })),
      total: exResult.total,
      grade: exResult.grade,
      is_real_project: false,
    },
    methodology_path: '/methodology',
    disclaimer,
  };
}

module.exports = { build };
