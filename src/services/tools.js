'use strict';

/** Tools Hub (spec 6.8). The list of tools and their descriptions is configuration, not code. */

const config = require('./configService');

async function toolsList() {
  const { tools } = await config.get('tools');
  return tools.map((t) => ({
    slug: t.slug,
    title: t.title,
    description: t.description,
    path: t.path,
    available: t.slug === 'appreciation-calculator' || t.available !== false,
  }));
}

module.exports = { toolsList };
