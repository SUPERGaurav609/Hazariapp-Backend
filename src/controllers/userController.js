const User = require('../models/User');

const phone10 = (value) => String(value || '').replace(/\D/g, '').slice(-10);

exports.findContractor = async (req, res) => {
  try {
    const { phone, email } = req.query;
    const query = { role: 'CONTRACTOR' };
    if (email) query.cleanEmail = email.trim().toLowerCase();
    else if (phone) query.cleanPhone = phone10(phone);
    else return res.status(400).json({ error: 'phone or email required' });
    const user = await User.findOne(query, { _id: 0, _backupKey: 0 });
    if (!user) return res.status(404).json({ error: 'not found' });
    res.json(user);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.listUsers = async (req, res) => {
  try {
    const { tenantId, tenantIds, ownerUid, role } = req.query;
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
      delete update.id;
      await User.updateOne({ _id: existing._id }, { $set: update });
      return res.json({
        success: true,
        id: existing.id,
        docId: existing._backupKey || docId,
      });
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
    res.json({ success: true, id: saved.id, docId });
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
    const user = await User.findOne(query, { _id: 0, _backupKey: 0 });
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    res.json(user);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
