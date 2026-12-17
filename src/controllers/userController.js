const User = require('../models/User');
const { signAppToken } = require('../utils/appAuth');
const { hasTenantAccess } = require('../middleware/requireAppAuth');

const phone10 = (value) => String(value || '').replace(/\D/g, '').slice(-10);

function buildUserToken(user) {
  return signAppToken({
    sub: String(user.id || user.ownerUid || user.tenantId),
    role: user.role || 'CONTRACTOR',
    tenantId: user.tenantId || '',
    ownerUid: user.ownerUid || '',
    cleanPhone: user.cleanPhone || '',
    cleanEmail: user.cleanEmail || '',
  });
}

exports.findContractor = async (req, res) => {
  try {
    if (req.auth.role === 'WORKER') {
      return res.status(403).json({ error: 'Worker accounts cannot search contractor accounts' });
    }
    const { phone, email } = req.query;
    const query = { role: 'CONTRACTOR' };
    if (email) query.cleanEmail = email.trim().toLowerCase();
    else if (phone) query.cleanPhone = phone10(phone);
    else return res.status(400).json({ error: 'phone or email required' });
    const user = await User.findOne(query, { _id: 0, _backupKey: 0 }).lean();
    if (!user) return res.status(404).json({ error: 'not found' });
    if (!hasTenantAccess(req.auth, { tenantId: user.tenantId, ownerUid: user.ownerUid })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    res.json(user);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.listUsers = async (req, res) => {
  try {
    if (req.auth.role === 'WORKER') {
      return res.status(403).json({ error: 'Worker accounts cannot list user accounts' });
    }
    const { tenantId, tenantIds, ownerUid, role } = req.query;
    if (!hasTenantAccess(req.auth, { tenantId, tenantIds, ownerUid })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    if (!req.auth.isAdmin && !tenantId && !tenantIds && !ownerUid) {
      return res.status(403).json({ error: 'Tenant filter required' });
    }
    const query = {};
    if (ownerUid) query.ownerUid = ownerUid;
    else if (tenantIds) {
      const ids = tenantIds.split(',').map((id) => id.trim()).filter(Boolean);
      if (ids.length) query.tenantId = { $in: ids };
    } else if (tenantId) query.tenantId = tenantId;
    if (role) query.role = role;
    const users = await User.find(query, { _id: 0, _backupKey: 0 });
    res.json(users);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.syncUser = async (req, res) => {
  try {
    if (req.auth?.role === 'WORKER') {
      return res.status(403).json({ error: 'Worker accounts cannot create or update user accounts' });
    }
    const data = req.body;
    if (!data.tenantId) return res.status(400).json({ error: 'tenantId required' });
    const role = data.role || 'CONTRACTOR';
    const cleanPhone = phone10(data.cleanPhone || data.phone);
    const cleanEmail = String(data.cleanEmail || data.email || '').trim().toLowerCase();
    const identities = [];
    if (cleanPhone) identities.push({ cleanPhone });
    if (cleanEmail) identities.push({ cleanEmail });
    if (!identities.length) {
      return res.status(400).json({ error: 'phone or email required' });
    }
    const identity = { tenantId: data.tenantId, role, $or: identities };
    const docId = role === 'CONTRACTOR'
      ? `contractor_${data.tenantId}`
      : `worker_${data.workerId ?? data.id}_${data.tenantId}`;
    const update = {
      ...data,
      cleanPhone,
      cleanEmail,
      role,
      updatedAt: Date.now(),
    };
    delete update._backupKey;
    const existing = await User.findOne(identity);
    if (existing) {
      if (!req.auth) {
        return res.status(401).json({ error: 'Authentication required to update user' });
      }
      if (!hasTenantAccess(req.auth, { tenantId: existing.tenantId, ownerUid: existing.ownerUid })) {
        return res.status(403).json({ error: 'Access denied for this tenant' });
      }
      delete update.id;
      await User.updateOne({ _id: existing._id }, { $set: update });
      const token = buildUserToken({ ...existing.toObject(), ...update });
      return res.json({
        success: true,
        id: existing.id,
        docId: existing._backupKey || docId,
        ...(token ? { token } : {}),
      });
    }

    if (req.auth && !hasTenantAccess(req.auth, { tenantId: data.tenantId, ownerUid: data.ownerUid })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }

    const requestedId = Number(data.id);
    const idCollision = Number.isFinite(requestedId)
      ? await User.findOne({ tenantId: data.tenantId, role, id: requestedId })
      : null;
    if (idCollision) {
      const latest = await User.findOne({ tenantId: data.tenantId, role })
        .sort({ id: -1 }).select({ id: 1 });
      data.id = Number(latest?.id || 0) + 1;
      update.id = data.id;
    }
    const saved = await User.create({ ...update, _backupKey: docId });
    const token = buildUserToken(saved);
    res.json({ success: true, id: saved.id, docId, ...(token ? { token } : {}) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.loginContractor = async (req, res) => {
  try {
    const { identifier, passwordHash } = req.body;
    if (!identifier || !passwordHash) {
      return res.status(400).json({ error: 'identifier and passwordHash required' });
    }
    const clean = identifier.trim();
    const query = { role: 'CONTRACTOR', passwordHash };
    if (clean.includes('@')) query.cleanEmail = clean.toLowerCase();
    else query.cleanPhone = phone10(clean);
    const user = await User.findOne(query, { _id: 0, _backupKey: 0 }).lean();
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    if (user.isDeleted || user.accountStatus === 'DELETED') {
      return res.status(403).json({ error: 'This contractor account has been deleted by administrator.' });
    }
    if (user.isFrozen || user.accountStatus === 'FROZEN') {
      return res.status(403).json({ error: 'This contractor account has been frozen by administrator.' });
    }
    const token = buildUserToken(user);
    res.json({ ...user, ...(token ? { token } : {}) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.resetContractorPassword = async (req, res) => {
  try {
    const { mobileNumber, otp, newPassword } = req.body || {};
    const cleanPhone = phone10(mobileNumber);
    if (cleanPhone.length !== 10) {
      return res.status(400).json({ error: 'Valid 10-digit mobile number is required' });
    }
    if (String(otp || '').trim() !== '1234') {
      return res.status(400).json({ error: 'Invalid OTP. Please enter 1234.' });
    }
    const cleanPassword = String(newPassword || '').trim();
    if (cleanPassword.length < 4) {
      return res.status(400).json({ error: 'New password must be at least 4 characters' });
    }
    const updated = await User.updateMany(
      {
        role: 'CONTRACTOR',
        $or: [{ cleanPhone }, { phone: cleanPhone }],
      },
      {
        $set: {
          passwordHash: cleanPassword,
          cleanPhone,
          updatedAt: new Date().toISOString(),
        },
      }
    );
    if (!updated.matchedCount) {
      return res.status(404).json({ error: 'No contractor account found for this mobile number' });
    }
    res.json({ success: true, message: 'Password reset successfully. Please log in.' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
