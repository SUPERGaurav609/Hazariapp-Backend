const Advance = require('../models/Advance');
const { hasTenantAccess } = require('../middleware/requireAppAuth');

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
      delete query.tenantId;
      delete query.ownerUid;
      const requestedTenants = tenantIds
        ? new Set(tenantIds.split(',').map((id) => id.trim()).filter(Boolean))
        : tenantId ? new Set([tenantId]) : new Set();
      const assignments = (req.auth.workerAssignments || []).filter((assignment) =>
        requestedTenants.has(assignment.tenantId)
      );
      const orClauses = assignments.map(({ tenantId: assignedTenantId, workerId: assignedWorkerId }) => ({
        tenantId: assignedTenantId,
        workerId: assignedWorkerId,
      }));
      if (req.auth.cleanPhone && req.auth.cleanPhone.length === 10) {
        orClauses.push({
          cleanPhone: req.auth.cleanPhone,
          tenantId: { $in: [...requestedTenants, 'default'] },
        });
      }
      if (!orClauses.length) return res.json([]);
      query.$or = orClauses;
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
    const tenantId = String(data.tenantId || '').trim();
    const id = Number(data.id);
    const workerId = Number(data.workerId);
    const amount = Number(data.amount);
    const date = String(data.date || '').trim();
    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : null;
    if (!tenantId || !Number.isInteger(id) || id <= 0 ||
        !Number.isInteger(workerId) || workerId <= 0 || !Number.isFinite(amount) || amount <= 0 ||
        !parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      return res.status(400).json({ error: 'Valid tenantId, id, workerId, positive amount and YYYY-MM-DD date required' });
    }
    if (!hasTenantAccess(req.auth, { tenantId, ownerUid: data.ownerUid })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const existing = (data.remoteRecordIdKnown === true || typeof data.remoteRecordIdKnown !== 'boolean')
      ? await Advance.findOne({ tenantId, id })
      : null;

    const update = { ...data, tenantId, id, workerId, amount, date, updatedAt: Date.now() };
    delete update._backupKey;
    delete update.remoteRecordIdKnown;
    if (existing) {
      delete update.id;
      await Advance.updateOne({ _id: existing._id }, { $set: update });
      return res.json({ success: true, id: existing.id });
    }

    const idCollision = await Advance.findOne({ tenantId, id });
    let recordId = id;
    if (idCollision) {
      const latest = await Advance.findOne({ tenantId })
        .sort({ id: -1 }).select({ id: 1 });
      recordId = Number(latest?.id || 0) + 1;
    }
    const saved = await Advance.create({ ...update, id: recordId });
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
    const query = { tenantId: req.params.tenantId, id: Number(req.params.id) };
    const result = await Advance.deleteOne(query);
    if (!result.deletedCount) return res.status(404).json({ error: 'Advance record not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
