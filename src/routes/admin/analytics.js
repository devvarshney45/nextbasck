'use strict';

const router = require('express').Router();
const { noStore } = require('../../middleware/cache');
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const adminAnalytics = require('../../services/adminAnalytics');

router.get(['/analytics', '/analytics/dashboard'], requireAdmin, requireRole('analyst'), noStore, async (_req, res) => {
  const metrics = await adminAnalytics.getDashboardMetrics();
  res.json(metrics);
});

module.exports = router;
