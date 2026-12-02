'use strict';

const rateLimit = require('express-rate-limit');
const env = require('../config/env');

function limiter({ windowMs, limit, code = 'RATE_LIMITED', message = 'Too many requests. Please slow down and try again shortly.' }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => !env.RATE_LIMIT_ENABLED,
    handler: (_req, res) => res.status(429).json({ error: { code, message } }),
  });
}

module.exports = {
  general: limiter({ windowMs: 60_000, limit: 240 }),
  // submitting a request / correction: per IP
  submit: limiter({ windowMs: 15 * 60_000, limit: 20, message: 'Too many submissions from this network. Please try again later.' }),
  // checking a one-time code: per IP (per-code attempts are also capped in the database)
  verify: limiter({ windowMs: 15 * 60_000, limit: 40, message: 'Too many verification attempts. Please try again later.' }),
  heavyRead: limiter({ windowMs: 60_000, limit: 60 }),
  cmsLogin: limiter({ windowMs: 15 * 60_000, limit: 8, message: 'Too many sign-in attempts. Please try again later.' }),
};
