'use strict';

const { E } = require('../lib/errors');
const adminAuth = require('../services/adminAuth');

/**
 * Middleware: Requires a valid Admin Session Bearer Token.
 */
async function requireAdmin(req, _res, next) {
  try {
    const authHeader = req.get('authorization') || '';
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      throw E.unauthorized('Staff authentication required. Please sign in to the admin console.', 'ADMIN_UNAUTHORIZED');
    }

    const admin = await adminAuth.authenticateToken(match[1]);
    if (!admin) {
      throw E.unauthorized('Your staff session has expired or is invalid. Please sign in again.', 'ADMIN_SESSION_EXPIRED');
    }

    req.admin = admin;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Middleware factory: Enforces allowed admin roles.
 * 'admin' and 'founder' roles are automatically permitted for all operations unless explicitly excluded.
 */
function requireRole(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.admin) {
      return next(E.unauthorized('Authentication required.', 'ADMIN_UNAUTHORIZED'));
    }

    const role = req.admin.role;
    if (role === 'admin' || role === 'founder' || allowedRoles.includes(role)) {
      return next();
    }

    next(E.forbidden(`Access denied for role "${role}". Required role: ${allowedRoles.join(' or ')}.`, 'ROLE_FORBIDDEN'));
  };
}

/**
 * Chinese Wall / Independence Policy Guard:
 * PRD 12 & 15: Developer audit enquiries must remain strictly hidden from the ratings team (analysts).
 */
function blockRatingsTeam(req, _res, next) {
  if (req.admin && req.admin.role === 'analyst') {
    return next(E.forbidden('Access forbidden. Developer audit enquiries are strictly segregated from the ratings team per the Independence Policy.', 'INDEPENDENCE_WALL_VIOLATION'));
  }
  next();
}

module.exports = {
  requireAdmin,
  requireRole,
  blockRatingsTeam,
};
