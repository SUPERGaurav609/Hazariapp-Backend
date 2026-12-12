const { verifyAdminToken } = require('../utils/adminAuth');
const Admin = require('../models/Admin');

module.exports = async function requireAdmin(req, res, next) {
  const secret = process.env.ADMIN_JWT_SECRET;
  if (!secret) return res.status(503).json({ error: 'Admin authentication is not configured' });

  const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  const admin = match ? verifyAdminToken(match[1], secret) : null;
  if (!admin) return res.status(401).json({ error: 'Admin authentication required' });

  try {
    const account = await Admin.findById(admin.sub).select('isActive tokenVersion').lean();
    if (!account?.isActive || Number(account.tokenVersion || 0) !== Number(admin.ver || 0)) {
      return res.status(401).json({ error: 'Admin session expired. Please sign in again.' });
    }
    req.admin = admin;
    return next();
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};
