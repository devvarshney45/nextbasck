'use strict';

const { pool } = require('../db/pool');
const { getDataFreshnessReport } = require('./adminDataSources');

/**
 * Analytics and operational reporting dashboard (PRD 12 Module 10 & PRD 14).
 */
async function getDashboardMetrics() {
  const [
    requestCounts,
    revenueStats,
    turnaroundStats,
    eventsSummary,
    freshness,
  ] = await Promise.all([
    pool.query(`
      SELECT
        count(*)::int AS total_requests,
        count(*) FILTER (WHERE status = 'requested')::int AS requested,
        count(*) FILTER (WHERE status = 'verified')::int AS verified,
        count(*) FILTER (WHERE status = 'awaiting_payment')::int AS awaiting_payment,
        count(*) FILTER (WHERE status = 'in_research')::int AS in_research,
        count(*) FILTER (WHERE status = 'in_review')::int AS in_review,
        count(*) FILTER (WHERE status = 'ready')::int AS ready,
        count(*) FILTER (WHERE status = 'delivered')::int AS delivered,
        count(*) FILTER (WHERE status = 'closed')::int AS closed,
        count(*) FILTER (WHERE free_flag = true)::int AS free_reports,
        count(*) FILTER (WHERE free_flag = false)::int AS paid_requests
      FROM report_requests
    `),
    pool.query(`
      SELECT
        COALESCE(sum(amount_paise) FILTER (WHERE status = 'captured'), 0)::bigint AS gross_paise,
        COALESCE(sum(refund_amount_paise) FILTER (WHERE status = 'refunded'), 0)::bigint AS refund_paise,
        count(*) FILTER (WHERE status = 'captured')::int AS captured_count,
        count(*) FILTER (WHERE status = 'refunded')::int AS refunded_count,
        count(*) FILTER (WHERE status = 'failed')::int AS failed_count
      FROM payments
    `),
    pool.query(`
      SELECT
        count(*)::int AS delivered_count,
        round(avg(EXTRACT(EPOCH FROM (rep.published_at - rr.created_at)) / 3600)::numeric, 1) AS avg_turnaround_hours,
        round(min(EXTRACT(EPOCH FROM (rep.published_at - rr.created_at)) / 3600)::numeric, 1) AS min_turnaround_hours,
        round(max(EXTRACT(EPOCH FROM (rep.published_at - rr.created_at)) / 3600)::numeric, 1) AS max_turnaround_hours
      FROM report_requests rr
      JOIN reports rep ON rep.request_id = rr.id AND rep.published_at IS NOT NULL
      WHERE rr.status = 'delivered'
    `),
    pool.query(`
      SELECT name, count(*)::int AS count
      FROM analytics_events
      GROUP BY name
      ORDER BY count DESC
      LIMIT 20
    `),
    getDataFreshnessReport(),
  ]);

  const req = requestCounts.rows[0];
  const rev = revenueStats.rows[0];
  const turn = turnaroundStats.rows[0];

  const grossInr = Math.round(Number(rev.gross_paise) / 100);
  const refundInr = Math.round(Number(rev.refund_paise) / 100);
  const netInr = grossInr - refundInr;

  const totalReq = req.total_requests;
  const verifiedReq = totalReq - req.requested;
  const paidCompleted = rev.captured_count;

  return {
    funnel: {
      total_requests: totalReq,
      verified_requests: verifiedReq,
      free_reports: req.free_reports,
      paid_requests: req.paid_requests,
      payments_captured: paidCompleted,
      reports_delivered: req.delivered,
      verification_rate_pct: totalReq ? Math.round((verifiedReq / totalReq) * 100) : 0,
      delivery_rate_pct: totalReq ? Math.round((req.delivered / totalReq) * 100) : 0,
      statuses: req,
    },
    revenue: {
      gross_inr: grossInr,
      refunded_inr: refundInr,
      net_inr: netInr,
      captured_transactions: rev.captured_count,
      refunded_transactions: rev.refunded_count,
      failed_transactions: rev.failed_count,
      avg_order_value_inr: rev.captured_count ? Math.round(grossInr / rev.captured_count) : 0,
    },
    turnaround_time: {
      reports_evaluated: turn.delivered_count || 0,
      avg_hours: Number(turn.avg_turnaround_hours || 0),
      min_hours: Number(turn.min_turnaround_hours || 0),
      max_hours: Number(turn.max_turnaround_hours || 0),
    },
    freshness_overview: {
      total_markets: freshness.total_markets,
      fresh_markets: freshness.fresh_markets_count,
      stale_markets: freshness.stale_markets_count,
      unpriced_markets: freshness.unpriced_markets_count,
    },
    top_events: eventsSummary.rows,
  };
}

module.exports = {
  getDashboardMetrics,
};
