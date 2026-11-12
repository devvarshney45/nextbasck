'use strict';

const { pool } = require('../db/pool');
const env = require('../config/env');

function escapeXml(unsafe) {
  if (unsafe === null || unsafe === undefined) return '';
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function formatDate(d) {
  if (!d) return new Date().toISOString().split('T')[0];
  try {
    return new Date(d).toISOString().split('T')[0];
  } catch (_) {
    return new Date().toISOString().split('T')[0];
  }
}

/**
 * Generates dynamic XML sitemap conforming to sitemaps.org protocol (PRD Section 14).
 */
async function generateSitemapXml() {
  const baseUrl = (env.PUBLIC_BASE_URL || 'https://nextmillion.in').replace(/\/+$/, '');

  const [projectsRes, devsRes, marketsRes, issuesRes, articlesRes] = await Promise.all([
    pool.query(`SELECT slug, created_at FROM projects WHERE published = true ORDER BY created_at DESC`),
    pool.query(`SELECT slug FROM developers WHERE status = 'active' ORDER BY name ASC`),
    pool.query(`SELECT slug FROM micro_markets ORDER BY name ASC`),
    pool.query(`SELECT slug, COALESCE(published_at, created_at) AS updated_at FROM magazine_issues WHERE is_published = true ORDER BY COALESCE(published_at, created_at) DESC`),
    pool.query(`SELECT slug, published_at, updated_at FROM articles WHERE status = 'published' AND published_at IS NOT NULL ORDER BY published_at DESC`),
  ]);

  const urls = [];

  // Core Static Routes (PRD Section 4 Sitemap & Section 14)
  const staticRoutes = [
    { loc: '/', changefreq: 'daily', priority: '1.0' },
    { loc: '/listings', changefreq: 'daily', priority: '0.9' },
    { loc: '/request', changefreq: 'weekly', priority: '0.9' },
    { loc: '/builders', changefreq: 'daily', priority: '0.8' },
    { loc: '/score', changefreq: 'weekly', priority: '0.8' },
    { loc: '/leaderboard', changefreq: 'daily', priority: '0.8' },
    { loc: '/markets', changefreq: 'daily', priority: '0.8' },
    { loc: '/tools', changefreq: 'weekly', priority: '0.7' },
    { loc: '/tools/compare', changefreq: 'weekly', priority: '0.7' },
    { loc: '/tools/appreciation-calculator', changefreq: 'weekly', priority: '0.7' },
    { loc: '/magazine', changefreq: 'daily', priority: '0.7' },
    { loc: '/ask-the-founder', changefreq: 'daily', priority: '0.7' },
    { loc: '/developers', changefreq: 'monthly', priority: '0.6' },
    { loc: '/sample-report', changefreq: 'weekly', priority: '0.7' },
    { loc: '/methodology', changefreq: 'monthly', priority: '0.6' },
    { loc: '/independence-policy', changefreq: 'monthly', priority: '0.6' },
    { loc: '/about', changefreq: 'monthly', priority: '0.6' },
    { loc: '/pricing', changefreq: 'weekly', priority: '0.6' },
    { loc: '/legal/terms', changefreq: 'monthly', priority: '0.5' },
    { loc: '/legal/privacy', changefreq: 'monthly', priority: '0.5' },
    { loc: '/legal/disclaimer', changefreq: 'monthly', priority: '0.5' },
  ];

  for (const route of staticRoutes) {
    urls.push({
      loc: `${baseUrl}${route.loc}`,
      lastmod: formatDate(new Date()),
      changefreq: route.changefreq,
      priority: route.priority,
    });
  }

  // Projects
  for (const p of projectsRes.rows) {
    urls.push({
      loc: `${baseUrl}/projects/${encodeURIComponent(p.slug)}`,
      lastmod: formatDate(p.created_at),
      changefreq: 'weekly',
      priority: '0.8',
    });
  }

  // Builders / Developers
  for (const d of devsRes.rows) {
    urls.push({
      loc: `${baseUrl}/builders/${encodeURIComponent(d.slug)}`,
      lastmod: formatDate(new Date()),
      changefreq: 'weekly',
      priority: '0.7',
    });
  }

  // Micro-Markets
  for (const m of marketsRes.rows) {
    urls.push({
      loc: `${baseUrl}/markets/${encodeURIComponent(m.slug)}`,
      lastmod: formatDate(new Date()),
      changefreq: 'weekly',
      priority: '0.7',
    });
  }

  // Magazine Issues
  for (const issue of issuesRes.rows) {
    urls.push({
      loc: `${baseUrl}/magazine/issues/${encodeURIComponent(issue.slug)}`,
      lastmod: formatDate(issue.updated_at),
      changefreq: 'monthly',
      priority: '0.6',
    });
  }

  // Magazine Articles
  for (const art of articlesRes.rows) {
    urls.push({
      loc: `${baseUrl}/magazine/articles/${encodeURIComponent(art.slug)}`,
      lastmod: formatDate(art.updated_at || art.published_at),
      changefreq: 'monthly',
      priority: '0.6',
    });
  }

  const xmlEntries = urls
    .map(
      (u) => `  <url>
    <loc>${escapeXml(u.loc)}</loc>
    <lastmod>${u.lastmod}</lastmod>
    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`
    )
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${xmlEntries}
</urlset>`;
}

/**
 * Generates robots.txt with search-engine crawling instructions and sitemap link.
 */
function generateRobotsTxt() {
  const baseUrl = (env.PUBLIC_BASE_URL || 'https://nextmillion.in').replace(/\/+$/, '');
  return `# NextMillion Realty robots.txt (PRD Section 14)
User-agent: *
Allow: /
Disallow: /admin/
Disallow: /api/admin/
Disallow: /account/
Disallow: /api/account/

Sitemap: ${baseUrl}/sitemap.xml
`;
}

/**
 * Generates Schema.org JSON-LD structured data for rich snippets (PRD Section 14).
 */
async function getStructuredData(type, slug) {
  const baseUrl = (env.PUBLIC_BASE_URL || 'https://nextmillion.in').replace(/\/+$/, '');

  if (type === 'organization') {
    return {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: 'NextMillion Realty',
      url: baseUrl,
      logo: `${baseUrl}/assets/logo.png`,
      description: 'Independent Gurgaon luxury real estate intelligence, ratings, and analytics.',
      founder: {
        '@type': 'Person',
        name: 'Founder, NextMillion Realty',
      },
      sameAs: [],
    };
  }

  if (type === 'project' && slug) {
    const { rows } = await pool.query(
      `SELECT p.id, p.slug, p.name, p.rera_number, p.launch_date, p.promised_possession_date,
              d.name AS developer_name, mm.name AS micro_market_name,
              sc.total, sc.grade
       FROM projects p
       JOIN developers d ON d.id = p.developer_id
       LEFT JOIN micro_markets mm ON mm.id = p.micro_market_id
       LEFT JOIN LATERAL (
         SELECT total, grade FROM nextmillion_scores WHERE subject_type = 'project' AND subject_id = p.id AND is_current = true LIMIT 1
       ) sc ON true
       WHERE p.slug = $1 AND p.published = true`,
      [slug]
    );

    const p = rows[0];
    if (!p) return null;

    return {
      '@context': 'https://schema.org',
      '@type': 'RealEstateListing',
      name: p.name,
      url: `${baseUrl}/projects/${p.slug}`,
      description: `${p.name} in ${p.micro_market_name || 'Gurgaon'} by ${p.developer_name}. Independent NextMillion Score: ${p.total ?? 'Pending'} (Grade ${p.grade ?? 'N/A'}).`,
      provider: {
        '@type': 'Organization',
        name: p.developer_name,
      },
      identifier: p.rera_number || undefined,
    };
  }

  if (type === 'article' && slug) {
    const { rows } = await pool.query(
      `SELECT a.title, a.slug, a.excerpt, a.published_at, a.updated_at
       FROM articles a
       WHERE a.slug = $1 AND a.status = 'published'`,
      [slug]
    );

    const art = rows[0];
    if (!art) return null;

    return {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: art.title,
      description: art.excerpt,
      url: `${baseUrl}/magazine/articles/${art.slug}`,
      datePublished: art.published_at,
      dateModified: art.updated_at || art.published_at,
      author: {
        '@type': 'Organization',
        name: 'NextMillion Research Team',
      },
      publisher: {
        '@type': 'Organization',
        name: 'NextMillion Realty',
        url: baseUrl,
      },
    };
  }

  return null;
}

module.exports = {
  generateSitemapXml,
  generateRobotsTxt,
  getStructuredData,
};
