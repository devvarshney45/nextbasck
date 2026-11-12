'use strict';

require('dotenv').config();
const { pool } = require('../src/db/pool');
const { runMaintenanceTasks, getSystemDiagnostics } = require('../src/services/maintenance');

async function main() {
  console.log('Running NextMillion Realty maintenance tasks...');
  try {
    const diag = await getSystemDiagnostics();
    console.log('System diagnostics:', JSON.stringify(diag, null, 2));

    const result = await runMaintenanceTasks({ actor: 'cli:maintenance' });
    console.log('Maintenance completed successfully:', JSON.stringify(result, null, 2));
  } catch (err) {
    console.error('Maintenance task failed:', err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main();
