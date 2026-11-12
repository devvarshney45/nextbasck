'use strict';

const router = require('express').Router();
const { z } = require('zod');
const { validate, pagination, pageMeta } = require('../../lib/http');
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminContent = require('../../services/adminContent');

// ───────────────────────── Magazine ─────────────────────────

router.get(
  '/magazine/issues',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({ query: z.object({ ...pagination(20, 100) }) }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminContent.listMagazineIssues(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.get(
  '/magazine/issues/:id',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res) => {
    const item = await adminContent.getMagazineIssueById(req.valid.params.id);
    res.json(item);
  }
);

router.post(
  '/magazine/issues',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({
    body: z.object({
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/),
      title: z.string().trim().min(2).max(160),
      summary: z.string().trim().max(2000).optional().nullable(),
      cover_image_url: z.string().url().max(500).optional().nullable(),
      contents: z.array(z.any()).default([]),
      access_level: z.enum(['free', 'premium']).default('free'),
      is_published: z.boolean().default(false),
    }),
  }),
  async (req, res) => {
    const item = await adminContent.createMagazineIssue(req.valid.body, req.admin.email);
    res.status(201).json(item);
  }
);

const updateIssueMiddleware = [
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).optional(),
      title: z.string().trim().min(2).max(160).optional(),
      summary: z.string().trim().max(2000).nullable().optional(),
      cover_image_url: z.string().url().max(500).nullable().optional(),
      contents: z.array(z.any()).optional(),
      access_level: z.enum(['free', 'premium']).optional(),
      is_published: z.boolean().optional(),
    }),
  }),
  async (req, res) => {
    const item = await adminContent.updateMagazineIssue(req.valid.params.id, req.valid.body, req.admin.email);
    res.json(item);
  },
];

router.patch('/magazine/issues/:id', ...updateIssueMiddleware);
router.put('/magazine/issues/:id', ...updateIssueMiddleware);

// ───────────────────────── Articles ─────────────────────────

router.get(
  '/articles',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({
    query: z.object({
      type: z.enum(['magazine', 'founder_answer', 'market_note', 'page']).optional(),
      status: z.enum(['draft', 'published', 'archived']).optional(),
      issue_id: z.string().uuid().optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminContent.listArticles(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.get(
  '/articles/:id',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({ params: z.object({ id: z.string().uuid() }) }),
  async (req, res) => {
    const item = await adminContent.getArticleById(req.valid.params.id);
    res.json(item);
  }
);

router.post(
  '/articles',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({
    body: z.object({
      issue_id: z.string().uuid().optional().nullable(),
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/),
      type: z.enum(['magazine', 'founder_answer', 'market_note', 'page']),
      topic: z.string().trim().max(80).optional().nullable(),
      title: z.string().trim().min(2).max(200),
      excerpt: z.string().trim().max(1000).optional().nullable(),
      body: z.string().min(5),
      access_level: z.enum(['free', 'premium']).default('free'),
      status: z.enum(['draft', 'published', 'archived']).default('draft'),
    }),
  }),
  async (req, res) => {
    const item = await adminContent.createArticle(req.valid.body, req.admin.email);
    res.status(201).json(item);
  }
);

const updateArticleMiddleware = [
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      issue_id: z.string().uuid().nullable().optional(),
      slug: z.string().trim().toLowerCase().regex(/^[a-z0-9][a-z0-9-]{0,119}$/).optional(),
      type: z.enum(['magazine', 'founder_answer', 'market_note', 'page']).optional(),
      topic: z.string().trim().max(80).nullable().optional(),
      title: z.string().trim().min(2).max(200).optional(),
      excerpt: z.string().trim().max(1000).nullable().optional(),
      body: z.string().min(5).optional(),
      access_level: z.enum(['free', 'premium']).optional(),
      status: z.enum(['draft', 'published', 'archived']).optional(),
    }),
  }),
  async (req, res) => {
    const item = await adminContent.updateArticle(req.valid.params.id, req.valid.body, req.admin.email);
    res.json(item);
  },
];

router.patch('/articles/:id', ...updateArticleMiddleware);
router.put('/articles/:id', ...updateArticleMiddleware);

// ───────────────────────── Founder Q&A ─────────────────────────

router.get(
  '/founder-questions',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({
    query: z.object({
      status: z.enum(['submitted', 'answered', 'rejected']).optional(),
      ...pagination(20, 100),
    }),
  }),
  async (req, res) => {
    const q = req.valid.query;
    const result = await adminContent.listFounderQuestions(q);
    res.json({
      items: result.items,
      meta: pageMeta(q.page, q.page_size, result.total),
    });
  }
);

router.post(
  '/founder-questions/:id/answer',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      answer_article_id: z.string().uuid().optional(),
      answer_title: z.string().trim().min(2).max(200).optional(),
      answer_body: z.string().min(5).optional(),
    }),
  }),
  async (req, res) => {
    const b = req.valid.body;
    const item = await adminContent.answerFounderQuestion({
      questionId: req.valid.params.id,
      answerArticleId: b.answer_article_id,
      answerTitle: b.answer_title,
      answerBody: b.answer_body,
      actor: req.admin.email,
    });
    res.json(item);
  }
);

router.post(
  '/founder-questions/:id/reject',
  requireAdmin,
  requireRole('editor'),
  noStore,
  validate({
    params: z.object({ id: z.string().uuid() }),
    body: z.object({
      reason: z.string().trim().max(500).optional(),
    }),
  }),
  async (req, res) => {
    const item = await adminContent.rejectFounderQuestion({
      questionId: req.valid.params.id,
      reason: req.valid.body.reason,
      actor: req.admin.email,
    });
    res.json(item);
  }
);

module.exports = router;
