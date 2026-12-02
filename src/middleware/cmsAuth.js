'use strict';

const { createHash } = require('node:crypto');
const env = require('../config/env');
const { query } = require('../db/pool');
const { E } = require('../lib/errors');

const cookieName = 'nm_cms_session';
const cookieOptions = { httpOnly: true, secure: env.isProd, sameSite: 'strict', path: '/api/cms' };

function requireCmsConfiguration(_req, _res, next) {
  if (!env.CMS_ADMIN_EMAIL) throw E.unavailable('CMS sign-in is not configured.', 'CMS_UNAVAILABLE');
  next();
}

function requireCmsOrigin(req, _res, next) {
  if (req.get('Origin') !== env.CMS_ADMIN_ORIGIN) throw E.forbidden('Invalid request origin.');
  next();
}

function sessionHash(token) {
  // A change to either credential invalidates earlier sessions.
  return createHash('sha256').update(JSON.stringify([
    env.CMS_ADMIN_EMAIL, env.CMS_ADMIN_PASSWORD_HASH, token,
  ])).digest('hex');
}

function readSessionHash(req) {
  const cookie = (req.get('Cookie') || '').split(';').map((value) => value.trim())
    .find((value) => value.startsWith(cookieName + '='));
  const token = cookie?.slice(cookieName.length + 1);
  return token && /^[0-9a-f]{64}$/.test(token) ? sessionHash(token) : null;
}

async function requireCmsSession(req, _res, next) {
  const hash = readSessionHash(req);
  if (env.CMS_ADMIN_EMAIL && hash) {
    const { rowCount } = await query(
      'SELECT 1 FROM cms_sessions WHERE token_hash = $1 AND expires_at > now()', [hash]
    );
    if (rowCount) {
      req.cmsUser = { email: env.CMS_ADMIN_EMAIL };
      next();
      return;
    }
  }
  throw E.unauthorized('Sign in to the CMS to continue.');
}

module.exports = {
  cookieName, cookieOptions, requireCmsConfiguration, requireCmsOrigin, requireCmsSession, readSessionHash, sessionHash,
};
