'use strict';

const env = require('./src/config/env');
const { createApp } = require('./src/app');
const { migrate } = require('./src/db/migrate');
const { seedConfig } = require('./src/db/seedConfig');
const { pool } = require('./src/db/pool');

async function main() {
  const ran = await migrate();
  if (ran.length) console.log(`Applied migrations: ${ran.join(', ')}`);

  const seeded = await seedConfig();
  if (seeded.length) console.log(`Seeded config: ${seeded.join(', ')}`);

  const app = createApp();
  const server = app.listen(env.PORT, () => console.log(`NextMillion API listening on :${env.PORT} (${env.NODE_ENV})`));

  const shutdown = (signal) => {
    console.log(`${signal} received, shutting down`);
    server.close(() => pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
