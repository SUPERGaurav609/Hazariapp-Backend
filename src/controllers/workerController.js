const Worker = require('../models/Worker');

const phone10 = (value) => String(value || '').replace(/\D/g, '').slice(-10);

exports.listWorkers = async (req, res) => {
  try {
    const { ownerUid, tenantId, tenantIds, includeDeleted } = req.query;
    const query = {};
    if (ownerUid) query.ownerUid = ownerUid;
    else if (tenantIds) {
      const ids = tenantIds.split(',').map((id) => id.trim()).filter(Boolean);
      if (ids.length) query.tenantId = { $in: ids };
    } else if (tenantId) query.tenantId = tenantId;
    if (!includeDeleted || includeDeleted === 'false') {
      query.isDeleted = { $in: [false, 0, null] };
    }
    const workers = await Worker.find(query, { _id: 0, _backupKey: 0 }).sort({ id: 1 });
    res.json(workers);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.findWorker = async (req, res) => {
  try {
    const { phone, tenantId } = req.query;
    if (!phone) return res.status(400).json({ error: 'phone required' });
    const query = { cleanPhone: phone10(phone) };
    if (tenantId) query.tenantId = tenantId;
    const worker = await Worker.findOne(query, { _id: 0, _backupKey: 0 });
    if (!worker) return res.status(404).json({ error: 'not found' });
    res.json(worker);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.loginWorker = async (req, res) => {
  try {
    const { phone, pin, tenantId } = req.body;
    if (!phone || !pin) return res.status(400).json({ error: 'phone and pin required' });
    const query = {
      cleanPhone: phone10(phone),
      hasLoginAccess: { $in: [true, 1, 'true'] },
      isDeleted: { $in: [false, 0, null] },
    };
    if (tenantId) query.tenantId = tenantId;
    const worker = await Worker.findOne(query);
    if (!worker || String(worker.loginPin || '').trim() !== String(pin).trim()) {
      return res.status(401).json({ error: 'Invalid worker credentials' });
    }
    const safeWorker = worker.toObject();
    delete safeWorker._id;
    delete safeWorker._backupKey;
    delete safeWorker.__v;
    delete safeWorker.loginPin;
    res.json(safeWorker);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.syncWorker = async (req, res) => {
  try {
    const data = req.body;
    if (!data.tenantId || !data.id) {
      return res.status(400).json({ error: 'tenantId and id required' });
    }
    const remoteId = Number(data.id);
    const cleanPhone = phone10(data.cleanPhone || data.phone);
    const previousPhone = phone10(data.previousPhone);
    const identity = { tenantId: data.tenantId, id: remoteId };
    let existing = cleanPhone
      ? await Worker.findOne({ ...identity, cleanPhone })
      : await Worker.findOne({ ...identity, name: data.name });

    if (!existing && previousPhone) {
      existing = await Worker.findOne({ ...identity, cleanPhone: previousPhone });
      if (!existing) {
        const candidates = await Worker.find({ tenantId: data.tenantId });
        existing = candidates.find(
          (worker) => phone10(worker.cleanPhone || worker.phone) === previousPhone,
        );
      }
    }
    if (!existing && cleanPhone) {
      const candidates = await Worker.find({ tenantId: data.tenantId });
      existing = candidates.find(
        (worker) => phone10(worker.cleanPhone || worker.phone) === cleanPhone,
      );
    }

    const update = { ...data, cleanPhone, updatedAt: Date.now() };
    delete update.previousPhone;
    delete update._backupKey;
    if (existing) {
      delete update.id;
      await Worker.updateOne({ _id: existing._id }, { $set: update });
      return res.json({ success: true, id: existing.id });
    }

    const idCollision = await Worker.findOne({ tenantId: data.tenantId, id: remoteId });
    if (idCollision) {
      const latest = await Worker.findOne({ tenantId: data.tenantId })
        .sort({ id: -1 }).select({ id: 1 });
      data.id = Number(latest?.id || 0) + 1;
    }
    const saved = await Worker.create({ ...update, id: Number(data.id) });
    res.json({ success: true, id: saved.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.softDeleteWorker = async (req, res) => {
  try {
    const { tenantId, cleanPhone } = req.body;
    const query = { id: Number(req.params.id), tenantId };
    if (cleanPhone) query.cleanPhone = phone10(cleanPhone);
    await Worker.updateMany(query, { $set: { isDeleted: true, updatedAt: Date.now() } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.restoreWorker = async (req, res) => {
  try {
    const { tenantId, cleanPhone } = req.body;
    const query = { id: Number(req.params.id), tenantId };
    if (cleanPhone) query.cleanPhone = phone10(cleanPhone);
    await Worker.updateMany(query, { $set: { isDeleted: false, updatedAt: Date.now() } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
