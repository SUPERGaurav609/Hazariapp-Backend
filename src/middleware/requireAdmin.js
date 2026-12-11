const { verifyAdminToken } = require('../utils/adminAuth');

module.exports = function requireAdmin(req, res, next) {
  const secret = process.env.ADMIN_JWT_SECRET;
  if (!secret) return res.status(503).json({ error: 'Admin authentication is not configured' });

  const match = String(req.headers.authorization || '').match(/^Bearer\s+(.+)$/i);
  const admin = match ? verifyAdminToken(match[1], secret) : null;
  if (!admin) return res.status(401).json({ error: 'Admin authentication required' });

  req.admin = admin;
  return next();
};
