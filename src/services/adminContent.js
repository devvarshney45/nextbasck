'use strict';

const { pool, tx } = require('../db/pool');
const { E } = require('../lib/errors');
const { audit } = require('./audit');
const notifications = require('./notifications');

// ───────────────────────── Magazine Issues ─────────────────────────

async function listMagazineIssues({ page = 1, page_size = 20 }) {
  const offset = (page - 1) * page_size;
  const { rows } = await pool.query(
    `SELECT mi.*,
            (SELECT count(*)::int FROM articles a WHERE a.issue_id = mi.id) AS article_count,
            count(*) OVER() AS total_count
     FROM magazine_issues mi
     ORDER BY mi.created_at DESC
     LIMIT $1 OFFSET $2`,
    [page_size, offset]
  );
  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

async function getMagazineIssueById(id) {
  const { rows } = await pool.query('SELECT * FROM magazine_issues WHERE id = $1', [id]);
  if (!rows[0]) throw E.notFound('Magazine issue not found.', 'ISSUE_NOT_FOUND');
  const articles = await pool.query('SELECT * FROM articles WHERE issue_id = $1 ORDER BY created_at ASC', [id]);
  return { ...rows[0], articles: articles.rows };
}

async function createMagazineIssue(input, actor = 'editor') {
  if (!input.slug || !input.title) throw E.badRequest('Slug and title are required.', 'INPUT_REQUIRED');

  const { rows } = await pool.query(
    `INSERT INTO magazine_issues (slug, title, summary, cover_image_url, contents, access_level, is_published, published_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, CASE WHEN $7::boolean THEN now() ELSE NULL END)
     RETURNING *`,
    [
      input.slug.trim().toLowerCase(),
      input.title.trim(),
      input.summary || null,
      input.cover_image_url || null,
      JSON.stringify(input.contents || []),
      input.access_level || 'free',
      Boolean(input.is_published),
    ]
  );

  await audit({
    actor,
    action: 'magazine_issue.created',
    entity: `magazine_issue:${rows[0].id}`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

async function updateMagazineIssue(id, input, actor = 'editor') {
  const curRes = await pool.query('SELECT * FROM magazine_issues WHERE id = $1', [id]);
  const cur = curRes.rows[0];
  if (!cur) throw E.notFound('Magazine issue not found.', 'ISSUE_NOT_FOUND');

  const { rows } = await pool.query(
    `UPDATE magazine_issues SET
       slug = COALESCE($2, slug),
       title = COALESCE($3, title),
       summary = CASE WHEN $4::boolean THEN $5 ELSE summary END,
       cover_image_url = CASE WHEN $6::boolean THEN $7 ELSE cover_image_url END,
       contents = CASE WHEN $8::boolean THEN $9 ELSE contents END,
       access_level = COALESCE($10, access_level),
       is_published = COALESCE($11, is_published),
       published_at = CASE
         WHEN $11 IS TRUE AND published_at IS NULL THEN now()
         WHEN $11 IS FALSE THEN NULL
         ELSE published_at
       END
     WHERE id = $1 RETURNING *`,
    [
      id,
      input.slug?.trim().toLowerCase() || null,
      input.title?.trim() || null,
      Object.hasOwn(input, 'summary'),
      input.summary ?? null,
      Object.hasOwn(input, 'cover_image_url'),
      input.cover_image_url ?? null,
      Object.hasOwn(input, 'contents'),
      input.contents ? JSON.stringify(input.contents) : null,
      input.access_level || null,
      typeof input.is_published === 'boolean' ? input.is_published : null,
    ]
  );

  await audit({
    actor,
    action: 'magazine_issue.updated',
    entity: `magazine_issue:${id}`,
    before: cur,
    after: rows[0],
  });

  return rows[0];
}

// ───────────────────────── Articles ─────────────────────────

async function listArticles({ type, status, issue_id, page = 1, page_size = 20 }) {
  const where = [];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (type) where.push(`a.type = ${add(type)}`);
  if (status) where.push(`a.status = ${add(status)}`);
  if (issue_id) where.push(`a.issue_id = ${add(issue_id)}`);

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT a.*, mi.title AS issue_title, count(*) OVER() AS total_count
     FROM articles a
     LEFT JOIN magazine_issues mi ON mi.id = a.issue_id
     ${whereClause}
     ORDER BY a.created_at DESC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

async function getArticleById(id) {
  const { rows } = await pool.query('SELECT * FROM articles WHERE id = $1', [id]);
  if (!rows[0]) throw E.notFound('Article not found.', 'ARTICLE_NOT_FOUND');
  return rows[0];
}

async function createArticle(input, actor = 'editor') {
  if (!input.slug || !input.title || !input.body || !input.type) {
    throw E.badRequest('Slug, title, type, and body are required.', 'INPUT_REQUIRED');
  }

  const isPublished = input.status === 'published';
  let rows;
  try {
    const res = await pool.query(
      `INSERT INTO articles (issue_id, slug, type, topic, title, excerpt, body, access_level, status, published_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $10::boolean THEN now() ELSE NULL END)
       RETURNING *`,
      [
        input.issue_id || null,
        input.slug.trim().toLowerCase(),
        input.type,
        input.topic || null,
        input.title.trim(),
        input.excerpt || null,
        input.body,
        input.access_level || 'free',
        input.status || 'draft',
        isPublished,
      ]
    );
    rows = res.rows;
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'articles_slug_key') {
      throw E.conflict(`An article with slug "${input.slug}" already exists.`, 'ARTICLE_SLUG_EXISTS');
    }
    throw err;
  }

  await audit({
    actor,
    action: 'article.created',
    entity: `article:${rows[0].id}`,
    before: null,
    after: rows[0],
  });

  return rows[0];
}

async function updateArticle(id, input, actor = 'editor') {
  const curRes = await pool.query('SELECT * FROM articles WHERE id = $1', [id]);
  const cur = curRes.rows[0];
  if (!cur) throw E.notFound('Article not found.', 'ARTICLE_NOT_FOUND');

  const { rows } = await pool.query(
    `UPDATE articles SET
       issue_id = CASE WHEN $2::boolean THEN $3 ELSE issue_id END,
       slug = COALESCE($4, slug),
       type = COALESCE($5, type),
       topic = CASE WHEN $6::boolean THEN $7 ELSE topic END,
       title = COALESCE($8, title),
       excerpt = CASE WHEN $9::boolean THEN $10 ELSE excerpt END,
       body = COALESCE($11, body),
       access_level = COALESCE($12, access_level),
       status = COALESCE($13, status),
       published_at = CASE
         WHEN $13 = 'published' AND published_at IS NULL THEN now()
         WHEN $13 = 'draft' THEN NULL
         ELSE published_at
       END,
       updated_at = now()
     WHERE id = $1 RETURNING *`,
    [
      id,
      Object.hasOwn(input, 'issue_id'),
      input.issue_id ?? null,
      input.slug?.trim().toLowerCase() || null,
      input.type || null,
      Object.hasOwn(input, 'topic'),
      input.topic ?? null,
      input.title?.trim() || null,
      Object.hasOwn(input, 'excerpt'),
      input.excerpt ?? null,
      input.body || null,
      input.access_level || null,
      input.status || null,
    ]
  );

  await audit({
    actor,
    action: 'article.updated',
    entity: `article:${id}`,
    before: cur,
    after: rows[0],
  });

  return rows[0];
}

// ───────────────────────── Founder Q&A Moderation ─────────────────────────

async function listFounderQuestions({ status, page = 1, page_size = 20 }) {
  const where = [];
  const params = [];
  const add = (v) => {
    params.push(v);
    return `$${params.length}`;
  };

  if (status) where.push(`fq.status = ${add(status)}`);

  const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const limitP = add(page_size);
  const offsetP = add((page - 1) * page_size);

  const { rows } = await pool.query(
    `SELECT fq.*, a.slug AS answer_slug, a.title AS answer_title, count(*) OVER() AS total_count
     FROM founder_questions fq
     LEFT JOIN articles a ON a.id = fq.answer_article_id
     ${whereClause}
     ORDER BY fq.created_at DESC
     LIMIT ${limitP} OFFSET ${offsetP}`,
    params
  );

  const total = rows.length ? Number(rows[0].total_count) : 0;
  return { items: rows, total, page, page_size };
}

async function answerFounderQuestion({
  questionId,
  answerArticleId = null,
  answerTitle = null,
  answerBody = null,
  actor = 'editor',
}) {
  return tx(async (client) => {
    const qRes = await client.query('SELECT * FROM founder_questions WHERE id = $1 FOR UPDATE', [questionId]);
    const q = qRes.rows[0];
    if (!q) throw E.notFound('Question not found.', 'QUESTION_NOT_FOUND');

    let articleId = answerArticleId;

    if (!articleId && answerTitle && answerBody) {
      const slug = `founder-answer-${questionId.slice(0, 8)}`;
      const art = await client.query(
        `INSERT INTO articles (slug, type, topic, title, body, status, published_at)
         VALUES ($1, 'founder_answer', $2, $3, $4, 'published', now())
         RETURNING id`,
        [slug, q.topic, answerTitle.trim(), answerBody]
      );
      articleId = art.rows[0].id;
    }

    if (!articleId) {
      throw E.badRequest('Either an existing answer article ID or new title and body must be provided.', 'ANSWER_REQUIRED');
    }

    const { rows } = await client.query(
      `UPDATE founder_questions
       SET status = 'answered', answer_article_id = $2
       WHERE id = $1 RETURNING *`,
      [questionId, articleId]
    );

    await audit(
      {
        actor,
        action: 'founder_question.answered',
        entity: `founder_question:${questionId}`,
        before: { status: q.status },
        after: { status: 'answered', answer_article_id: articleId },
      },
      client
    );

    // Notify asker if contact info is available (PRD 6.13)
    if (q.email) {
      notifications.sendOn('email', {
        to: q.email,
        template: 'otp', // or transactional notification template
        vars: { code: 'Your question to the Founder has been answered on NextMillion Realty.', minutes: 0 },
      }).catch(() => {});
    }

    return rows[0];
  });
}

async function rejectFounderQuestion({ questionId, reason = null, actor = 'editor' }) {
  const { rows } = await pool.query(
    `UPDATE founder_questions SET status = 'rejected' WHERE id = $1 RETURNING *`,
    [questionId]
  );
  if (!rows[0]) throw E.notFound('Question not found.', 'QUESTION_NOT_FOUND');

  await audit({
    actor,
    action: 'founder_question.rejected',
    entity: `founder_question:${questionId}`,
    before: null,
    after: { status: 'rejected', reason },
  });

  return rows[0];
}

module.exports = {
  listMagazineIssues,
  getMagazineIssueById,
  createMagazineIssue,
  updateMagazineIssue,
  listArticles,
  getArticleById,
  createArticle,
  updateArticle,
  listFounderQuestions,
  answerFounderQuestion,
  rejectFounderQuestion,
};
