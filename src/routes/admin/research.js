'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminResearch = require('../../services/adminResearch');
const config = require('../../services/configService');

const LAYERS = config.LAYERS;

router.get(
  '/research/:subjectType/:subjectId',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({
      subjectType: z.enum(['project', 'developer']),
      subjectId: z.string().uuid(),
    }),
  }),
  async (req, res) => {
    const { subjectType, subjectId } = req.valid.params;
    const ws = await adminResearch.getSubjectResearchWorkspace(subjectType, subjectId);
    res.json(ws);
  }
);

router.get(
  '/research/:subjectType/:subjectId/evidence',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({
      subjectType: z.enum(['project', 'developer']),
      subjectId: z.string().uuid(),
    }),
    query: z.object({
      layer: z.enum(LAYERS).optional(),
    }),
  }),
  async (req, res) => {
    const { subjectType, subjectId } = req.valid.params;
    const items = await adminResearch.listEvidence({
      subjectType,
      subjectId,
      layer: req.valid.query.layer,
    });
    res.json({ items });
  }
);

router.post(
  '/research/:subjectType/:subjectId/evidence',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({
      subjectType: z.enum(['project', 'developer']),
      subjectId: z.string().uuid(),
    }),
    body: z.object({
      layer: z.enum(LAYERS),
      fact: z.string().trim().min(3).max(1000),
      source_id: z.string().uuid(),
      source_url: z.string().url().max(500).optional().nullable(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date format must be YYYY-MM-DD'),
      verified_by: z.string().trim().max(100).optional(),
    }),
  }),
  async (req, res) => {
    const { subjectType, subjectId } = req.valid.params;
    const b = req.valid.body;
    const row = await adminResearch.createEvidence({
      subjectType,
      subjectId,
      layer: b.layer,
      fact: b.fact,
      sourceId: b.source_id,
      sourceUrl: b.source_url,
      date: b.date,
      verifiedBy: b.verified_by,
      actor: req.admin.email,
    });
    res.status(201).json(row);
  }
);

router.delete(
  '/research/evidence/:id',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
  }),
  async (req, res) => {
    const result = await adminResearch.deleteEvidence(req.valid.params.id, req.admin.email);
    res.json(result);
  }
);

router.get(
  ['/research/:subjectType/:subjectId/layers', '/research/:subjectType/:subjectId/layer-scores'],
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({
      subjectType: z.enum(['project', 'developer']),
      subjectId: z.string().uuid(),
    }),
  }),
  async (req, res) => {
    const { subjectType, subjectId } = req.valid.params;
    const ws = await adminResearch.getSubjectResearchWorkspace(subjectType, subjectId);
    res.json({
      published_layers: ws.published_layers,
      draft_layers: ws.draft_layers,
      has_unreviewed_drafts: ws.has_unreviewed_drafts,
    });
  }
);

router.post(
  ['/research/:subjectType/:subjectId/layers', '/research/:subjectType/:subjectId/layer-scores'],
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({
      subjectType: z.enum(['project', 'developer']),
      subjectId: z.string().uuid(),
    }),
    body: z.object({
      layers: z.record(
        z.enum(LAYERS),
        z.union([
          z.number().min(0).max(100),
          z.object({
            score: z.number().min(0).max(100),
            evidence_summary: z.string().trim().max(1000).optional(),
          }),
        ])
      ),
      as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }),
  }),
  async (req, res) => {
    const { subjectType, subjectId } = req.valid.params;
    const rows = await adminResearch.saveDraftLayerScores({
      subjectType,
      subjectId,
      layers: req.valid.body.layers,
      asOf: req.valid.body.as_of,
      actor: req.admin.email,
    });
    res.json({ draft_layers: rows });
  }
);

router.post(
  '/research/preview',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    body: z.object({
      layers: z.object(Object.fromEntries(LAYERS.map((l) => [l, z.number().min(0).max(100)]))),
    }),
  }),
  async (req, res) => {
    const preview = await adminResearch.previewScore(req.valid.body);
    res.json(preview);
  }
);

router.get(
  '/research/projects/:projectId/projections',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ projectId: z.string().uuid() }),
  }),
  async (req, res) => {
    const projection = await adminResearch.getProjectProjection(req.valid.params.projectId);
    res.json({ projection });
  }
);

router.post(
  '/research/projects/:projectId/projections',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({ projectId: z.string().uuid() }),
    body: z.object({
      conservative: z.number().min(-50).max(100),
      base: z.number().min(-50).max(100),
      optimistic: z.number().min(-50).max(100),
      assumptions: z.string().trim().min(5).max(2000),
      horizon_years: z.number().int().min(1).max(20).default(5),
      model_version: z.string().trim().default('1.0'),
      as_of: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    }),
  }),
  async (req, res) => {
    const b = req.valid.body;
    const row = await adminResearch.saveProjectProjection({
      projectId: req.valid.params.projectId,
      conservative: b.conservative,
      base: b.base,
      optimistic: b.optimistic,
      assumptions: b.assumptions,
      horizonYears: b.horizon_years,
      modelVersion: b.model_version,
      asOf: b.as_of,
      actor: req.admin.email,
    });
    res.json(row);
  }
);

// Maker-Checker Review & Publish Endpoint (PRD 12)
router.post(
  '/research/:subjectType/:subjectId/publish',
  requireAdmin,
  requireRole('analyst'),
  noStore,
  validate({
    params: z.object({
      subjectType: z.enum(['project', 'developer']),
      subjectId: z.string().uuid(),
    }),
    body: z.object({
      allow_self_review: z.boolean().default(false),
    }),
  }),
  async (req, res) => {
    const { subjectType, subjectId } = req.valid.params;
    const canOverride = (req.admin.role === 'founder' || req.admin.role === 'admin') && req.valid.body.allow_self_review;

    const result = await adminResearch.publishResearchWorkspace({
      subjectType,
      subjectId,
      reviewerActor: req.admin.email,
      allowSelfReview: canOverride,
    });
    res.json(result);
  }
);

module.exports = router;
