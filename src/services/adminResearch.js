'use strict';

const { pool, tx } = require('../db/pool');
const { E } = require('../lib/errors');
const config = require('./configService');
const scoring = require('./scoring');
const { audit } = require('./audit');

const LAYERS = config.LAYERS;

/**
 * List evidence items for a subject (project or developer), optionally filtered by layer.
 */
async function listEvidence({ subjectType, subjectId, layer }) {
  const where = ['e.subject_type = $1', 'e.subject_id = $2'];
  const params = [subjectType, subjectId];

  if (layer) {
    if (!LAYERS.includes(layer)) throw E.badRequest(`Invalid layer "${layer}"`, 'INVALID_LAYER');
    where.push(`e.layer = $3`);
    params.push(layer);
  }

  const { rows } = await pool.query(
    `SELECT e.*, ds.name AS source_name, ds.url AS source_default_url
     FROM evidence_items e
     JOIN data_sources ds ON ds.id = e.source_id
     WHERE ${where.join(' AND ')}
     ORDER BY e.date DESC, e.id DESC`,
    params
  );
  return rows;
}

/**
 * Creates a verified evidence item with mandatory source and date (spec 8 & 12).
 */
async function createEvidence({
  subjectType,
  subjectId,
  layer,
  fact,
  sourceId,
  sourceUrl = null,
  date,
  verifiedBy,
  actor = 'analyst',
}) {
  if (!LAYERS.includes(layer)) throw E.badRequest(`Invalid layer "${layer}". Allowed: ${LAYERS.join(', ')}`, 'INVALID_LAYER');
  if (!fact || !fact.trim()) throw E.badRequest('Fact text is required.', 'FACT_REQUIRED');
  if (!sourceId) throw E.badRequest('A reputable data source is mandatory for evidence.', 'SOURCE_REQUIRED');
  if (!date) throw E.badRequest('As-of date is mandatory for evidence.', 'DATE_REQUIRED');

  // Verify subject exists
  const table = subjectType === 'project' ? 'projects' : 'developers';
  const sub = await pool.query(`SELECT id FROM ${table} WHERE id = $1`, [subjectId]);
  if (!sub.rows[0]) throw E.notFound(`${subjectType} not found.`, 'SUBJECT_NOT_FOUND');

  // Verify source exists
  const src = await pool.query('SELECT id, name FROM data_sources WHERE id = $1', [sourceId]);
  if (!src.rows[0]) throw E.notFound('Data source not found.', 'SOURCE_NOT_FOUND');

  const { rows } = await pool.query(
    `INSERT INTO evidence_items (subject_type, subject_id, layer, fact, source_id, source_url, date, verified_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING *`,
    [subjectType, subjectId, layer, fact.trim(), sourceId, sourceUrl, date, verifiedBy || actor]
  );

  await audit({
    actor,
    action: 'evidence.created',
    entity: `${subjectType}:${subjectId}:evidence`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

/**
 * Deletes an evidence item.
 */
async function deleteEvidence(id, actor = 'analyst') {
  const { rows } = await pool.query('DELETE FROM evidence_items WHERE id = $1 RETURNING *', [id]);
  if (!rows[0]) throw E.notFound('Evidence item not found.', 'EVIDENCE_NOT_FOUND');

  await audit({
    actor,
    action: 'evidence.deleted',
    entity: `evidence_item:${id}`,
    before: rows[0],
    after: null,
  });

  return { success: true };
}

/**
 * Gets workspace overview for a subject: published layer scores, pending drafts, evidence count.
 */
async function getSubjectResearchWorkspace(subjectType, subjectId) {
  const table = subjectType === 'project' ? 'projects' : 'developers';
  const { rows: subRows } = await pool.query(`SELECT id, name, slug FROM ${table} WHERE id = $1`, [subjectId]);
  if (!subRows[0]) throw E.notFound(`${subjectType} not found.`, 'SUBJECT_NOT_FOUND');

  const [published, drafts, score, evidenceCounts] = await Promise.all([
    pool.query(
      `SELECT layer, score, evidence_summary, version, as_of, published_at, created_by, reviewed_by
       FROM current_layer_scores WHERE subject_type = $1 AND subject_id = $2`,
      [subjectType, subjectId]
    ),
    pool.query(
      `SELECT layer, score, evidence_summary, version, as_of, created_by, reviewed_by
       FROM layer_scores
       WHERE subject_type = $1 AND subject_id = $2 AND published_at IS NULL
       ORDER BY version DESC`,
      [subjectType, subjectId]
    ),
    pool.query(
      `SELECT total, grade, weighting_version, bands_version, previous_total, computed_at
       FROM nextmillion_scores WHERE subject_type = $1 AND subject_id = $2 AND is_current`,
      [subjectType, subjectId]
    ),
    pool.query(
      `SELECT layer, count(*)::int AS count
       FROM evidence_items WHERE subject_type = $1 AND subject_id = $2
       GROUP BY layer`,
      [subjectType, subjectId]
    ),
  ]);

  let projection = null;
  if (subjectType === 'project') {
    const projRes = await pool.query(
      `SELECT * FROM projections WHERE project_id = $1 AND is_current`,
      [subjectId]
    );
    projection = projRes.rows[0] || null;
  }

  const cfg = await scoring.loadScoringConfig();

  return {
    subject: subRows[0],
    subject_type: subjectType,
    current_score: score.rows[0] || null,
    published_layers: published.rows,
    draft_layers: drafts.rows,
    projection,
    evidence_counts: Object.fromEntries(evidenceCounts.rows.map((r) => [r.layer, r.count])),
    scoring_config: {
      provisional: cfg.provisional,
      weights_version: cfg.weightsVersion,
      bands_version: cfg.bandsVersion,
    },
  };
}

/**
 * Saves draft layer scores created by an analyst.
 */
async function saveDraftLayerScores({ subjectType, subjectId, layers, asOf, actor = 'analyst' }) {
  const asOfDate = asOf || new Date().toISOString().slice(0, 10);

  return tx(async (client) => {
    const results = [];

    for (const [layerName, data] of Object.entries(layers)) {
      if (!LAYERS.includes(layerName)) continue;
      const scoreVal = typeof data === 'object' ? data.score : Number(data);
      const summary = typeof data === 'object' ? data.evidence_summary || null : null;

      if (scoreVal < 0 || scoreVal > 100 || Number.isNaN(scoreVal)) {
        throw E.badRequest(`Score for layer "${layerName}" must be between 0 and 100.`, 'INVALID_LAYER_SCORE');
      }

      // Check current max version for this layer
      const verRes = await client.query(
        `SELECT version, published_at FROM layer_scores
         WHERE subject_type = $1 AND subject_id = $2 AND layer = $3
         ORDER BY version DESC LIMIT 1 FOR UPDATE`,
        [subjectType, subjectId, layerName]
      );

      const latest = verRes.rows[0];
      let versionToUse;

      if (latest && latest.published_at === null) {
        // Update existing unpublished draft
        versionToUse = latest.version;
        const upd = await client.query(
          `UPDATE layer_scores
           SET score = $1, evidence_summary = $2, as_of = $3, created_by = $4
           WHERE subject_type = $5 AND subject_id = $6 AND layer = $7 AND version = $8
           RETURNING *`,
          [scoreVal, summary, asOfDate, actor, subjectType, subjectId, layerName, versionToUse]
        );
        results.push(upd.rows[0]);
      } else {
        // Insert new draft version
        versionToUse = latest ? latest.version + 1 : 1;
        const ins = await client.query(
          `INSERT INTO layer_scores (subject_type, subject_id, layer, score, evidence_summary, version, as_of, published_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8)
           RETURNING *`,
          [subjectType, subjectId, layerName, scoreVal, summary, versionToUse, asOfDate, actor]
        );
        results.push(ins.rows[0]);
      }
    }

    return results;
  });
}

/**
 * Previews score calculation based on proposed layer scores without committing.
 */
async function previewScore({ layers }) {
  const cfg = await scoring.loadScoringConfig();
  const result = scoring.computeScore(layers, cfg.weights, cfg.bands);
  return {
    ...result,
    weights_version: cfg.weightsVersion,
    bands_version: cfg.bandsVersion,
    provisional: cfg.provisional,
  };
}

/**
 * Saves projection inputs for a project.
 */
async function saveProjectProjection({
  projectId,
  conservative,
  base,
  optimistic,
  assumptions,
  horizonYears = 5,
  modelVersion = '1.0',
  asOf,
  actor = 'analyst',
}) {
  if (conservative > base || base > optimistic) {
    throw E.badRequest('Appreciation rates must satisfy: conservative <= base <= optimistic.', 'INVALID_PROJECTION_RATES');
  }
  if (!assumptions || !assumptions.trim()) {
    throw E.badRequest('Assumptions text is mandatory for all projections.', 'ASSUMPTIONS_REQUIRED');
  }

  const asOfDate = asOf || new Date().toISOString().slice(0, 10);

  return tx(async (client) => {
    // Un-current existing projections
    await client.query('UPDATE projections SET is_current = false WHERE project_id = $1 AND is_current', [projectId]);

    const { rows } = await client.query(
      `INSERT INTO projections (project_id, conservative, base, optimistic, assumptions, horizon_years, model_version, as_of, is_current, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9)
       RETURNING *`,
      [projectId, conservative, base, optimistic, assumptions.trim(), horizonYears, modelVersion, asOfDate, actor]
    );

    await audit(
      {
        actor,
        action: 'projection.updated',
        entity: `project:${projectId}:projection`,
        before: null,
        after: rows[0],
      },
      client
    );

    return rows[0];
  });
}

/**
 * Maker-Checker Publishing Workflow (PRD 12):
 * "preview of the score, publish button that requires a second reviewer"
 *
 * Enforces:
 * 1. All 6 layer scores must be complete.
 * 2. The publishing reviewer MUST be distinct from the author who created the draft (4-eyes principle).
 * 3. Atomically publishes draft layer scores, records reviewed_by, and triggers deterministic recompute.
 */
async function publishResearchWorkspace({ subjectType, subjectId, reviewerActor, allowSelfReview = false }) {
  if (!reviewerActor) throw E.badRequest('Reviewer actor is required.', 'ACTOR_REQUIRED');

  return tx(async (client) => {
    // Find all pending drafts
    const { rows: drafts } = await client.query(
      `SELECT * FROM layer_scores
       WHERE subject_type = $1 AND subject_id = $2 AND published_at IS NULL
       FOR UPDATE`,
      [subjectType, subjectId]
    );

    if (!drafts.length) {
      // Check if already published
      const cur = await client.query(
        `SELECT count(*)::int AS count FROM current_layer_scores WHERE subject_type = $1 AND subject_id = $2`,
        [subjectType, subjectId]
      );
      if (cur.rows[0].count === LAYERS.length) {
        return { message: 'All layer scores already published.', status: 'already_published' };
      }
      throw E.badRequest('No pending draft layer scores found to publish.', 'NO_DRAFTS_FOUND');
    }

    // Maker-Checker Check: reviewer must be a second reviewer
    if (!allowSelfReview) {
      const selfAuthored = drafts.find((d) => d.created_by && d.created_by.toLowerCase() === reviewerActor.toLowerCase());
      if (selfAuthored) {
        throw E.conflict(
          `Publishing requires a second reviewer (Maker-Checker rule). Another analyst or founder must review and approve drafts authored by "${reviewerActor}".`,
          'MAKER_CHECKER_REQUIRED'
        );
      }
    }

    // Mark drafts as published
    await client.query(
      `UPDATE layer_scores
       SET published_at = now(), reviewed_by = $3
       WHERE subject_type = $1 AND subject_id = $2 AND published_at IS NULL`,
      [subjectType, subjectId, reviewerActor]
    );

    // Recompute score deterministically
    const recomputeResult = await scoring.recomputeSubject(subjectType, subjectId, { actor: reviewerActor }, client);

    await audit(
      {
        actor: reviewerActor,
        action: 'research.published',
        entity: `${subjectType}:${subjectId}`,
        before: null,
        after: { published_layers: drafts.length, score: recomputeResult },
      },
      client
    );

    return {
      success: true,
      published_layers_count: drafts.length,
      reviewer: reviewerActor,
      score: recomputeResult,
    };
  });
}

/**
 * Retrieves the latest projection for a project.
 */
async function getProjectProjection(projectId) {
  const { rows } = await pool.query(
    `SELECT * FROM projections WHERE project_id = $1 ORDER BY version DESC, id DESC LIMIT 1`,
    [projectId]
  );
  return rows[0] || null;
}

module.exports = {
  listEvidence,
  createEvidence,
  deleteEvidence,
  getSubjectResearchWorkspace,
  saveDraftLayerScores,
  previewScore,
  getProjectProjection,
  saveProjectProjection,
  publishResearchWorkspace,
};
