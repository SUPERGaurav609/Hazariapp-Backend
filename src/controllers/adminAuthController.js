const Admin = require('../models/Admin');
const { verifyPassword, signAdminToken } = require('../utils/adminAuth');

exports.login = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) return res.status(400).json({ error: 'Email and password are required' });

    const secret = process.env.ADMIN_JWT_SECRET;
    if (!secret) return res.status(503).json({ error: 'Admin authentication is not configured' });

    const admin = await Admin.findOne({ email: cleanEmail }).select('+passwordHash');
    const passwordValid = admin && await verifyPassword(String(password), admin.passwordHash);
    if (!passwordValid || !admin.isActive) return res.status(401).json({ error: 'Invalid admin credentials' });

    admin.lastLoginAt = Date.now();
    await admin.save();
    res.json({
      token: signAdminToken(admin._id, admin.email, secret),
      admin: { email: admin.email, displayName: admin.displayName, role: 'ADMIN' },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
