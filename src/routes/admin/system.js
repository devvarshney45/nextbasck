'use strict';

const router = require('express').Router();
const { requireAdmin, requireRole } = require('../../middleware/adminAuth');
const { noStore } = require('../../middleware/cache');
const maintenance = require('../../services/maintenance');

// GET /api/admin/system/health — System diagnostics (all admin roles)
router.get('/health', requireAdmin, noStore, async (_req, res) => {
  const diagnostics = await maintenance.getSystemDiagnostics();
  res.json(diagnostics);
});

// POST /api/admin/system/maintenance — Run maintenance cleanup (founder only)
router.post('/maintenance', requireAdmin, requireRole('founder'), noStore, async (req, res, next) => {
  try {
    const result = await maintenance.runMaintenanceTasks({ actor: req.admin.email });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
