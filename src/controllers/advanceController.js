const Advance = require('../models/Advance');
const { hasTenantAccess } = require('../middleware/requireAppAuth');

const phone10 = (value) => String(value || '').replace(/\D/g, '').slice(-10);

exports.listAdvances = async (req, res) => {
  try {
    const { ownerUid, tenantId, tenantIds, workerId } = req.query;
    if (!hasTenantAccess(req.auth, { ownerUid, tenantId, tenantIds })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    if (!req.auth.isAdmin && !ownerUid && !tenantId && !tenantIds) {
      return res.status(403).json({ error: 'Tenant filter required' });
    }
    const query = {};
    if (ownerUid) query.ownerUid = ownerUid;
    else if (tenantIds) {
      const ids = tenantIds.split(',').map((id) => id.trim()).filter(Boolean);
      if (ids.length) query.tenantId = { $in: ids };
    } else if (tenantId) query.tenantId = tenantId;
    if (req.auth.role === 'WORKER') {
      const requestedTenants = tenantIds
        ? new Set(tenantIds.split(',').map((id) => id.trim()).filter(Boolean))
        : tenantId ? new Set([tenantId]) : new Set();
      const assignments = (req.auth.workerAssignments || []).filter((assignment) =>
        requestedTenants.has(assignment.tenantId)
      );
      if (!assignments.length) return res.json([]);
      query.$or = assignments.map(({ tenantId: assignedTenantId, workerId: assignedWorkerId }) => ({
        tenantId: assignedTenantId,
        workerId: assignedWorkerId,
      }));
    } else if (workerId) {
      query.workerId = Number(workerId);
    }
    const advances = await Advance.find(query, { _id: 0, _backupKey: 0 }).sort({ date: -1 });
    res.json(advances);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.syncAdvance = async (req, res) => {
  try {
    const data = req.body;
    if (!data.tenantId || !data.id) {
      return res.status(400).json({ error: 'tenantId and id required' });
    }
    if (!hasTenantAccess(req.auth, { tenantId: data.tenantId, ownerUid: data.ownerUid })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const cleanPhone = phone10(data.cleanPhone || data.phone);
    const identity = cleanPhone
      ? { tenantId: data.tenantId, date: data.date, amount: Number(data.amount) }
      : { tenantId: data.tenantId, id: Number(data.id) };
    let existing = await Advance.findOne(identity);
    if (cleanPhone) {
      const candidates = await Advance.find(identity);
      existing = candidates.find(
        (row) => phone10(row.cleanPhone || row.phone) === cleanPhone,
      ) || null;
    }

    const update = { ...data, updatedAt: Date.now() };
    delete update._backupKey;
    if (existing) {
      delete update.id;
      delete update.workerId;
      await Advance.updateOne({ _id: existing._id }, { $set: update });
      return res.json({ success: true, id: existing.id });
    }

    const requestedId = Number(data.id);
    const idCollision = await Advance.findOne({ tenantId: data.tenantId, id: requestedId });
    if (idCollision) {
      const latest = await Advance.findOne({ tenantId: data.tenantId })
        .sort({ id: -1 }).select({ id: 1 });
      data.id = Number(latest?.id || 0) + 1;
    }
    const saved = await Advance.create({ ...update, id: Number(data.id) });
    res.json({ success: true, id: saved.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.deleteAdvance = async (req, res) => {
  try {
    if (!hasTenantAccess(req.auth, { tenantId: req.params.tenantId })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const cleanPhone = phone10(req.query.phone);
    const query = { tenantId: req.params.tenantId };
    if (cleanPhone.length === 10 && req.query.date && req.query.amount !== undefined) {
      query.date = req.query.date;
      query.amount = Number(req.query.amount);
      const candidates = await Advance.find(query);
      const matches = candidates.filter(
        (row) => phone10(row.cleanPhone || row.phone) === cleanPhone,
      );
      if (matches.length) {
        await Advance.deleteMany({ _id: { $in: matches.map((row) => row._id) } });
      }
    } else {
      query.id = Number(req.params.id);
      await Advance.deleteMany(query);
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
