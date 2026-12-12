const Site = require('../models/Site');
const { hasTenantAccess } = require('../middleware/requireAppAuth');

exports.listSites = async (req, res) => {
  try {
    const { ownerUid, tenantId, tenantIds } = req.query;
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
    const sites = await Site.find(query, { _id: 0, _backupKey: 0 }).sort({ id: 1 });
    res.json(sites);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.syncSite = async (req, res) => {
  try {
    const data = req.body;
    if (!data.tenantId || !data.id) {
      return res.status(400).json({ error: 'tenantId and id required' });
    }
    if (!hasTenantAccess(req.auth, { tenantId: data.tenantId, ownerUid: data.ownerUid })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const remoteId = Number(data.id);
    const identity = { tenantId: data.tenantId, id: remoteId };
    let existing = data.previousName
      ? await Site.findOne({ ...identity, name: data.previousName })
      : null;
    if (!existing) existing = await Site.findOne({ ...identity, name: data.name });
    if (!existing) {
      existing = await Site.findOne({ tenantId: data.tenantId, name: data.name });
    }

    const update = { ...data, updatedAt: Date.now() };
    delete update.previousName;
    delete update._backupKey;
    if (existing) {
      delete update.id;
      await Site.updateOne({ _id: existing._id }, { $set: update });
      return res.json({ success: true, id: existing.id });
    }

    const idCollision = await Site.findOne({ tenantId: data.tenantId, id: remoteId });
    if (idCollision) {
      const latest = await Site.findOne({ tenantId: data.tenantId })
        .sort({ id: -1 }).select({ id: 1 });
      data.id = Number(latest?.id || 0) + 1;
    }
    const saved = await Site.create({ ...update, id: Number(data.id) });
    res.json({ success: true, id: saved.id });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.deleteSite = async (req, res) => {
  try {
    if (!hasTenantAccess(req.auth, { tenantId: req.params.tenantId })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const query = { tenantId: req.params.tenantId, id: Number(req.params.id) };
    if (req.query.name) query.name = req.query.name;
    await Site.deleteMany(query);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
