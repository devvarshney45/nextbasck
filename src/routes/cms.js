'use strict';

const express = require('express');
const { randomUUID } = require('node:crypto');
const { query, tx } = require('../db/pool');
const { E } = require('../lib/errors');
const { requireCmsConfiguration, requireCmsOrigin, requireCmsSession } = require('../middleware/cmsAuth');

const router = express.Router();

// Public media file serving (used by <img src="/api/cms/media/:id/file" />)
router.get('/media/:id/file', async (req, res) => {
  const { rows } = await query('SELECT mime_type, data, filename FROM cms_media WHERE id = $1', [req.params.id]);
  if (!rows[0] || !rows[0].data) throw E.notFound('Media not found.');
  res.setHeader('Content-Type', rows[0].mime_type || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${rows[0].filename.replace(/"/g, '')}"`);
  res.send(rows[0].data);
});

router.use(requireCmsConfiguration, requireCmsSession);

function checkRevision(expectedRevision, actualRevision) {
  if (expectedRevision !== undefined && expectedRevision !== null && Number(expectedRevision) !== Number(actualRevision)) {
    throw E.conflict('This record was updated by someone else. Reload and try again.', 'REVISION_CONFLICT');
  }
}

async function syncCollectionFromLive(collection) {
  const { rows: existing } = await query('SELECT 1 FROM cms_records WHERE collection = $1 LIMIT 1', [collection]);
  if (existing.length > 0) return;

  let liveRows = [];
  if (collection === 'projects') {
    const { rows } = await query('SELECT id::text, name, slug, construction_status, price_min, price_max, price_source, rera_number, description FROM projects ORDER BY id LIMIT 200');
    liveRows = rows.map((r) => ({
      id: r.id,
      slug: r.slug || `project-${r.id}`,
      title: r.name || `Project ${r.id}`,
      content: {
        name: r.name || '',
        slug: r.slug || `project-${r.id}`,
        constructionStatus: r.construction_status || 'Under construction',
        priceMin: r.price_min ?? '',
        priceMax: r.price_max ?? '',
        priceSource: r.price_source || '',
        rera: { number: r.rera_number || '' },
        description: r.description || '',
      },
    }));
  } else if (collection === 'markets') {
    const { rows } = await query('SELECT id::text, name, slug, overview FROM micro_markets ORDER BY id LIMIT 200');
    liveRows = rows.map((r) => ({
      id: r.id,
      slug: r.slug || `market-${r.id}`,
      title: r.name || `Market ${r.id}`,
      content: { name: r.name || '', slug: r.slug || `market-${r.id}`, overview: r.overview || '' },
    }));
  } else if (collection === 'builders') {
    const { rows } = await query('SELECT id::text, name, slug, overview FROM developers ORDER BY id LIMIT 200');
    liveRows = rows.map((r) => ({
      id: r.id,
      slug: r.slug || `builder-${r.id}`,
      title: r.name || `Builder ${r.id}`,
      content: { name: r.name || '', slug: r.slug || `builder-${r.id}`, overview: r.overview || '' },
    }));
  } else if (collection === 'issues') {
    const { rows } = await query('SELECT id::text, title, slug, summary FROM magazine_issues ORDER BY id LIMIT 200');
    liveRows = rows.map((r) => ({
      id: r.id,
      slug: r.slug || `issue-${r.id}`,
      title: r.title || `Issue ${r.id}`,
      content: { title: r.title || '', slug: r.slug || `issue-${r.id}`, summary: r.summary || '' },
    }));
  } else if (collection === 'articles') {
    const { rows } = await query('SELECT id::text, title, slug, summary, body FROM articles ORDER BY id LIMIT 200');
    liveRows = rows.map((r) => ({
      id: r.id,
      slug: r.slug || `article-${r.id}`,
      title: r.title || `Article ${r.id}`,
      content: { title: r.title || '', slug: r.slug || `article-${r.id}`, summary: r.summary || '', body: r.body || '' },
    }));
  }

  for (const item of liveRows) {
    await query(
      `INSERT INTO cms_records (id, collection, slug, title, status, revision, draft_content, published_content, published_at)
       VALUES ($1, $2, $3, $4, 'live', 1, $5::jsonb, $5::jsonb, now())
       ON CONFLICT (collection, id) DO NOTHING`,
      [item.id, collection, item.slug, item.title, JSON.stringify(item.content)]
    );
  }
}

// ---- Dashboard & Search -----------------------------------------------------
router.get('/dashboard', async (_req, res) => {
  const { rows: secUnpub } = await query(
    `SELECT key, title, page, component, status, updated_at FROM cms_sections WHERE status IN ('draft', 'live_edits') ORDER BY updated_at DESC LIMIT 20`
  );
  const { rows: recUnpub } = await query(
    `SELECT id, collection, title, status, updated_at FROM cms_records WHERE status IN ('draft', 'live_edits') ORDER BY updated_at DESC LIMIT 20`
  );
  const { rows: recentSec } = await query(
    `SELECT section_key AS key, action, actor, created_at FROM cms_section_history ORDER BY created_at DESC LIMIT 10`
  );
  const { rows: recentRec } = await query(
    `SELECT collection, record_id AS id, action, actor, created_at FROM cms_record_history ORDER BY created_at DESC LIMIT 10`
  );

  const unpublished = [
    ...secUnpub.map((s) => ({ type: 'section', key: s.key, title: s.title || s.key, page: s.page, component: s.component, status: s.status, updatedAt: s.updated_at })),
    ...recUnpub.map((r) => ({ type: 'record', id: r.id, collection: r.collection, title: r.title || r.id, status: r.status, updatedAt: r.updated_at })),
  ];

  const recent = [
    ...recentSec.map((a) => ({ type: 'section', key: a.key, title: a.key, author: a.actor, publishedAt: a.created_at })),
    ...recentRec.map((a) => ({ type: 'record', collection: a.collection, id: a.id, title: `${a.collection} #${a.id}`, author: a.actor, publishedAt: a.created_at })),
  ].sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt)).slice(0, 15);

  res.json({ unpublished, blockers: [], recent });
});

router.get('/search', async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (!q) return res.json({ sections: [], records: [] });
  const pattern = `%${q}%`;
  const { rows: sections } = await query(
    `SELECT key, title, page, component, status FROM cms_sections WHERE key ILIKE $1 OR title ILIKE $1 LIMIT 20`,
    [pattern]
  );
  const { rows: records } = await query(
    `SELECT id, collection, slug, title, status FROM cms_records WHERE title ILIKE $1 OR slug ILIKE $1 LIMIT 20`,
    [pattern]
  );
  res.json({ sections, records });
});

// ---- Sections ---------------------------------------------------------------
router.get('/sections', async (_req, res) => {
  const { rows } = await query(`SELECT key, title, page, component, status, revision, updated_at, published_at FROM cms_sections ORDER BY key`);
  res.json({ sections: rows });
});

router.get('/sections/:key', async (req, res) => {
  const { key } = req.params;
  let { rows } = await query(`SELECT * FROM cms_sections WHERE key = $1`, [key]);
  if (!rows[0]) {
    const inserted = await query(
      `INSERT INTO cms_sections (key, title, status, revision, draft_content) VALUES ($1, $1, 'draft', 1, '{}'::jsonb) RETURNING *`,
      [key]
    );
    rows = inserted.rows;
  }
  const s = rows[0];
  res.json({
    key: s.key,
    title: s.title,
    page: s.page,
    component: s.component,
    status: s.status,
    revision: s.revision,
    content: s.draft_content || {},
    publishedContent: s.published_content || null,
    updatedAt: s.updated_at,
    publishedAt: s.published_at,
  });
});

router.put('/sections/:key/draft', requireCmsOrigin, async (req, res) => {
  const { key } = req.params;
  const { expectedRevision, content } = req.body || {};
  const result = await tx(async (client) => {
    const { rows } = await client.query(`SELECT * FROM cms_sections WHERE key = $1 FOR UPDATE`, [key]);
    let current = rows[0];
    if (!current) {
      const ins = await client.query(
        `INSERT INTO cms_sections (key, title, status, revision, draft_content) VALUES ($1, $1, 'draft', 1, '{}'::jsonb) RETURNING *`,
        [key]
      );
      current = ins.rows[0];
    }
    checkRevision(expectedRevision, current.revision);
    const nextStatus = current.published_content ? 'live_edits' : 'draft';
    const { rows: updated } = await client.query(
      `UPDATE cms_sections SET draft_content = $2::jsonb, status = $3, revision = revision + 1, updated_at = now() WHERE key = $1 RETURNING *`,
      [key, JSON.stringify(content || {}), nextStatus]
    );
    await client.query(
      `INSERT INTO cms_section_history (section_key, revision, action, actor, content) VALUES ($1, $2, 'draft_saved', $3, $4::jsonb)`,
      [key, updated[0].revision, req.cmsUser.email, JSON.stringify(content || {})]
    );
    return updated[0];
  });
  res.json({ key: result.key, status: result.status, revision: result.revision, content: result.draft_content, updatedAt: result.updated_at });
});

router.post('/sections/:key/publish', requireCmsOrigin, async (req, res) => {
  const { key } = req.params;
  const { expectedRevision } = req.body || {};
  const result = await tx(async (client) => {
    const { rows } = await client.query(`SELECT * FROM cms_sections WHERE key = $1 FOR UPDATE`, [key]);
    if (!rows[0]) throw E.notFound('Section not found.');
    checkRevision(expectedRevision, rows[0].revision);
    const { rows: updated } = await client.query(
      `UPDATE cms_sections SET published_content = draft_content, status = 'live', revision = revision + 1, published_at = now(), updated_at = now() WHERE key = $1 RETURNING *`,
      [key]
    );
    await client.query(
      `INSERT INTO cms_section_history (section_key, revision, action, actor, content) VALUES ($1, $2, 'published', $3, $4::jsonb)`,
      [key, updated[0].revision, req.cmsUser.email, JSON.stringify(updated[0].published_content || {})]
    );
    return updated[0];
  });
  res.json({ key: result.key, status: result.status, revision: result.revision, content: result.draft_content, publishedAt: result.published_at });
});

router.get('/sections/:key/history', async (req, res) => {
  const { rows } = await query(
    `SELECT id, revision, action, actor, created_at FROM cms_section_history WHERE section_key = $1 ORDER BY created_at DESC LIMIT 50`,
    [req.params.key]
  );
  res.json({ history: rows });
});

// ---- Collections ------------------------------------------------------------
router.get('/collections/:collection', async (req, res) => {
  const { collection } = req.params;
  await syncCollectionFromLive(collection);
  const { status, q } = req.query;
  const clauses = ['collection = $1'];
  const params = [collection];
  if (status) {
    params.push(status);
    clauses.push(`status = $${params.length}`);
  }
  if (q) {
    params.push(`%${String(q).trim()}%`);
    clauses.push(`(title ILIKE $${params.length} OR slug ILIKE $${params.length})`);
  }
  const { rows } = await query(
    `SELECT id, collection, slug, title, status, revision, draft_content AS content, updated_at, published_at FROM cms_records WHERE ${clauses.join(' AND ')} ORDER BY updated_at DESC`,
    params
  );
  res.json({ records: rows, total: rows.length });
});

router.post('/collections/:collection', requireCmsOrigin, async (req, res) => {
  const { collection } = req.params;
  const content = req.body?.content || {};
  const id = randomUUID();
  const title = content.name || content.title || `${collection} ${id.slice(0, 6)}`;
  const slug = content.slug || id.slice(0, 8);
  const { rows } = await query(
    `INSERT INTO cms_records (id, collection, slug, title, status, revision, draft_content) VALUES ($1, $2, $3, $4, 'draft', 1, $5::jsonb) RETURNING *`,
    [id, collection, slug, title, JSON.stringify(content)]
  );
  await query(
    `INSERT INTO cms_record_history (collection, record_id, revision, action, actor, content) VALUES ($1, $2, 1, 'created', $3, $4::jsonb)`,
    [collection, id, req.cmsUser.email, JSON.stringify(content)]
  );
  const r = rows[0];
  res.status(201).json({ id: r.id, collection: r.collection, slug: r.slug, title: r.title, status: r.status, revision: r.revision, content: r.draft_content });
});

router.get('/collections/:collection/:id', async (req, res) => {
  const { collection, id } = req.params;
  await syncCollectionFromLive(collection);
  const { rows } = await query(`SELECT * FROM cms_records WHERE collection = $1 AND id = $2`, [collection, id]);
  if (!rows[0]) throw E.notFound('Record not found.');
  const r = rows[0];
  res.json({
    id: r.id,
    collection: r.collection,
    slug: r.slug,
    title: r.title,
    status: r.status,
    revision: r.revision,
    content: r.draft_content || {},
    publishedContent: r.published_content || null,
    updatedAt: r.updated_at,
    publishedAt: r.published_at,
  });
});

router.put('/collections/:collection/:id/draft', requireCmsOrigin, async (req, res) => {
  const { collection, id } = req.params;
  const { expectedRevision, content } = req.body || {};
  const result = await tx(async (client) => {
    const { rows } = await client.query(`SELECT * FROM cms_records WHERE collection = $1 AND id = $2 FOR UPDATE`, [collection, id]);
    if (!rows[0]) throw E.notFound('Record not found.');
    const current = rows[0];
    checkRevision(expectedRevision, current.revision);
    const nextStatus = current.published_content ? 'live_edits' : 'draft';
    const title = content?.name || content?.title || current.title;
    const slug = content?.slug || current.slug;
    const { rows: updated } = await client.query(
      `UPDATE cms_records SET draft_content = $3::jsonb, title = $4, slug = $5, status = $6, revision = revision + 1, updated_at = now() WHERE collection = $1 AND id = $2 RETURNING *`,
      [collection, id, JSON.stringify(content || {}), title, slug, nextStatus]
    );
    await client.query(
      `INSERT INTO cms_record_history (collection, record_id, revision, action, actor, content) VALUES ($1, $2, $3, 'draft_saved', $4, $5::jsonb)`,
      [collection, id, updated[0].revision, req.cmsUser.email, JSON.stringify(content || {})]
    );
    return updated[0];
  });
  res.json({ id: result.id, collection: result.collection, status: result.status, revision: result.revision, content: result.draft_content, updatedAt: result.updated_at });
});

router.post('/collections/:collection/:id/publish', requireCmsOrigin, async (req, res) => {
  const { collection, id } = req.params;
  const { expectedRevision } = req.body || {};
  const result = await tx(async (client) => {
    const { rows } = await client.query(`SELECT * FROM cms_records WHERE collection = $1 AND id = $2 FOR UPDATE`, [collection, id]);
    if (!rows[0]) throw E.notFound('Record not found.');
    checkRevision(expectedRevision, rows[0].revision);
    const { rows: updated } = await client.query(
      `UPDATE cms_records SET published_content = draft_content, status = 'live', revision = revision + 1, published_at = now(), updated_at = now() WHERE collection = $1 AND id = $2 RETURNING *`,
      [collection, id]
    );
    await client.query(
      `INSERT INTO cms_record_history (collection, record_id, revision, action, actor, content) VALUES ($1, $2, $3, 'published', $4, $5::jsonb)`,
      [collection, id, updated[0].revision, req.cmsUser.email, JSON.stringify(updated[0].published_content || {})]
    );
    return updated[0];
  });
  res.json({ id: result.id, collection: result.collection, status: result.status, revision: result.revision, content: result.draft_content, publishedAt: result.published_at });
});

router.post('/collections/:collection/:id/archive', requireCmsOrigin, async (req, res) => {
  const { collection, id } = req.params;
  const { expectedRevision } = req.body || {};
  const result = await tx(async (client) => {
    const { rows } = await client.query(`SELECT * FROM cms_records WHERE collection = $1 AND id = $2 FOR UPDATE`, [collection, id]);
    if (!rows[0]) throw E.notFound('Record not found.');
    checkRevision(expectedRevision, rows[0].revision);
    const { rows: updated } = await client.query(
      `UPDATE cms_records SET status = 'archived', revision = revision + 1, updated_at = now() WHERE collection = $1 AND id = $2 RETURNING *`,
      [collection, id]
    );
    await client.query(
      `INSERT INTO cms_record_history (collection, record_id, revision, action, actor, content) VALUES ($1, $2, $3, 'archived', $4, '{}'::jsonb)`,
      [collection, id, updated[0].revision, req.cmsUser.email]
    );
    return updated[0];
  });
  res.json({ id: result.id, collection: result.collection, status: result.status, revision: result.revision });
});

router.get('/collections/:collection/:id/history', async (req, res) => {
  const { rows } = await query(
    `SELECT id, revision, action, actor, created_at FROM cms_record_history WHERE collection = $1 AND record_id = $2 ORDER BY created_at DESC LIMIT 50`,
    [req.params.collection, req.params.id]
  );
  res.json({ history: rows });
});

router.put('/collections/markets/:id/pricing', requireCmsOrigin, async (req, res) => {
  const { id } = req.params;
  const { expectedRevision, points } = req.body || {};
  const result = await tx(async (client) => {
    const { rows } = await client.query(`SELECT * FROM cms_records WHERE collection = 'markets' AND id = $1 FOR UPDATE`, [id]);
    if (!rows[0]) throw E.notFound('Market not found.');
    checkRevision(expectedRevision, rows[0].revision);
    const nextContent = { ...(rows[0].draft_content || {}), priceHistory: points || [] };
    const { rows: updated } = await client.query(
      `UPDATE cms_records SET draft_content = $2::jsonb, revision = revision + 1, updated_at = now() WHERE collection = 'markets' AND id = $1 RETURNING *`,
      [id, JSON.stringify(nextContent)]
    );
    return updated[0];
  });
  res.json({ id: result.id, revision: result.revision, points: result.draft_content.priceHistory || [] });
});

// ---- Lookup -----------------------------------------------------------------
router.get('/lookup/:target', async (req, res) => {
  const { target } = req.params;
  const q = String(req.query.q || '').trim();
  const id = req.query.id ? String(req.query.id) : null;
  const map = { developers: 'builders', builders: 'builders', micro_markets: 'markets', markets: 'markets', projects: 'projects', issues: 'issues', articles: 'articles' };
  const collection = map[target] || target;
  await syncCollectionFromLive(collection);

  if (id) {
    const { rows } = await query(`SELECT id, title AS label, slug FROM cms_records WHERE collection = $1 AND id = $2`, [collection, id]);
    return res.json({ items: rows });
  }
  const params = [collection];
  let where = 'collection = $1';
  if (q) {
    params.push(`%${q}%`);
    where += ` AND (title ILIKE $2 OR slug ILIKE $2)`;
  }
  const { rows } = await query(`SELECT id, title AS label, slug FROM cms_records WHERE ${where} ORDER BY title LIMIT 30`, params);
  res.json({ items: rows });
});

// ---- Media ------------------------------------------------------------------
router.get('/media', async (req, res) => {
  const q = String(req.query.q || '').trim();
  const params = [];
  let where = '1=1';
  if (q) {
    params.push(`%${q}%`);
    where = `(filename ILIKE $1 OR alt ILIKE $1 OR caption ILIKE $1)`;
  }
  const { rows } = await query(
    `SELECT id, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes", url, alt, caption, created_at AS "createdAt" FROM cms_media WHERE ${where} ORDER BY created_at DESC LIMIT 100`,
    params
  );
  res.json({ items: rows });
});

router.post('/media', requireCmsOrigin, express.raw({ type: '*/*', limit: '10mb' }), async (req, res) => {
  const id = randomUUID();
  const contentType = req.get('Content-Type') || '';
  let filename = 'upload.bin';
  let mimeType = 'application/octet-stream';
  let fileBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');

  if (contentType.includes('multipart/form-data')) {
    const boundaryMatch = contentType.match(/boundary=([^;]+)/);
    if (boundaryMatch) {
      const raw = fileBuffer.toString('latin1');
      const nameMatch = raw.match(/filename="([^"]+)"/);
      if (nameMatch) filename = nameMatch[1];
      const typeMatch = raw.match(/Content-Type:\s*([^\r\n]+)/i);
      if (typeMatch) mimeType = typeMatch[1].trim();
      const headerEnd = raw.indexOf('\r\n\r\n');
      const boundaryEnd = raw.lastIndexOf(`--${boundaryMatch[1]}`);
      if (headerEnd !== -1 && boundaryEnd > headerEnd + 4) {
        fileBuffer = Buffer.from(raw.slice(headerEnd + 4, boundaryEnd - 2), 'latin1');
      }
    }
  } else if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) {
    filename = req.body.filename || filename;
    mimeType = req.body.mimeType || mimeType;
  }

  const url = `/api/cms/media/${id}/file`;
  const { rows } = await query(
    `INSERT INTO cms_media (id, filename, mime_type, size_bytes, url, data) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes", url, alt, caption, created_at AS "createdAt"`,
    [id, filename, mimeType, fileBuffer.length, url, fileBuffer]
  );
  res.status(201).json(rows[0]);
});

router.put('/media/:id', requireCmsOrigin, async (req, res) => {
  const { alt = '', caption = '' } = req.body || {};
  const { rows } = await query(
    `UPDATE cms_media SET alt = $2, caption = $3, updated_at = now() WHERE id = $1 RETURNING id, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes", url, alt, caption, updated_at AS "updatedAt"`,
    [req.params.id, alt, caption]
  );
  if (!rows[0]) throw E.notFound('Media not found.');
  res.json(rows[0]);
});

module.exports = router;
