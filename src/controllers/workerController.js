const Worker = require('../models/Worker');
const User = require('../models/User');
const { signAppToken } = require('../utils/appAuth');
const { hasTenantAccess } = require('../middleware/requireAppAuth');

const phone10 = (value) => String(value || '').replace(/\D/g, '').slice(-10);

async function resolveContractorMap(tenantIds) {
  const cleanIds = [...new Set((tenantIds || []).map((t) => String(t || '').trim()).filter((t) => t && t !== 'default' && t !== 'demo'))];
  if (!cleanIds.length) return new Map();
  const users = await User.find({ role: 'CONTRACTOR', tenantId: { $in: cleanIds } })
    .select('tenantId name businessName')
    .lean();
  const map = new Map();
  for (const u of users) {
    const tid = String(u.tenantId || '').trim();
    if (!tid) continue;
    const display = String(u.businessName || u.name || '').trim();
    if (!map.has(tid) || display) {
      map.set(tid, {
        contractorName: String(u.name || '').trim(),
        contractorBusiness: String(u.businessName || u.name || '').trim(),
      });
    }
  }
  return map;
}

exports.listWorkers = async (req, res) => {
  try {
    const { ownerUid, tenantId, tenantIds, includeDeleted } = req.query;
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
      const assignments = (req.auth.workerAssignments || []).filter((assignment) =>
        (!tenantId || assignment.tenantId === tenantId) &&
        (!tenantIds || tenantIds.split(',').map((id) => id.trim()).includes(assignment.tenantId))
      );
      if (!assignments.length) return res.json([]);
      query.$or = assignments.map(({ tenantId: assignedTenantId, workerId: assignedWorkerId }) => ({
        tenantId: assignedTenantId,
        id: assignedWorkerId,
      }));
    }
    if (!includeDeleted || includeDeleted === 'false') {
      query.isDeleted = { $in: [false, 0, null] };
    }
    const workers = await Worker.find(query, { _id: 0, _backupKey: 0 }).sort({ id: 1 }).lean();
    const contractorMap = await resolveContractorMap(workers.map((w) => w.tenantId));
    const enriched = workers.map((w) => {
      const c = contractorMap.get(String(w.tenantId || '').trim());
      return {
        ...w,
        contractorName: w.contractorName || c?.contractorName || '',
        contractorBusiness: w.contractorBusiness || c?.contractorBusiness || c?.contractorName || '',
      };
    });
    res.json(enriched);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.findWorker = async (req, res) => {
  try {
    if (req.auth.role === 'WORKER') {
      return res.status(403).json({ error: 'Worker accounts cannot search other workers' });
    }
    const { phone, tenantId } = req.query;
    if (!phone) return res.status(400).json({ error: 'phone required' });
    const targetTenant = tenantId || req.auth.tenantId;
    if (!hasTenantAccess(req.auth, { tenantId: targetTenant })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const query = { cleanPhone: phone10(phone) };
    if (targetTenant) query.tenantId = targetTenant;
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
    const cleanPhone = phone10(phone);
    if (cleanPhone.length !== 10 || String(pin).trim().length < 4) {
      return res.status(400).json({ error: 'A valid phone and PIN are required' });
    }
    const query = {
      cleanPhone,
      hasLoginAccess: { $in: [true, 1, 'true'] },
      isDeleted: { $in: [false, 0, null] },
    };
    if (tenantId) query.tenantId = tenantId;
    const candidates = await Worker.find(query)
      .select({
        id: 1,
        name: 1,
        phone: 1,
        dailyWage: 1,
        defaultSiteId: 1,
        joinedDate: 1,
        leftDate: 1,
        hasLoginAccess: 1,
        isForeman: 1,
        foremanId: 1,
        tenantId: 1,
        ownerUid: 1,
        photoUri: 1,
        gender: 1,
        isDeleted: 1,
        createdAt: 1,
        loginPin: 1,
      })
      .sort({ tenantId: 1, id: 1 })
      .limit(200);
    const assignments = candidates
      .filter((candidate) => String(candidate.loginPin || '').trim() === String(pin).trim())
      .map((candidate) => ({
        tenantId: String(candidate.tenantId || ''),
        workerId: Number(candidate.id),
        defaultSiteId: Number(candidate.defaultSiteId) || null,
      }))
      .filter((assignment) => assignment.tenantId && Number.isFinite(assignment.workerId) && assignment.workerId > 0);
    const worker = candidates.find((candidate) =>
      String(candidate.loginPin || '').trim() === String(pin).trim()
    );
    if (!worker || !assignments.length) {
      return res.status(401).json({ error: 'Invalid worker credentials' });
    }
    const safeWorker = worker.toObject();
    delete safeWorker._id;
    delete safeWorker._backupKey;
    delete safeWorker.__v;
    delete safeWorker.loginPin;
    const contractorMap = await resolveContractorMap(assignments.map((a) => a.tenantId));
    const enrichedAssignments = assignments.map((a) => {
      const c = contractorMap.get(String(a.tenantId || '').trim());
      return {
        ...a,
        contractorName: c?.contractorName || '',
        contractorBusiness: c?.contractorBusiness || c?.contractorName || '',
      };
    });
    const primaryContractor = contractorMap.get(String(safeWorker.tenantId || '').trim())
      || [...contractorMap.values()][0];
    if (primaryContractor) {
      safeWorker.contractorName = safeWorker.contractorName || primaryContractor.contractorName || '';
      safeWorker.contractorBusiness = safeWorker.contractorBusiness || primaryContractor.contractorBusiness || '';
    }
    const token = signAppToken({
      sub: `worker_${safeWorker.id}_${safeWorker.tenantId || ''}`,
      role: 'WORKER',
      tenantId: safeWorker.tenantId || '',
      ownerUid: safeWorker.ownerUid || '',
      workerId: safeWorker.id,
      cleanPhone,
      workerAssignments: assignments,
    });
    res.json({ ...safeWorker, workerAssignments: enrichedAssignments, ...(token ? { token } : {}) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.resetWorkerPin = async (req, res) => {
  try {
    const { mobileNumber, otp, newPin } = req.body || {};
    const cleanPhone = phone10(mobileNumber);
    if (cleanPhone.length !== 10) {
      return res.status(400).json({ error: 'Valid 10-digit mobile number is required' });
    }
    if (String(otp || '').trim() !== '1234') {
      return res.status(400).json({ error: 'Invalid OTP. Please enter 1234.' });
    }
    const cleanPin = String(newPin || '').trim();
    if (!/^\d{4}$/.test(cleanPin)) {
      return res.status(400).json({ error: 'New PIN must be exactly 4 digits' });
    }
    const updated = await Worker.updateMany(
      {
        cleanPhone,
        isDeleted: { $in: [false, 0, null] },
      },
      {
        $set: {
          loginPin: cleanPin,
          hasLoginAccess: true,
          updatedAt: Date.now(),
        },
      }
    );
    if (!updated.matchedCount) {
      return res.status(404).json({ error: 'No worker account found for this mobile number' });
    }
    res.json({ success: true, message: 'PIN reset successfully. Please log in.' });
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
    if (!hasTenantAccess(req.auth, { tenantId: data.tenantId, ownerUid: data.ownerUid })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const remoteId = Number(data.id);
    const cleanPhone = phone10(data.cleanPhone || data.phone);
    const previousPhone = phone10(data.previousPhone);
    const previousName = String(data.previousName || '').trim();
    const isUpdate = data.isUpdate === true;
    const identity = { tenantId: data.tenantId, id: remoteId };

    let existing = null;
    if (previousPhone) {
      existing = await Worker.findOne({ ...identity, cleanPhone: previousPhone });
      if (!existing) {
        const candidates = await Worker.find({ tenantId: data.tenantId });
        existing = candidates.find(
          (worker) => phone10(worker.cleanPhone || worker.phone) === previousPhone,
        );
      }
    }
    if (!existing && previousName) {
      existing = await Worker.findOne({ ...identity, name: previousName });
      if (!existing) {
        const candidates = await Worker.find({ ...identity });
        existing = candidates.find(
          (worker) => String(worker.name || '').trim().toLowerCase() === previousName.toLowerCase(),
        );
      }
    }
    if (!existing && isUpdate) {
      existing = await Worker.findOne(identity);
    }
    if (!existing) {
      existing = cleanPhone
        ? await Worker.findOne({ ...identity, cleanPhone })
        : await Worker.findOne({ ...identity, name: data.name });
    }
    if (!existing && cleanPhone) {
      const candidates = await Worker.find({ tenantId: data.tenantId });
      existing = candidates.find(
        (worker) => phone10(worker.cleanPhone || worker.phone) === cleanPhone,
      );
    }

    const update = { ...data, cleanPhone, updatedAt: Date.now() };
    delete update.previousPhone;
    delete update.previousName;
    delete update.isUpdate;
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
    if (!hasTenantAccess(req.auth, { tenantId })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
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
    if (!hasTenantAccess(req.auth, { tenantId })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }
    const query = { id: Number(req.params.id), tenantId };
    if (cleanPhone) query.cleanPhone = phone10(cleanPhone);
    await Worker.updateMany(query, { $set: { isDeleted: false, leftDate: '', updatedAt: Date.now() } });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
