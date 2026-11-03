'use strict';

const { z } = require('zod');
const { E } = require('./errors');

/** Validate req.body / req.query / req.params with zod. Results land on req.valid. */
function validate({ body, query, params } = {}) {
  return (req, _res, next) => {
    req.valid = req.valid || {};
    const parts = { body, query, params };
    const issues = [];
    for (const [where, schema] of Object.entries(parts)) {
      if (!schema) continue;
      const r = schema.safeParse(req[where]);
      if (r.success) req.valid[where] = r.data;
      else
        for (const i of r.error.issues)
          issues.push({ in: where, field: i.path.join('.'), message: i.message });
    }
    if (issues.length) return next(E.badRequest('Some fields are invalid.', 'VALIDATION_FAILED', issues));
    next();
  };
}

/** Comma separated list -> array of trimmed non-empty strings. */
const csv = (max = 20) =>
  z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []))
    .pipe(z.array(z.string().max(120)).max(max));

const pagination = (defaultSize = 12, maxSize = 50) => ({
  page: z.coerce.number().int().min(1).max(10000).default(1),
  page_size: z.coerce.number().int().min(1).max(maxSize).default(defaultSize),
});

function pageMeta(page, pageSize, total) {
  return { page, page_size: pageSize, total, total_pages: Math.max(1, Math.ceil(total / pageSize)) };
}

module.exports = { validate, csv, pagination, pageMeta };
