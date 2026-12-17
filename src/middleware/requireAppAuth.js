const User = require('../models/User');
const Worker = require('../models/Worker');
const { verifyAnyAuthToken } = require('../utils/appAuth');

async function resolveAuthContext(req) {
  const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const auth = await verifyAnyAuthToken(match[1]);
  if (!auth) return null;

  // For Firebase users, also resolve their stored tenantId/ownerUid from MongoDB if present
  if (auth.authType === 'firebase' && auth.sub) {
    const query = { role: 'CONTRACTOR', $or: [{ ownerUid: auth.sub }, { tenantId: `tenant_${auth.sub}` }] };
    if (auth.cleanEmail) query.$or.push({ cleanEmail: auth.cleanEmail });
    const dbUser = await User.findOne(query).select({ tenantId: 1, ownerUid: 1, isFrozen: 1, isDeleted: 1, accountStatus: 1 }).lean();
    if (dbUser && (dbUser.isDeleted || dbUser.isFrozen || dbUser.accountStatus === 'DELETED' || dbUser.accountStatus === 'FROZEN')) {
      return null;
    }
    if (dbUser) {
      auth.allowedTenants = new Set(
        [auth.tenantId, auth.ownerUid, dbUser.tenantId, dbUser.ownerUid].filter(Boolean),
      );
      if (dbUser.tenantId) auth.tenantId = dbUser.tenantId;
      if (dbUser.ownerUid) auth.ownerUid = dbUser.ownerUid;
    } else {
      auth.allowedTenants = new Set([auth.tenantId, auth.ownerUid].filter(Boolean));
    }
  } else if (auth.role === 'WORKER') {
    const workerAssignments = auth.workerAssignments || [];
    if (!auth.cleanPhone || workerAssignments.length === 0) return null;
    const activeRows = await Worker.find({
      cleanPhone: auth.cleanPhone,
      hasLoginAccess: { $in: [true, 1, 'true'] },
      isDeleted: { $in: [false, 0, null] },
      $or: workerAssignments.map(({ tenantId, workerId }) => ({ tenantId, id: workerId })),
    }, { _id: 0, tenantId: 1, id: 1, defaultSiteId: 1 }).lean();
    auth.workerAssignments = activeRows.map((worker) => ({
      tenantId: String(worker.tenantId || ''),
      workerId: Number(worker.id),
      defaultSiteId: Number(worker.defaultSiteId) || null,
    }));
    if (!auth.workerAssignments.length) return null;
    auth.allowedTenants = new Set(auth.workerAssignments.map((assignment) => assignment.tenantId));
  } else {
    if (auth.role === 'CONTRACTOR' && auth.tenantId && auth.tenantId !== 'demo') {
      const dbUser = await User.findOne({ role: 'CONTRACTOR', tenantId: auth.tenantId })
        .select({ isFrozen: 1, isDeleted: 1, accountStatus: 1 })
        .lean();
      if (dbUser && (dbUser.isDeleted || dbUser.isFrozen || dbUser.accountStatus === 'DELETED' || dbUser.accountStatus === 'FROZEN')) {
        return null;
      }
    }
    auth.allowedTenants = new Set([auth.tenantId, auth.ownerUid].filter(Boolean));
  }
  return auth;
}

async function requireAppAuth(req, res, next) {
  try {
    const auth = await resolveAuthContext(req);
    if (!auth) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    req.auth = auth;
    return next();
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}

async function optionalAppAuth(req, _res, next) {
  try {
    req.auth = await resolveAuthContext(req);
  } catch {
    req.auth = null;
  }
  return next();
}

function requireContractorOrAdmin(req, res, next) {
  if (!req.auth) return res.status(401).json({ error: 'Authentication required' });
  if (req.auth.isAdmin || req.auth.role === 'CONTRACTOR') return next();
  return res.status(403).json({ error: 'Contractor access required' });
}

function hasTenantAccess(auth, { tenantId, ownerUid, tenantIds } = {}) {
  if (!auth) return false;
  if (auth.role === 'WORKER' && ownerUid) return false;
  if (auth.isAdmin) return true;
  const allowed = auth.allowedTenants || new Set([auth.tenantId, auth.ownerUid].filter(Boolean));
  if (allowed.size === 0) return false;

  if (tenantId && !allowed.has(String(tenantId))) return false;
  if (ownerUid && !allowed.has(String(ownerUid))) return false;
  if (tenantIds) {
    const list = Array.isArray(tenantIds)
      ? tenantIds
      : String(tenantIds).split(',').map((s) => s.trim()).filter(Boolean);
    if (list.some((id) => !allowed.has(id))) return false;
  }
  return true;
}

module.exports = {
  requireAppAuth,
  optionalAppAuth,
  requireContractorOrAdmin,
  hasTenantAccess,
};
