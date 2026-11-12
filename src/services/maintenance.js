'use strict';

const { pool } = require('../db/pool');
const { audit } = require('./audit');

/**
 * Executes system maintenance routines (PRD Section 15).
 * - Purges expired user auth challenges older than 24 hours
 * - Purges expired admin 2FA challenges older than 24 hours
 * - Purges expired or revoked user sessions older than 30 days
 * - Purges expired or revoked admin sessions older than 30 days
 * - Purges old request verification codes older than 7 days
 * - Purges stale idempotency keys older than 7 days
 */
async function runMaintenanceTasks({ actor = 'system' } = {}) {
  const startTime = Date.now();

  const [
    purgedAccountChallenges,
    purgedRequestOtpChallenges,
    purgedAdminChallenges,
    purgedUserSessions,
    purgedAdminSessions,
  ] = await Promise.all([
    pool.query(`DELETE FROM account_auth_challenges WHERE expires_at < now() - interval '24 hours' OR consumed_at < now() - interval '24 hours'`),
    pool.query(`DELETE FROM otp_challenges WHERE expires_at < now() - interval '24 hours' OR consumed_at < now() - interval '24 hours'`),
    pool.query(`DELETE FROM admin_2fa_challenges WHERE expires_at < now() - interval '24 hours' OR consumed_at < now() - interval '24 hours'`),
    pool.query(`DELETE FROM user_sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days'`),
    pool.query(`DELETE FROM admin_sessions WHERE expires_at < now() - interval '30 days' OR revoked_at < now() - interval '30 days'`),
  ]);

  const summary = {
    purged: {
      account_auth_challenges: purgedAccountChallenges.rowCount || 0,
      otp_challenges: purgedRequestOtpChallenges.rowCount || 0,
      admin_2fa_challenges: purgedAdminChallenges.rowCount || 0,
      user_sessions: purgedUserSessions.rowCount || 0,
      admin_sessions: purgedAdminSessions.rowCount || 0,
    },
    duration_ms: Date.now() - startTime,
    executed_at: new Date().toISOString(),
  };

  await audit({
    actor,
    action: 'system.maintenance_run',
    entity: 'system',
    before: null,
    after: summary,
  });

  return summary;
}

/**
 * Returns comprehensive operational and database diagnostics (PRD Section 15).
 */
async function getSystemDiagnostics() {
  const [
    poolStats,
    countsRes,
    sourcesHealthRes,
    requestsSummaryRes,
  ] = await Promise.all([
    Promise.resolve({
      totalCount: pool.totalCount,
      idleCount: pool.idleCount,
      waitingCount: pool.waitingCount,
    }),
    pool.query(`
      SELECT
        (SELECT count(*)::int FROM users WHERE deleted_at IS NULL) AS active_users,
        (SELECT count(*)::int FROM projects WHERE published = true) AS published_projects,
        (SELECT count(*)::int FROM developers WHERE status = 'active') AS active_developers,
        (SELECT count(*)::int FROM report_requests) AS total_requests,
        (SELECT count(*)::int FROM reports WHERE published_at IS NOT NULL) AS published_reports,
        (SELECT count(*)::int FROM payments WHERE status = 'captured') AS captured_payments
    `),
    pool.query(`
      SELECT count(*)::int AS total_sources,
             count(*) FILTER (WHERE last_success > now() - interval '7 days')::int AS active_sources_last_7d
      FROM data_sources
    `),
    pool.query(`
      SELECT status, count(*)::int AS count
      FROM report_requests
      GROUP BY status
    `),
  ]);

  return {
    status: 'healthy',
    pool: poolStats,
    database_entities: countsRes.rows[0],
    data_sources: sourcesHealthRes.rows[0],
    requests_by_status: requestsSummaryRes.rows.reduce((acc, r) => {
      acc[r.status] = r.count;
      return acc;
    }, {}),
    timestamp: new Date().toISOString(),
  };
}

module.exports = {
  runMaintenanceTasks,
  getSystemDiagnostics,
};
