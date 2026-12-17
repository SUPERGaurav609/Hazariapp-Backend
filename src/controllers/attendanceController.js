const Attendance = require('../models/Attendance');
const { hasTenantAccess } = require('../middleware/requireAppAuth');

const phone10 = (value) => String(value || '').replace(/\D/g, '').slice(-10);

exports.listAttendances = async (req, res) => {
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
    const attendances = await Attendance.find(query, { _id: 0, _backupKey: 0 })
      .sort({ date: -1 });
    res.json(attendances);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.syncAttendance = async (req, res) => {
  try {
    const data = req.body;
    const tenantId = String(data.tenantId || '').trim();
    const workerId = Number(data.workerId);
    const siteId = data.siteId == null || data.siteId === '' ? 0 : Number(data.siteId);
    const date = String(data.date || '').trim();
    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(`${date}T00:00:00.000Z`) : null;
    if (!tenantId || !Number.isInteger(workerId) || workerId <= 0 ||
        !Number.isInteger(siteId) || siteId < 0 || !parsedDate ||
        Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) {
      return res.status(400).json({ error: 'Valid tenantId, workerId, siteId (>= 0) and YYYY-MM-DD date required' });
    }
    if (!hasTenantAccess(req.auth, { tenantId, ownerUid: data.ownerUid })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const cleanPhone = phone10(data.cleanPhone || data.phone);
    let existing = await Attendance.findOne({ tenantId, workerId, date });
    if (!existing && cleanPhone.length === 10) {
      const candidates = await Attendance.find({ tenantId, date });
      existing = candidates.find((row) => phone10(row.cleanPhone || row.phone) === cleanPhone) || null;
    }

    const update = { ...data, updatedAt: Date.now() };
    delete update._backupKey;
    if (existing) {
      delete update.id;
      delete update.workerId;
      await Attendance.updateOne({ _id: existing._id }, { $set: update });
      return res.json({ success: true, id: existing.id });
    }

    const requestedId = Number(data.id);
    const idCollision = Number.isInteger(requestedId) && requestedId > 0
      ? await Attendance.findOne({ tenantId, id: requestedId })
      : null;
    let recordId = Number.isInteger(requestedId) && requestedId > 0 && !idCollision
      ? requestedId
      : null;
    if (recordId == null) {
      const latest = await Attendance.findOne({ tenantId })
        .sort({ id: -1 }).select({ id: 1 });
      recordId = Number(latest?.id || 0) + 1;
    }
    const saved = await Attendance.create({ ...update, tenantId, workerId, siteId, date, id: recordId });
    res.json({ success: true, id: saved.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.deleteAttendance = async (req, res) => {
  try {
    if (!hasTenantAccess(req.auth, { tenantId: req.params.tenantId })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const query = { tenantId: req.params.tenantId, date: req.params.date };
    const cleanPhone = phone10(req.query.phone);
    if (cleanPhone.length === 10) {
      const candidates = await Attendance.find(query);
      const matches = candidates.filter(
        (row) => phone10(row.cleanPhone || row.phone) === cleanPhone,
      );
      if (matches.length) {
        await Attendance.deleteMany({ _id: { $in: matches.map((row) => row._id) } });
      }
    } else {
      query.workerId = Number(req.params.workerId);
      await Attendance.deleteMany(query);
    }
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
