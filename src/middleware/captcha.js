'use strict';

const env = require('../config/env');
const { E } = require('../lib/errors');

async function verifyToken(token, ip) {
  if (env.CAPTCHA_PROVIDER === 'none') return true;
  if (!token) return false;
  try {
    const body = new URLSearchParams({ secret: env.CAPTCHA_SECRET, response: token });
    if (ip) body.set('remoteip', ip);
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body,
      signal: AbortSignal.timeout(5000),
    });
    const data = await res.json();
    return data.success === true;
  } catch (_) {
    return false;
  }
}

/** Express middleware: requires body.captcha_token to pass the configured provider. */
async function requireCaptcha(req, _res, next) {
  const ok = await verifyToken(req.body && req.body.captcha_token, req.ip);
  if (!ok) return next(E.badRequest('Please complete the bot check and try again.', 'CAPTCHA_FAILED'));
  next();
}

module.exports = { requireCaptcha, verifyToken };
