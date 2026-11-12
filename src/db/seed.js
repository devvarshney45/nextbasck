'use strict';

const env = require('../config/env');
const { pool } = require('./pool');
const { migrate } = require('./migrate');
const { seedConfig } = require('./seedConfig');
const { seedDemo } = require('./seedDemo');
const { seedAdmin } = require('./seedAdmin');

async function main() {
  const configOnly = process.argv.includes('--config-only');
  await migrate();
  const keys = await seedConfig();
  console.log(keys.length ? `Config seeded: ${keys.join(', ')}` : 'Config already present.');
  const admins = await seedAdmin();
  console.log(`Admin accounts seeded: ${admins.length}`);
  if (configOnly) return;
  if (env.isProd) throw new Error('Refusing to load DEMO data in production. Use --config-only.');
  const { rows } = await pool.query('SELECT count(*)::int AS n FROM projects');
  if (rows[0].n > 0) {
    console.log('Projects already exist; demo seed only runs on an empty database.');
    return;
  }
  const res = await seedDemo();
  console.log('Demo data loaded. Scores:', res);
}

if (require.main === module) {
  main()
    .then(() => pool.end())
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
