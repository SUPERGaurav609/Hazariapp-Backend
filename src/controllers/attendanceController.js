const Attendance = require('../models/Attendance');

const phone10 = (value) => String(value || '').replace(/\D/g, '').slice(-10);

exports.listAttendances = async (req, res) => {
  try {
    const { ownerUid, tenantId, tenantIds, workerId } = req.query;
    const query = {};
    if (ownerUid) query.ownerUid = ownerUid;
    else if (tenantIds) {
      const ids = tenantIds.split(',').map((id) => id.trim()).filter(Boolean);
      if (ids.length) query.tenantId = { $in: ids };
    } else if (tenantId) query.tenantId = tenantId;
    if (workerId) query.workerId = Number(workerId);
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
    if (!data.tenantId || !data.workerId || !data.date) {
      return res.status(400).json({ error: 'tenantId, workerId, date required' });
    }
    const cleanPhone = phone10(data.cleanPhone || data.phone);
    const identity = cleanPhone
      ? { tenantId: data.tenantId, date: data.date }
      : { tenantId: data.tenantId, workerId: Number(data.workerId), date: data.date };
    let existing = await Attendance.findOne(identity);
    if (cleanPhone) {
      const candidates = await Attendance.find(identity);
      existing = candidates.find(
        (row) => phone10(row.cleanPhone || row.phone) === cleanPhone,
      ) || null;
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
    const idCollision = Number.isFinite(requestedId)
      ? await Attendance.findOne({ tenantId: data.tenantId, id: requestedId })
      : null;
    if (idCollision) {
      const latest = await Attendance.findOne({ tenantId: data.tenantId })
        .sort({ id: -1 }).select({ id: 1 });
      data.id = Number(latest?.id || 0) + 1;
    }
    const saved = await Attendance.create({ ...update, id: Number(data.id) });
    res.json({ success: true, id: saved.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.deleteAttendance = async (req, res) => {
  try {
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
