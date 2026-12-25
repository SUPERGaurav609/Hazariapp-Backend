const Admin = require('../models/Admin');
const { hashPassword, verifyPassword, signAdminToken } = require('../utils/adminAuth');
const { invalidateCache } = require('./adminController');

function cleanMobile10(val) {
  const digits = String(val || '').replace(/\D/g, '');
  return digits.length > 10 ? digits.slice(-10) : digits;
}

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
      token: signAdminToken(admin._id, admin.email, secret, admin.tokenVersion),
      admin: { email: admin.email, displayName: admin.displayName, phone: admin.phone || '', role: 'ADMIN' },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.profile = async (req, res) => {
  try {
    const admin = await Admin.findById(req.admin.sub).select('email displayName phone isActive createdAt lastLoginAt').lean();
    if (!admin?.isActive) return res.status(401).json({ error: 'Admin account is unavailable' });
    res.json({ admin: { email: admin.email, displayName: admin.displayName, phone: admin.phone || '', role: 'ADMIN', createdAt: admin.createdAt, lastLoginAt: admin.lastLoginAt } });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const displayName = String(req.body?.displayName || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const rawPhone = String(req.body?.phone || '').trim();
    const cleanPhone = cleanMobile10(rawPhone);
    if (displayName.length < 2 || displayName.length > 80) {
      return res.status(400).json({ error: 'Name must be between 2 and 80 characters' });
    }
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }
    if (rawPhone && cleanPhone.length !== 10) {
      return res.status(400).json({ error: 'Enter a valid 10-digit mobile number' });
    }

    const admin = await Admin.findById(req.admin.sub);
    if (!admin?.isActive) return res.status(401).json({ error: 'Admin account is unavailable' });
    const emailOwner = await Admin.findOne({ email, _id: { $ne: admin._id } }).select('_id').lean();
    if (emailOwner) return res.status(409).json({ error: 'That email is already used by another admin' });
    if (cleanPhone) {
      const phoneOwner = await Admin.findOne({ cleanPhone, _id: { $ne: admin._id } }).select('_id').lean();
      if (phoneOwner) return res.status(409).json({ error: 'That mobile number is already used by another admin' });
    }

    admin.displayName = displayName;
    admin.email = email;
    admin.phone = cleanPhone || '';
    admin.cleanPhone = cleanPhone || '';
    admin.updatedAt = Date.now();
    await admin.save();
    invalidateCache();
    res.json({
      token: signAdminToken(admin._id, admin.email, process.env.ADMIN_JWT_SECRET, admin.tokenVersion),
      admin: { email: admin.email, displayName: admin.displayName, phone: admin.phone || '', role: 'ADMIN', createdAt: admin.createdAt, lastLoginAt: admin.lastLoginAt },
    });
  } catch (error) {
    if (error.code === 11000) return res.status(409).json({ error: 'That email is already used by another admin' });
    res.status(500).json({ error: error.message });
  }
};

exports.changePassword = async (req, res) => {
  try {
    const currentPassword = String(req.body?.currentPassword || '');
    const newPassword = String(req.body?.newPassword || '');
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ error: 'Current and new password are required' });
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New password must be between 8 and 128 characters' });
    }

    const admin = await Admin.findById(req.admin.sub).select('+passwordHash');
    if (!admin?.isActive) return res.status(401).json({ error: 'Admin account is unavailable' });
    if (!(await verifyPassword(currentPassword, admin.passwordHash))) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }
    if (await verifyPassword(newPassword, admin.passwordHash)) {
      return res.status(400).json({ error: 'New password must be different from the current password' });
    }

    admin.passwordHash = await hashPassword(newPassword);
    admin.tokenVersion = Number(admin.tokenVersion || 0) + 1;
    admin.updatedAt = Date.now();
    await admin.save();

    const secret = process.env.ADMIN_JWT_SECRET;
    res.json({
      token: signAdminToken(admin._id, admin.email, secret, admin.tokenVersion),
      admin: { email: admin.email, displayName: admin.displayName, role: 'ADMIN', createdAt: admin.createdAt, lastLoginAt: admin.lastLoginAt },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.sendResetOtp = async (req, res) => {
  try {
    const cleanPhone = cleanMobile10(req.body?.mobileNumber || req.body?.phone);
    if (cleanPhone.length !== 10) {
      return res.status(400).json({ error: 'Enter a valid 10-digit registered mobile number' });
    }
    const admin = await Admin.findOne({ cleanPhone, isActive: true });
    if (!admin) {
      return res.status(404).json({ error: 'No active admin account is registered with this mobile number' });
    }

    const fixedOtp = String(process.env.ADMIN_RESET_OTP || '1234').trim();
    admin.resetOtp = fixedOtp;
    admin.resetOtpExpiresAt = Date.now() + 10 * 60 * 1000;
    await admin.save();

    res.json({
      success: true,
      message: `OTP sent to ******${cleanPhone.slice(-4)} (Default OTP: ${fixedOtp})`,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.forgotPassword = async (req, res) => {
  try {
    const cleanPhone = cleanMobile10(req.body?.mobileNumber || req.body?.phone);
    const cleanOtp = String(req.body?.otp || '').trim();
    const newPassword = String(req.body?.newPassword || '');

    if (cleanPhone.length !== 10) {
      return res.status(400).json({ error: 'Enter a valid 10-digit registered mobile number' });
    }
    if (!cleanOtp) {
      return res.status(400).json({ error: 'Verification OTP is required' });
    }
    if (newPassword.length < 8 || newPassword.length > 128) {
      return res.status(400).json({ error: 'New password must be between 8 and 128 characters' });
    }

    const admin = await Admin.findOne({ cleanPhone, isActive: true }).select('+passwordHash +resetOtp +resetOtpExpiresAt');
    if (!admin) {
      return res.status(404).json({ error: 'No active admin account is registered with this mobile number' });
    }
    if (!admin.resetOtp || !admin.resetOtpExpiresAt || admin.resetOtpExpiresAt < Date.now()) {
      return res.status(400).json({ error: 'Please click Send OTP first (or OTP expired)' });
    }
    if (admin.resetOtp !== cleanOtp) {
      return res.status(400).json({ error: 'Invalid OTP. Please check and try again.' });
    }

    admin.passwordHash = await hashPassword(newPassword);
    admin.resetOtp = '';
    admin.resetOtpExpiresAt = 0;
    admin.tokenVersion = Number(admin.tokenVersion || 0) + 1;
    admin.updatedAt = Date.now();
    await admin.save();

    res.json({
      success: true,
      email: admin.email,
      message: 'Admin password reset successfully. You can now sign in.',
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
