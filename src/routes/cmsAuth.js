'use strict';

const { randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const router = require('express').Router();
const { z } = require('zod');
const env = require('../config/env');
const { query, tx } = require('../db/pool');
const { validate } = require('../lib/http');
const { E } = require('../lib/errors');
const { noStore } = require('../middleware/cache');
const { cmsLogin } = require('../middleware/rateLimit');
const {
  cookieName, cookieOptions, requireCmsConfiguration, requireCmsOrigin, requireCmsSession, readSessionHash, sessionHash,
} = require('../middleware/cmsAuth');

const deriveKey = promisify(scrypt);
const sessionSeconds = 8 * 60 * 60;

router.use(noStore, requireCmsConfiguration);

router.post('/login', requireCmsOrigin, cmsLogin, validate({ body: z.object({
  email: z.string().trim().toLowerCase().max(254).email(),
  password: z.string().min(1).max(256),
}) }), async (req, res) => {
  const { email, password } = req.valid.body;
  const [salt, hexHash] = env.CMS_ADMIN_PASSWORD_HASH.split(':');
  const actual = await deriveKey(password, Buffer.from(salt, 'hex'), 64);
  const matches = timingSafeEqual(actual, Buffer.from(hexHash, 'hex'));
  if (!matches || email !== env.CMS_ADMIN_EMAIL) {
    throw E.unauthorized('Invalid email or password.', 'CMS_INVALID_CREDENTIALS');
  }

  const token = randomBytes(32).toString('hex');
  await tx(async (client) => {
    await client.query('DELETE FROM cms_sessions WHERE expires_at <= now() OR token_hash = $1', [readSessionHash(req)]);
    await client.query(
      "INSERT INTO cms_sessions (token_hash, expires_at) VALUES ($1, now() + $2 * interval '1 second')",
      [sessionHash(token), sessionSeconds]
    );
  });
  res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionSeconds * 1000 });
  res.json({ user: { email: env.CMS_ADMIN_EMAIL } });
});

router.get('/session', requireCmsSession, (req, res) => {
  res.json({ user: req.cmsUser });
});

router.post('/logout', requireCmsOrigin, async (req, res) => {
  const hash = readSessionHash(req);
  if (hash) await query('DELETE FROM cms_sessions WHERE token_hash = $1', [hash]);
  res.clearCookie(cookieName, cookieOptions).sendStatus(204);
});

module.exports = router;
