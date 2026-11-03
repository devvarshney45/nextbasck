'use strict';

/** Public, non-personal GET responses can be cached briefly by the CDN and browsers. */
const publicCache = (seconds = 60) => (_req, res, next) => {
  res.set('Cache-Control', `public, max-age=${seconds}, stale-while-revalidate=${seconds * 5}`);
  next();
};

const noStore = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

module.exports = { publicCache, noStore };
