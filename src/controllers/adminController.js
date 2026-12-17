const User = require('../models/User');
const Worker = require('../models/Worker');
const Site = require('../models/Site');
const Attendance = require('../models/Attendance');
const Advance = require('../models/Advance');
const Admin = require('../models/Admin');
const { Plan, ensureDefaultPlans } = require('../models/Plan');

const BILLING_CYCLES = new Set(['MONTHLY', 'ANNUAL']);
const safeProjection = '-_id -_backupKey -__v -passwordHash -loginPin';

// Short-TTL in-memory cache for read-heavy admin endpoints (invalidated on any admin write)
const CACHE_TTL_MS = 15000;
const responseCache = new Map();

function getCached(key) {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    responseCache.delete(key);
    return null;
  }
  return entry.data;
}

function setCached(key, data) {
  if (responseCache.size > 100) responseCache.clear();
  responseCache.set(key, { data, expiresAt: Date.now() + CACHE_TTL_MS });
  return data;
}

function invalidateCache() {
  responseCache.clear();
}
exports.invalidateCache = invalidateCache;

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pageOptions(req) {
  const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
  return { page, limit, skip: (page - 1) * limit };
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function getAdminDataFilters(req) {
  const tenantId = req.query.tenantId ? String(req.query.tenantId).trim() : '';
  const siteIdValue = req.query.siteId == null ? '' : String(req.query.siteId).trim();
  const siteTenantId = req.query.siteTenantId ? String(req.query.siteTenantId).trim() : '';
  if (!siteIdValue && !siteTenantId) return { tenantId, siteId: null, siteTenantId: '' };
  if (!siteIdValue || !siteTenantId) {
    throw httpError(400, 'siteId and siteTenantId must be provided together');
  }
  const siteId = Number(siteIdValue);
  if (!Number.isSafeInteger(siteId) || siteId < 0) {
    throw httpError(400, 'Valid siteId required');
  }
  if (tenantId && tenantId !== siteTenantId) {
    throw httpError(400, 'Selected site does not belong to the selected contractor');
  }
  return { tenantId, siteId, siteTenantId };
}

function dateInIndia(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date).reduce((result, part) => ({ ...result, [part.type]: part.value }), {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function isDeletedFlag(val) {
  return val === true || val === 1 || val === '1' || val === 'true';
}

function effectiveAttendanceUnits(att) {
  const status = String(att.status || '').trim().toUpperCase();
  if (status === 'NONE' || status === 'UNMARKED' || status === '-' || status === 'A' || status === 'ABSENT') {
    return 0;
  }
  const units = Number(att.units);
  if (Number.isFinite(units) && units >= 0) return units;
  if (status === 'H' || status === 'HALF' || status === '½' || status === '1/2') return 0.5;
  if (status === 'P½' || status === 'P+' || status === 'P+½') return 1.5;
  if (status === 'PP') return 2;
  if (status === 'PP½' || status === 'PP+') return 2.5;
  if (status === 'PPP') return 3;
  if (status === 'PPPP') return 4;
  if (status === 'PPPPP') return 5;
  return 1;
}

// MongoDB expression to compute effective units inside aggregation pipelines
const AGG_UNITS_EXPR = {
  $let: {
    vars: { st: { $toUpper: { $trim: { input: { $ifNull: ['$status', ''] } } } } },
    in: {
      $cond: [
        { $in: ['$$st', ['NONE', 'UNMARKED', '-', 'A', 'ABSENT']] },
        0,
        {
          $cond: [
            { $and: [{ $isNumber: '$units' }, { $gte: ['$units', 0] }] },
            '$units',
            {
              $switch: {
                branches: [
                  { case: { $in: ['$$st', ['H', 'HALF', '½', '1/2']] }, then: 0.5 },
                  { case: { $in: ['$$st', ['P½', 'P+', 'P+½']] }, then: 1.5 },
                  { case: { $eq: ['$$st', 'PP'] }, then: 2 },
                  { case: { $in: ['$$st', ['PP½', 'PP+']] }, then: 2.5 },
                  { case: { $eq: ['$$st', 'PPP'] }, then: 3 },
                  { case: { $eq: ['$$st', 'PPPP'] }, then: 4 },
                  { case: { $eq: ['$$st', 'PPPPP'] }, then: 5 },
                ],
                default: 1,
              },
            },
          ],
        },
      ],
    },
  },
};

/**
 * Fast MongoDB aggregation-based financial summary grouped by tenantId.
 * Runs completely inside MongoDB instead of downloading raw attendance/advance docs.
 */
async function computeTenantFinancials(tenantIds = null, { from = '', to = '', siteId = null } = {}) {
  const tenantMatch = Array.isArray(tenantIds) && tenantIds.length > 0
    ? { tenantId: { $in: tenantIds } }
    : {};
  const siteMatch = siteId == null ? tenantMatch : { ...tenantMatch, id: siteId };
  const workerMatch = siteId == null ? tenantMatch : { ...tenantMatch, defaultSiteId: siteId };

  const attMatch = { ...tenantMatch };
  const advMatch = { ...tenantMatch };
  if (siteId != null) {
    attMatch.siteId = siteId;
    advMatch.siteId = siteId;
  }
  if (from || to) {
    const range = {};
    if (from) range.$gte = String(from);
    if (to) range.$lte = String(to);
    attMatch.date = range;
    advMatch.date = range;
  }

  const [siteRows, workerRows, attAgg, advAgg] = await Promise.all([
    Site.aggregate([
      ...(Object.keys(siteMatch).length ? [{ $match: siteMatch }] : []),
      { $group: { _id: { $ifNull: ['$tenantId', 'default'] }, count: { $sum: 1 } } },
    ]),
    Worker.find(workerMatch).select('tenantId id dailyWage isDeleted').lean(),
    Attendance.aggregate([
      ...(Object.keys(attMatch).length ? [{ $match: attMatch }] : []),
      {
        $project: {
          tenantId: { $ifNull: ['$tenantId', 'default'] },
          workerId: '$workerId',
          dailyWage: { $ifNull: ['$dailyWage', 0] },
          effUnits: AGG_UNITS_EXPR,
        },
      },
      { $match: { effUnits: { $gt: 0 } } },
      {
        $group: {
          _id: { tenantId: '$tenantId', workerId: '$workerId' },
          totalHajri: { $sum: '$effUnits' },
          attendanceCount: { $sum: 1 },
          fallbackWage: { $max: '$dailyWage' },
        },
      },
    ]),
    Advance.aggregate([
      ...(Object.keys(advMatch).length ? [{ $match: advMatch }] : []),
      { $match: { amount: { $gt: 0 } } },
      {
        $group: {
          _id: { $ifNull: ['$tenantId', 'default'] },
          totalAdvances: { $sum: '$amount' },
          advancesCount: { $sum: 1 },
        },
      },
    ]),
  ]);

  const statsMap = new Map();
  const ensureTenant = (tid) => {
    const key = String(tid || 'default');
    if (!statsMap.has(key)) {
      statsMap.set(key, {
        sitesCount: 0,
        activeWorkersCount: 0,
        deletedWorkersCount: 0,
        totalWorkersCount: 0,
        attendanceCount: 0,
        totalHajri: 0,
        totalWages: 0,
        advancesCount: 0,
        totalAdvances: 0,
        netPayable: 0,
      });
    }
    return statsMap.get(key);
  };

  for (const row of siteRows) {
    ensureTenant(row._id).sitesCount = row.count;
  }

  const wageLookup = new Map();
  for (const w of workerRows) {
    const tid = String(w.tenantId || 'default');
    const st = ensureTenant(tid);
    st.totalWorkersCount += 1;
    if (isDeletedFlag(w.isDeleted)) st.deletedWorkersCount += 1;
    else st.activeWorkersCount += 1;
    wageLookup.set(`${tid}:${w.id}`, Number(w.dailyWage) || 0);
  }

  for (const row of attAgg) {
    const tid = String(row._id.tenantId || 'default');
    const st = ensureTenant(tid);
    const wage = wageLookup.get(`${tid}:${row._id.workerId}`) || Number(row.fallbackWage) || 0;
    st.attendanceCount += row.attendanceCount;
    st.totalHajri += row.totalHajri;
    st.totalWages += row.totalHajri * wage;
  }

  for (const row of advAgg) {
    const tid = String(row._id || 'default');
    const st = ensureTenant(tid);
    st.advancesCount = row.advancesCount;
    st.totalAdvances = row.totalAdvances;
  }

  for (const st of statsMap.values()) {
    st.totalHajri = Math.round(st.totalHajri * 100) / 100;
    st.totalWages = Math.round(st.totalWages);
    st.totalAdvances = Math.round(st.totalAdvances);
    st.netPayable = Math.round(st.totalWages - st.totalAdvances);
  }

  return statsMap;
}

async function listRecords(Model, req, { baseQuery = {}, searchFields = [], sort = { updatedAt: -1, id: -1 } } = {}) {
  const { page, limit, skip } = pageOptions(req);
  const query = { ...baseQuery };
  const filters = getAdminDataFilters(req);
  if (filters.tenantId) query.tenantId = filters.tenantId;
  if (filters.siteId != null) {
    const siteField = Model === Worker ? 'defaultSiteId'
      : Model === Site ? 'id'
        : Model === Attendance || Model === Advance ? 'siteId'
          : null;
    if (!siteField) throw httpError(400, 'Site filter is not supported for this record type');
    query.tenantId = filters.tenantId || filters.siteTenantId;
    query[siteField] = filters.siteId;
  }
  if (req.query.q && searchFields.length) {
    const match = new RegExp(escapeRegex(req.query.q.trim()), 'i');
    const clauses = searchFields.map((field) => ({ [field]: match }));
    const matchingContractors = await User.find({
      role: 'CONTRACTOR',
      $or: ['name', 'businessName', 'email', 'phone', 'tenantId', 'userType'].map((field) => ({ [field]: match })),
    }).select('tenantId -_id').lean();
    const matchingTenantIds = matchingContractors.map((contractor) => contractor.tenantId).filter(Boolean);
    if (matchingTenantIds.length) clauses.push({ tenantId: { $in: matchingTenantIds } });
    query.$or = clauses;
  }
  if (req.query.from || req.query.to) {
    query.date = {};
    if (req.query.from) query.date.$gte = String(req.query.from);
    if (req.query.to) query.date.$lte = String(req.query.to);
  }
  const [rawItems, total] = await Promise.all([
    Model.find(query).select('-_backupKey -__v -passwordHash -loginPin').sort(sort).skip(skip).limit(limit).lean(),
    Model.countDocuments(query),
  ]);
  const tenantIds = [...new Set(rawItems.map((item) => String(item.tenantId || 'default').trim()))];
  const contractors = tenantIds.length
    ? await User.find({ role: 'CONTRACTOR', tenantId: { $in: tenantIds } })
      .select('tenantId name businessName userType -_id').lean()
    : [];
  const contractorByTenant = new Map(contractors.map((contractor) => [String(contractor.tenantId), contractor]));
  let items = rawItems.map(({ _id, ...item }) => {
    const contractor = contractorByTenant.get(String(item.tenantId || 'default'));
    return {
      ...item,
      recordKey: String(_id),
      contractorName: item.contractorName || contractor?.name || '',
      contractorBusiness: item.contractorBusiness || contractor?.businessName || '',
      userType: item.userType || contractor?.userType || '',
    };
  });

  // Local IDs are only unique inside a contractor workspace. Always resolve
  // worker/site links with both tenantId and ID so equal IDs cannot cross-link.
  const scopeKey = (tenantId, id) => `${String(tenantId || 'default')}:${String(id ?? '')}`;
  if (Model === Site && rawItems.length) {
    const siteIds = [...new Set(rawItems.map((site) => Number(site.id)).filter(Number.isFinite))];
    const [assignedWorkers, attendanceWorkers] = await Promise.all([
      Worker.find({ tenantId: { $in: tenantIds }, defaultSiteId: { $in: siteIds }, isDeleted: { $in: [false, 0, null] } })
        .select('tenantId id defaultSiteId -_id').lean(),
      Attendance.aggregate([
        { $match: { tenantId: { $in: tenantIds }, siteId: { $in: siteIds } } },
        { $project: { tenantId: 1, siteId: 1, workerId: 1, effUnits: AGG_UNITS_EXPR } },
        { $match: { effUnits: { $gt: 0 } } },
        { $group: { _id: { tenantId: '$tenantId', siteId: '$siteId', workerId: '$workerId' } } },
      ]),
    ]);
    const assignedBySite = new Map();
    const presentBySite = new Map();
    for (const worker of assignedWorkers) {
      const key = scopeKey(worker.tenantId, worker.defaultSiteId);
      if (!assignedBySite.has(key)) assignedBySite.set(key, new Set());
      assignedBySite.get(key).add(String(worker.id));
    }
    for (const row of attendanceWorkers) {
      const { tenantId, siteId, workerId } = row._id;
      const key = scopeKey(tenantId, siteId);
      if (!presentBySite.has(key)) presentBySite.set(key, new Set());
      presentBySite.get(key).add(String(workerId));
    }
    items = items.map((site) => {
      const key = scopeKey(site.tenantId, site.id);
      const assigned = assignedBySite.get(key) || new Set();
      const present = presentBySite.get(key) || new Set();
      const allWorkers = new Set([...assigned, ...present]);
      return {
        ...site,
        assignedWorkersCount: assigned.size,
        attendanceWorkersCount: present.size,
        workersCount: allWorkers.size,
      };
    });
  } else if (Model === Attendance && rawItems.length) {
    const siteIds = [...new Set(rawItems.map((attendance) => Number(attendance.siteId)).filter(Number.isFinite))];
    const workerIds = [...new Set(rawItems.map((attendance) => Number(attendance.workerId)).filter(Number.isFinite))];
    const [sites, workers] = await Promise.all([
      Site.find({ tenantId: { $in: tenantIds }, id: { $in: siteIds } }).select('tenantId id name -_id').lean(),
      Worker.find({ tenantId: { $in: tenantIds }, id: { $in: workerIds } }).select('tenantId id name phone -_id').lean(),
    ]);
    const siteByScope = new Map(sites.map((site) => [scopeKey(site.tenantId, site.id), site]));
    const workerByScope = new Map(workers.map((worker) => [scopeKey(worker.tenantId, worker.id), worker]));
    items = items.map((attendance) => {
      const site = siteByScope.get(scopeKey(attendance.tenantId, attendance.siteId));
      const worker = workerByScope.get(scopeKey(attendance.tenantId, attendance.workerId));
      return {
        ...attendance,
        siteName: site?.name || `Site #${attendance.siteId}`,
        workerName: attendance.workerName || worker?.name || `Worker #${attendance.workerId}`,
        workerPhone: attendance.phone || worker?.phone || '',
      };
    });
  } else if (Model === Worker && rawItems.length) {
    const tenantScopedSiteIds = rawItems
      .filter((worker) => worker.defaultSiteId != null)
      .map((worker) => ({ tenantId: worker.tenantId || 'default', id: Number(worker.defaultSiteId) }));
    const siteIds = [...new Set(tenantScopedSiteIds.map((site) => site.id).filter(Number.isFinite))];
    const sites = siteIds.length
      ? await Site.find({ tenantId: { $in: tenantIds }, id: { $in: siteIds } }).select('tenantId id name -_id').lean()
      : [];
    const siteByScope = new Map(sites.map((site) => [scopeKey(site.tenantId, site.id), site]));
    items = items.map((worker) => ({
      ...worker,
      defaultSiteName: siteByScope.get(scopeKey(worker.tenantId, worker.defaultSiteId))?.name || '',
    }));
  }
  return { items, total, page, limit, pages: Math.ceil(total / limit) };
}

exports.filters = async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const cached = force ? null : getCached('admin-filters');
    if (cached) return res.json(cached);

    const [contractors, sites] = await Promise.all([
      User.find({ role: 'CONTRACTOR' })
        .select('tenantId name businessName -_id')
        .sort({ businessName: 1, name: 1 })
        .lean(),
      Site.find({})
        .select('tenantId id name location -_id')
        .sort({ name: 1, id: 1 })
        .lean(),
    ]);
    const contractorByTenant = new Map(
      contractors.map((contractor) => [String(contractor.tenantId), contractor]),
    );
    const payload = {
      contractors: contractors
        .filter((contractor) => contractor.tenantId)
        .map((contractor) => ({
          tenantId: String(contractor.tenantId),
          name: contractor.name || '',
          businessName: contractor.businessName || '',
        })),
      sites: sites
        .filter((site) => site.id != null && String(site.id).trim() !== '' && Number.isSafeInteger(Number(site.id)))
        .map((site) => {
          const tenantId = String(site.tenantId || 'default');
          const contractor = contractorByTenant.get(tenantId);
          return {
            tenantId,
            id: site.id,
            name: site.name || '',
            location: site.location || '',
            contractorName: contractor?.name || '',
            contractorBusiness: contractor?.businessName || '',
          };
        }),
    };
    res.json(setCached('admin-filters', payload));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.dashboard = async (req, res) => {
  try {
    const filters = getAdminDataFilters(req);
    const tenantId = filters.tenantId || filters.siteTenantId;
    const tenantMatch = tenantId ? { tenantId } : {};
    const siteMatch = filters.siteId == null ? {} : { siteId: filters.siteId };
    const contractorQuery = { role: 'CONTRACTOR', ...tenantMatch };
    const workerQuery = { ...tenantMatch, ...(filters.siteId == null ? {} : { defaultSiteId: filters.siteId }) };
    const siteQuery = { ...tenantMatch, ...(filters.siteId == null ? {} : { id: filters.siteId }) };
    const recordQuery = { ...tenantMatch, ...siteMatch };
    const force = req.query.refresh === '1';
    const cacheKey = `dashboard:${tenantId}:${filters.siteTenantId}:${filters.siteId ?? ''}`;
    const cached = force ? null : getCached(cacheKey);
    if (cached) return res.json(cached);

    const today = dateInIndia();
    const activeWorkerQuery = { ...workerQuery, isDeleted: { $in: [false, 0, null] } };
    const [
      contractors,
      workers,
      allWorkers,
      sites,
      attendanceToday,
      advancesToday,
      planRows,
      recentAttendance,
      recentAdvances,
      tenantStats,
    ] = await Promise.all([
      User.countDocuments(contractorQuery),
      Worker.countDocuments(activeWorkerQuery),
      Worker.countDocuments(workerQuery),
      Site.countDocuments(siteQuery),
      Attendance.countDocuments({ ...recordQuery, date: today }),
      Advance.aggregate([{ $match: { ...recordQuery, date: today } }, { $group: { _id: null, amount: { $sum: '$amount' }, count: { $sum: 1 } } }]),
      User.aggregate([
        { $match: contractorQuery },
        { $group: { _id: { $ifNull: ['$subscriptionPlan', 'FREE'] }, count: { $sum: 1 } } },
      ]),
      Attendance.find(recordQuery).select(safeProjection).sort({ date: -1, updatedAt: -1 }).limit(6).lean(),
      Advance.find(recordQuery).select(safeProjection).sort({ date: -1, updatedAt: -1 }).limit(6).lean(),
      computeTenantFinancials(tenantId ? [tenantId] : null, { siteId: filters.siteId }),
    ]);

    const recentTenantIds = [...new Set([
      ...recentAttendance.map((row) => String(row.tenantId || 'default')),
      ...recentAdvances.map((row) => String(row.tenantId || 'default')),
    ])];
    const recentSiteIds = [...new Set(recentAttendance.map((row) => Number(row.siteId)).filter(Number.isFinite))];
    const recentWorkerIds = [...new Set(recentAttendance.map((row) => Number(row.workerId)).filter(Number.isFinite))];
    const [recentSites, recentWorkers, recentContractors] = await Promise.all([
      recentSiteIds.length
        ? Site.find({ tenantId: { $in: recentTenantIds }, id: { $in: recentSiteIds } }).select('tenantId id name -_id').lean()
        : [],
      recentWorkerIds.length
        ? Worker.find({ tenantId: { $in: recentTenantIds }, id: { $in: recentWorkerIds } }).select('tenantId id name -_id').lean()
        : [],
      recentTenantIds.length
        ? User.find({ role: 'CONTRACTOR', tenantId: { $in: recentTenantIds } }).select('tenantId name businessName -_id').lean()
        : [],
    ]);
    const recentScopeKey = (tenantId, id) => `${String(tenantId || 'default')}:${String(id ?? '')}`;
    const recentSiteMap = new Map(recentSites.map((site) => [recentScopeKey(site.tenantId, site.id), site.name]));
    const recentWorkerMap = new Map(recentWorkers.map((worker) => [recentScopeKey(worker.tenantId, worker.id), worker.name]));
    const recentContractorMap = new Map(recentContractors.map((contractor) => [String(contractor.tenantId), contractor]));
    const enrichedRecentAttendance = recentAttendance.map((row) => ({
      ...row,
      workerName: row.workerName || recentWorkerMap.get(recentScopeKey(row.tenantId, row.workerId)) || `Worker #${row.workerId}`,
      siteName: recentSiteMap.get(recentScopeKey(row.tenantId, row.siteId)) || `Site #${row.siteId}`,
      contractorName: row.contractorName || recentContractorMap.get(String(row.tenantId))?.name || '',
      contractorBusiness: row.contractorBusiness || recentContractorMap.get(String(row.tenantId))?.businessName || '',
    }));
    const enrichedRecentAdvances = recentAdvances.map((row) => ({
      ...row,
      contractorName: row.contractorName || recentContractorMap.get(String(row.tenantId))?.name || '',
      contractorBusiness: row.contractorBusiness || recentContractorMap.get(String(row.tenantId))?.businessName || '',
    }));

    let totalHajri = 0;
    let totalWages = 0;
    let totalAdvances = 0;
    for (const st of tenantStats.values()) {
      totalHajri += st.totalHajri;
      totalWages += st.totalWages;
      totalAdvances += st.totalAdvances;
    }

    const payload = {
      today,
      counts: {
        contractors,
        workers,
        historicalWorkers: Math.max(0, allWorkers - workers),
        sites,
        attendanceToday,
        advancesToday: advancesToday[0]?.count || 0,
        advancesTodayAmount: advancesToday[0]?.amount || 0,
      },
      financials: {
        totalHajri: Math.round(totalHajri * 100) / 100,
        totalWages: Math.round(totalWages),
        totalAdvances: Math.round(totalAdvances),
        netPayable: Math.round(totalWages - totalAdvances),
      },
      plans: planRows.map((row) => ({ plan: row._id, count: row.count })),
      recentAttendance: enrichedRecentAttendance,
      recentAdvances: enrichedRecentAdvances,
    };

    res.json(setCached(cacheKey, payload));
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message });
  }
};

exports.contractors = async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const cacheKey = `contractors:${req.originalUrl.replace(/[&?]refresh=1/, '')}`;
    const cached = force ? null : getCached(cacheKey);
    if (cached) return res.json(cached);

    const { page, limit, skip } = pageOptions(req);
    const query = { role: 'CONTRACTOR' };
    if (req.query.q) {
      const match = new RegExp(escapeRegex(req.query.q.trim()), 'i');
      query.$or = ['name', 'businessName', 'email', 'cleanEmail', 'phone', 'cleanPhone', 'tenantId', 'country', 'state', 'district', 'userType'].map((field) => ({ [field]: match }));
    }
    if (req.query.plan) query.subscriptionPlan = String(req.query.plan).trim().toUpperCase();
    if (req.query.userType) query.userType = String(req.query.userType).trim();
    const statusFilter = String(req.query.status || '').trim().toUpperCase();
    if (statusFilter === 'FROZEN') {
      query.$and = [
        { $or: [{ isFrozen: true }, { accountStatus: 'FROZEN' }] },
        { isDeleted: { $ne: true }, accountStatus: { $ne: 'DELETED' } },
      ];
    } else if (statusFilter === 'DELETED') {
      query.$and = [
        { $or: [{ isDeleted: true }, { accountStatus: 'DELETED' }] },
      ];
    } else if (statusFilter === 'ACTIVE') {
      query.isDeleted = { $ne: true };
      query.isFrozen = { $ne: true };
      query.accountStatus = { $nin: ['FROZEN', 'DELETED'] };
    }
    const [rawItems, total] = await Promise.all([
      User.aggregate([
        { $match: query },
        {
          $addFields: {
            _sortTs: {
              $cond: [
                { $isNumber: '$createdAt' },
                { $toLong: '$createdAt' },
                {
                  $toLong: {
                    $convert: {
                      input: '$createdAt',
                      to: 'date',
                      onError: new Date(0),
                      onNull: new Date(0),
                    },
                  },
                },
              ],
            },
          },
        },
        { $sort: { _sortTs: -1, updatedAt: -1, id: -1 } },
        { $skip: skip },
        { $limit: limit },
        { $project: { _id: 0, _backupKey: 0, __v: 0, passwordHash: 0, loginPin: 0, _sortTs: 0 } },
      ]),
      User.countDocuments(query),
    ]);

    const tenantIds = rawItems.map((c) => c.tenantId).filter(Boolean);
    const statsMap = tenantIds.length ? await computeTenantFinancials(tenantIds) : new Map();

    const items = rawItems.map((contractor) => {
      const st = statsMap.get(String(contractor.tenantId || 'default')) || {
        sitesCount: 0,
        activeWorkersCount: 0,
        deletedWorkersCount: 0,
        totalWorkersCount: 0,
        attendanceCount: 0,
        totalHajri: 0,
        totalWages: 0,
        advancesCount: 0,
        totalAdvances: 0,
        netPayable: 0,
      };
      return { ...contractor, stats: st };
    });

    res.json(setCached(cacheKey, { items, total, page, limit, pages: Math.ceil(total / limit) }));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.contractorHistory = async (req, res) => {
  try {
    const tenantId = String(req.params.tenantId || '').trim();
    if (!tenantId) return res.status(400).json({ error: 'tenantId required' });

    const from = req.query.from ? String(req.query.from).trim() : '';
    const to = req.query.to ? String(req.query.to).trim() : '';
    const q = req.query.q ? String(req.query.q).trim() : '';
    const attendancePage = Math.max(1, Number.parseInt(req.query.attendancePage, 10) || 1);
    const advancePage = Math.max(1, Number.parseInt(req.query.advancePage, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const attendanceSkip = (attendancePage - 1) * limit;
    const advanceSkip = (advancePage - 1) * limit;
    const cacheKey = `history:${tenantId}:${from}:${to}:${q}:${attendancePage}:${advancePage}:${limit}`;
    const cached = req.query.refresh === '1' ? null : getCached(cacheKey);
    if (cached) return res.json(cached);

    const contractor = await User.findOne({ tenantId, role: 'CONTRACTOR' }).select(safeProjection).lean();
    if (!contractor) return res.status(404).json({ error: 'Contractor account not found' });

    const dateFilter = {};
    if (from || to) {
      dateFilter.date = {};
      if (from) dateFilter.date.$gte = from;
      if (to) dateFilter.date.$lte = to;
    }

    const [sites, workers, attAgg, advAgg, siteWorkerRows] = await Promise.all([
      Site.find({ tenantId }).select(safeProjection).sort({ id: 1 }).lean(),
      Worker.find({ tenantId }).select(safeProjection).sort({ isDeleted: 1, id: 1 }).lean(),
      Attendance.aggregate([
        { $match: { tenantId, ...dateFilter } },
        { $project: { workerId: 1, dailyWage: { $ifNull: ['$dailyWage', 0] }, effUnits: AGG_UNITS_EXPR } },
        { $match: { effUnits: { $gt: 0 } } },
        { $group: { _id: '$workerId', totalHajri: { $sum: '$effUnits' }, attendanceCount: { $sum: 1 }, fallbackWage: { $max: '$dailyWage' } } },
      ]),
      Advance.aggregate([
        { $match: { tenantId, ...dateFilter, amount: { $gt: 0 } } },
        { $group: { _id: '$workerId', totalAdvances: { $sum: '$amount' }, advancesCount: { $sum: 1 } } },
      ]),
      Attendance.aggregate([
        { $match: { tenantId, siteId: { $gt: 0 }, workerId: { $gt: 0 } } },
        { $project: { siteId: 1, workerId: 1, effUnits: AGG_UNITS_EXPR } },
        { $match: { effUnits: { $gt: 0 } } },
        { $group: { _id: { siteId: '$siteId', workerId: '$workerId' } } },
      ]),
    ]);

    const siteMap = new Map(sites.map((s) => [String(s.id), s.name]));
    const workerMap = new Map(workers.map((w) => [String(w.id), w]));
    const attByWorker = new Map(attAgg.map((r) => [String(r._id), r]));
    const advByWorker = new Map(advAgg.map((r) => [String(r._id), r]));

    const attendanceQuery = { tenantId, ...dateFilter };
    const advanceQuery = { tenantId, ...dateFilter };
    if (q) {
      const match = new RegExp(escapeRegex(q), 'i');
      const numeric = Number(q);
      const numericClauses = Number.isInteger(numeric) && numeric > 0
        ? [{ id: numeric }, { workerId: numeric }, { siteId: numeric }]
        : [];
      const matchingWorkerIds = workers
        .filter((worker) => match.test(String(worker.name || '')) || match.test(String(worker.phone || '')))
        .map((worker) => Number(worker.id))
        .filter((id) => Number.isInteger(id) && id > 0);
      const matchingSiteIds = sites
        .filter((site) => match.test(String(site.name || '')) || match.test(String(site.location || '')))
        .map((site) => Number(site.id))
        .filter((id) => Number.isInteger(id) && id > 0);
      const commonClauses = [
        { workerName: match },
        { contractorName: match },
        { contractorBusiness: match },
        { phone: match },
        { date: match },
        { notes: match },
        ...numericClauses,
      ];
      attendanceQuery.$or = [...commonClauses, { status: match }];
      advanceQuery.$or = [...commonClauses, { paymentMode: match }];
      if (matchingWorkerIds.length) {
        attendanceQuery.$or.push({ workerId: { $in: matchingWorkerIds } });
        advanceQuery.$or.push({ workerId: { $in: matchingWorkerIds } });
      }
      if (matchingSiteIds.length) {
        attendanceQuery.$or.push({ siteId: { $in: matchingSiteIds } });
        advanceQuery.$or.push({ siteId: { $in: matchingSiteIds } });
      }
    }

    const [attendances, attendanceTotal, advances, advanceTotal] = await Promise.all([
      Attendance.find(attendanceQuery).select(safeProjection).sort({ date: -1, updatedAt: -1, id: -1 }).skip(attendanceSkip).limit(limit).lean(),
      Attendance.countDocuments(attendanceQuery),
      Advance.find(advanceQuery).select(safeProjection).sort({ date: -1, updatedAt: -1, id: -1 }).skip(advanceSkip).limit(limit).lean(),
      Advance.countDocuments(advanceQuery),
    ]);

    let totalHajri = 0;
    let totalWages = 0;
    let attendanceCount = 0;
    let totalAdvances = 0;
    let advancesCount = 0;

    const enrichedWorkers = workers.map((w) => {
      const aRow = attByWorker.get(String(w.id));
      const vRow = advByWorker.get(String(w.id));
      const wHajri = Math.round((aRow?.totalHajri || 0) * 100) / 100;
      const wageRate = Number(w.dailyWage) || Number(aRow?.fallbackWage) || 0;
      const wWages = Math.round((aRow?.totalHajri || 0) * wageRate);
      const wAdvances = Math.round(vRow?.totalAdvances || 0);
      const wAttCount = aRow?.attendanceCount || 0;
      const wAdvCount = vRow?.advancesCount || 0;

      totalHajri += wHajri;
      totalWages += wWages;
      attendanceCount += wAttCount;
      totalAdvances += wAdvances;
      advancesCount += wAdvCount;

      return {
        ...w,
        defaultSiteName: siteMap.get(String(w.defaultSiteId)) || '',
        attendanceCount: wAttCount,
        totalHajri: wHajri,
        totalWages: wWages,
        advancesCount: wAdvCount,
        totalAdvances: wAdvances,
        netPayable: wWages - wAdvances,
      };
    });

    const activeWorkerIds = new Set(
      workers.filter((worker) => !isDeletedFlag(worker.isDeleted)).map((worker) => Number(worker.id)),
    );
    const siteWorkerIds = new Map();
    const addSiteWorker = (siteId, workerId) => {
      const siteKey = String(siteId || '');
      const workerKey = Number(workerId);
      if (!siteKey || !activeWorkerIds.has(workerKey)) return;
      if (!siteWorkerIds.has(siteKey)) siteWorkerIds.set(siteKey, new Set());
      siteWorkerIds.get(siteKey).add(workerKey);
    };
    for (const w of workers) {
      if (!isDeletedFlag(w.isDeleted) && w.defaultSiteId != null) addSiteWorker(w.defaultSiteId, w.id);
    }
    for (const row of siteWorkerRows) addSiteWorker(row._id.siteId, row._id.workerId);
    const siteWorkerCounts = new Map(
      [...siteWorkerIds.entries()].map(([siteId, workerIds]) => [siteId, workerIds.size]),
    );

    const enrichedSites = sites.map((s) => ({
      ...s,
      workersCount: siteWorkerCounts.get(String(s.id)) || 0,
    }));

    const enrichedAttendances = attendances.map((att) => ({
      ...att,
      siteName: siteMap.get(String(att.siteId)) || `Site #${att.siteId}`,
      workerName: att.workerName || workerMap.get(String(att.workerId))?.name || `Worker #${att.workerId}`,
    }));

    const enrichedAdvances = advances.map((adv) => ({
      ...adv,
      siteName: adv.siteId != null ? (siteMap.get(String(adv.siteId)) || `Site #${adv.siteId}`) : '-',
      workerName: adv.workerName || workerMap.get(String(adv.workerId))?.name || `Worker #${adv.workerId}`,
    }));

    const activeWorkersCount = workers.filter((w) => !isDeletedFlag(w.isDeleted)).length;

    const payload = {
      contractor,
      summary: {
        sitesCount: sites.length,
        activeWorkersCount,
        deletedWorkersCount: workers.length - activeWorkersCount,
        totalWorkersCount: workers.length,
        attendanceCount,
        totalHajri: Math.round(totalHajri * 100) / 100,
        totalWages: Math.round(totalWages),
        advancesCount,
        totalAdvances: Math.round(totalAdvances),
        netPayable: Math.round(totalWages - totalAdvances),
      },
      sites: enrichedSites,
      workers: enrichedWorkers,
      attendances: enrichedAttendances,
      advances: enrichedAdvances,
      attendancePagination: {
        page: attendancePage,
        limit,
        total: attendanceTotal,
        pages: Math.max(1, Math.ceil(attendanceTotal / limit)),
      },
      advancePagination: {
        page: advancePage,
        limit,
        total: advanceTotal,
        pages: Math.max(1, Math.ceil(advanceTotal / limit)),
      },
    };

    res.json(setCached(cacheKey, payload));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.updateContractorPlan = async (req, res) => {
  try {
    const { plan, billing, expiry } = req.body || {};
    const normalizedPlan = String(plan || '').trim().toUpperCase();
    const normalizedBilling = String(billing || 'MONTHLY').toUpperCase();
    await ensureDefaultPlans();
    const planDoc = await Plan.findOne({ id: normalizedPlan }).lean();
    if (!planDoc) return res.status(400).json({ error: 'Unsupported plan' });
    if (!BILLING_CYCLES.has(normalizedBilling)) return res.status(400).json({ error: 'Unsupported billing cycle' });
    const tenantId = String(req.params.tenantId || '').trim();
    if (!tenantId) return res.status(400).json({ error: 'tenantId required' });

    const subscriptionExpiry = normalizedPlan === 'FREE' ? 0 : Number(expiry || 0);
    if (!Number.isFinite(subscriptionExpiry) || subscriptionExpiry < 0) return res.status(400).json({ error: 'Invalid expiry timestamp' });
    const updated = await User.findOneAndUpdate(
      { tenantId, role: 'CONTRACTOR' },
      { $set: { subscriptionPlan: normalizedPlan, subscriptionBilling: normalizedBilling, subscriptionExpiry, updatedAt: Date.now() } },
      { new: true },
    ).select(safeProjection).lean();
    if (!updated) return res.status(404).json({ error: 'Contractor account not found' });
    invalidateCache();
    res.json({ success: true, contractor: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.toggleContractorFreeze = async (req, res) => {
  try {
    const tenantId = String(req.params.tenantId || '').trim();
    if (!tenantId) return res.status(400).json({ error: 'tenantId required' });
    const existing = await User.findOne({ tenantId, role: 'CONTRACTOR' }).lean();
    if (!existing) return res.status(404).json({ error: 'Contractor account not found' });
    if (existing.isDeleted || existing.accountStatus === 'DELETED') {
      return res.status(400).json({ error: 'Restore deleted contractor before freezing/unfreezing' });
    }
    const nextFrozen = !(existing.isFrozen || existing.accountStatus === 'FROZEN');
    await User.updateMany(
      { tenantId, role: 'CONTRACTOR' },
      {
        $set: {
          isFrozen: nextFrozen,
          frozenAt: nextFrozen ? Date.now() : 0,
          accountStatus: nextFrozen ? 'FROZEN' : 'ACTIVE',
          updatedAt: Date.now(),
        },
      },
    );
    const updated = await User.findOne({ tenantId, role: 'CONTRACTOR' }).select(safeProjection).lean();
    invalidateCache();
    res.json({ success: true, contractor: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.toggleContractorDelete = async (req, res) => {
  try {
    const tenantId = String(req.params.tenantId || '').trim();
    if (!tenantId) return res.status(400).json({ error: 'tenantId required' });
    const existing = await User.findOne({ tenantId, role: 'CONTRACTOR' }).lean();
    if (!existing) return res.status(404).json({ error: 'Contractor account not found' });
    const nextDeleted = !(existing.isDeleted || existing.accountStatus === 'DELETED');
    await User.updateMany(
      { tenantId, role: 'CONTRACTOR' },
      {
        $set: {
          isDeleted: nextDeleted,
          deletedAt: nextDeleted ? Date.now() : 0,
          isFrozen: nextDeleted ? false : Boolean(existing.isFrozen),
          accountStatus: nextDeleted ? 'DELETED' : 'ACTIVE',
          updatedAt: Date.now(),
        },
      },
    );
    const updated = await User.findOne({ tenantId, role: 'CONTRACTOR' }).select(safeProjection).lean();
    invalidateCache();
    res.json({ success: true, contractor: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.workers = async (req, res) => {
  try {
    const baseQuery = {};
    if (req.query.includeDeleted !== 'true') {
      baseQuery.isDeleted = { $in: [false, 0, null] };
    }
    res.json(await listRecords(Worker, req, { baseQuery, searchFields: ['name', 'phone', 'contractorName', 'contractorBusiness', 'tenantId'] }));
  } catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
};

exports.toggleWorkerDelete = async (req, res) => {
  try {
    const tenantId = String(req.params.tenantId || '').trim();
    const id = Number(req.params.id);
    if (!tenantId || !Number.isFinite(id)) return res.status(400).json({ error: 'Valid tenantId and worker id required' });

    const existing = await Worker.findOne({ tenantId, id });
    if (!existing) return res.status(404).json({ error: 'Worker not found' });

    const nextDeleted = !isDeletedFlag(existing.isDeleted);
    const updated = await Worker.findOneAndUpdate(
      { tenantId, id },
      {
        $set: {
          isDeleted: nextDeleted,
          leftDate: nextDeleted ? dateInIndia() : '',
          updatedAt: Date.now(),
        },
      },
      { new: true },
    ).select(safeProjection).lean();

    invalidateCache();
    res.json({ success: true, worker: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.sites = async (req, res) => {
  try { res.json(await listRecords(Site, req, { searchFields: ['name', 'location', 'contractorName', 'contractorBusiness', 'tenantId'] })); }
  catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
};

exports.deleteSite = async (req, res) => {
  try {
    const tenantId = String(req.params.tenantId || '').trim();
    const id = Number(req.params.id);
    if (!tenantId || !Number.isFinite(id)) return res.status(400).json({ error: 'Valid tenantId and site id required' });
    const result = await Site.deleteOne({ tenantId, id });
    if (!result.deletedCount) return res.status(404).json({ error: 'Site not found' });
    invalidateCache();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.attendances = async (req, res) => {
  try { res.json(await listRecords(Attendance, req, { searchFields: ['workerName', 'contractorName', 'contractorBusiness', 'phone', 'tenantId', 'date', 'status', 'notes'], sort: { date: -1, id: -1 } })); }
  catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
};

exports.deleteAttendance = async (req, res) => {
  try {
    const tenantId = String(req.params.tenantId || '').trim();
    const workerId = Number(req.params.workerId);
    const date = String(req.params.date || '').trim();
    if (!tenantId || !Number.isFinite(workerId) || !date) {
      return res.status(400).json({ error: 'Valid tenantId, workerId and date required' });
    }
    const result = await Attendance.deleteOne({ tenantId, workerId, date });
    if (!result.deletedCount) return res.status(404).json({ error: 'Attendance record not found' });
    invalidateCache();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.advances = async (req, res) => {
  try { res.json(await listRecords(Advance, req, { searchFields: ['workerName', 'contractorName', 'contractorBusiness', 'phone', 'tenantId', 'date', 'paymentMode', 'notes'], sort: { date: -1, id: -1 } })); }
  catch (error) { res.status(error.statusCode || 500).json({ error: error.message }); }
};

exports.deleteAdvance = async (req, res) => {
  try {
    const tenantId = String(req.params.tenantId || '').trim();
    const id = Number(req.params.id);
    if (!tenantId || !Number.isFinite(id)) return res.status(400).json({ error: 'Valid tenantId and advance id required' });
    const result = await Advance.deleteOne({ tenantId, id });
    if (!result.deletedCount) return res.status(404).json({ error: 'Advance record not found' });
    invalidateCache();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.reports = async (req, res) => {
  try {
    const filters = getAdminDataFilters(req);
    const tenantId = filters.tenantId || filters.siteTenantId;
    const from = req.query.from ? String(req.query.from).trim() : '';
    const to = req.query.to ? String(req.query.to).trim() : '';
    const q = req.query.q ? String(req.query.q).trim().toLowerCase() : '';

    const force = req.query.refresh === '1';
    const cacheKey = `reports:${tenantId}:${filters.siteId ?? ''}:${from}:${to}:${q}`;
    const cached = force ? null : getCached(cacheKey);
    if (cached) return res.json(cached);

    const contractorQuery = { role: 'CONTRACTOR' };
    if (tenantId) contractorQuery.tenantId = tenantId;
    const contractors = await User.find(contractorQuery).select(safeProjection).sort({ createdAt: -1 }).lean();

    const tenantIds = contractors.map((c) => c.tenantId).filter(Boolean);
    const statsMap = await computeTenantFinancials(tenantIds.length ? tenantIds : null, {
      from,
      to,
      siteId: filters.siteId,
    });

    let rows = contractors.map((c) => {
      const st = statsMap.get(String(c.tenantId || 'default')) || {
        sitesCount: 0,
        activeWorkersCount: 0,
        deletedWorkersCount: 0,
        totalWorkersCount: 0,
        attendanceCount: 0,
        totalHajri: 0,
        totalWages: 0,
        advancesCount: 0,
        totalAdvances: 0,
        netPayable: 0,
      };
      return {
        tenantId: c.tenantId,
        contractorName: c.name || '-',
        businessName: c.businessName || '-',
        phone: c.phone || c.email || '-',
        plan: c.subscriptionPlan || 'FREE',
        ...st,
      };
    });

    if (q) {
      rows = rows.filter((r) =>
        String(r.contractorName).toLowerCase().includes(q) ||
        String(r.businessName).toLowerCase().includes(q) ||
        String(r.phone).toLowerCase().includes(q) ||
        String(r.tenantId).toLowerCase().includes(q)
      );
    }

    const totals = rows.reduce((acc, r) => ({
      contractors: acc.contractors + 1,
      sitesCount: acc.sitesCount + r.sitesCount,
      activeWorkersCount: acc.activeWorkersCount + r.activeWorkersCount,
      totalHajri: Math.round((acc.totalHajri + r.totalHajri) * 100) / 100,
      totalWages: acc.totalWages + r.totalWages,
      totalAdvances: acc.totalAdvances + r.totalAdvances,
      netPayable: acc.netPayable + r.netPayable,
    }), {
      contractors: 0, sitesCount: 0, activeWorkersCount: 0, totalHajri: 0, totalWages: 0, totalAdvances: 0, netPayable: 0,
    });

    res.json(setCached(cacheKey, { items: rows, totals, total: rows.length }));
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message });
  }
};

exports.settings = async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const cached = force ? null : getCached('settings');
    if (cached) return res.json(cached);

    const [admins, contractorsCount, workersCount, sitesCount, attendancesCount, advancesCount, recentSyncs] = await Promise.all([
      Admin.find({}).select('-_id -passwordHash -tokenVersion -__v').sort({ createdAt: -1 }).lean(),
      User.countDocuments({ role: 'CONTRACTOR' }),
      Worker.countDocuments({}),
      Site.countDocuments({}),
      Attendance.countDocuments({}),
      Advance.countDocuments({}),
      User.find({ role: 'CONTRACTOR' }).select('name businessName tenantId subscriptionPlan updatedAt createdAt -_id').sort({ updatedAt: -1 }).limit(8).lean(),
    ]);

    res.json(setCached('settings', {
      serverTime: new Date().toISOString(),
      collections: {
        contractors: contractorsCount,
        workers: workersCount,
        sites: sitesCount,
        attendances: attendancesCount,
        advances: advancesCount,
      },
      admins,
      recentSyncs,
    }));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.plans = async (req, res) => {
  try {
    const force = req.query.refresh === '1';
    const cached = force ? null : getCached('plans');
    if (cached) return res.json(cached);

    await ensureDefaultPlans();
    const [planDocs, countRows] = await Promise.all([
      Plan.find({}).select('-_id -__v').sort({ sortOrder: 1, monthlyPrice: 1 }).lean(),
      User.aggregate([
        { $match: { role: 'CONTRACTOR' } },
        { $group: { _id: { $ifNull: ['$subscriptionPlan', 'FREE'] }, count: { $sum: 1 } } },
      ]),
    ]);
    const countsMap = new Map(countRows.map((r) => [String(r._id).toUpperCase(), r.count]));
    const items = planDocs.map((p) => ({
      ...p,
      contractorCount: countsMap.get(String(p.id).toUpperCase()) || 0,
    }));
    res.json(setCached('plans', { items }));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.createPlan = async (req, res) => {
  try {
    await ensureDefaultPlans();
    const body = req.body || {};
    const id = String(body.id || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const title = String(body.title || '').trim();
    if (!id || !title) return res.status(400).json({ error: 'Plan id and title are required' });

    const existing = await Plan.findOne({ id }).lean();
    if (existing) return res.status(409).json({ error: `Plan "${id}" already exists` });

    const features = Array.isArray(body.features)
      ? body.features.map((f) => String(f).trim()).filter(Boolean)
      : String(body.features || '').split(',').map((f) => f.trim()).filter(Boolean);

    const created = await Plan.create({
      id,
      title,
      monthlyPrice: Math.max(0, Number(body.monthlyPrice) || 0),
      annualPrice: Math.max(0, Number(body.annualPrice) || 0),
      maxWorkers: Math.max(1, Number(body.maxWorkers) || 5),
      hasAds: Boolean(body.hasAds),
      allowReportDownload: body.allowReportDownload !== false,
      allowWhatsAppShare: body.allowWhatsAppShare !== false,
      description: String(body.description || '').trim(),
      badge: String(body.badge || '').trim(),
      color: String(body.color || 'blue').trim(),
      features,
      sortOrder: Number(body.sortOrder) || 10,
      isActive: body.isActive !== false,
      updatedAt: Date.now(),
    });
    invalidateCache();
    res.status(201).json({ success: true, plan: created.toObject({ versionKey: false }) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.updatePlan = async (req, res) => {
  try {
    await ensureDefaultPlans();
    const id = String(req.params.id || '').trim().toUpperCase();
    if (!id) return res.status(400).json({ error: 'Plan id required' });

    const body = req.body || {};
    const updates = { updatedAt: Date.now() };
    if (body.title !== undefined) updates.title = String(body.title).trim();
    if (body.monthlyPrice !== undefined) updates.monthlyPrice = Math.max(0, Number(body.monthlyPrice) || 0);
    if (body.annualPrice !== undefined) updates.annualPrice = Math.max(0, Number(body.annualPrice) || 0);
    if (body.maxWorkers !== undefined) updates.maxWorkers = Math.max(1, Number(body.maxWorkers) || 5);
    if (body.hasAds !== undefined) updates.hasAds = Boolean(body.hasAds);
    if (body.allowReportDownload !== undefined) updates.allowReportDownload = Boolean(body.allowReportDownload);
    if (body.allowWhatsAppShare !== undefined) updates.allowWhatsAppShare = Boolean(body.allowWhatsAppShare);
    if (body.description !== undefined) updates.description = String(body.description).trim();
    if (body.badge !== undefined) updates.badge = String(body.badge).trim();
    if (body.color !== undefined) updates.color = String(body.color).trim();
    if (body.sortOrder !== undefined) updates.sortOrder = Number(body.sortOrder) || 0;
    if (body.isActive !== undefined) updates.isActive = Boolean(body.isActive);
    if (body.features !== undefined) {
      updates.features = Array.isArray(body.features)
        ? body.features.map((f) => String(f).trim()).filter(Boolean)
        : String(body.features || '').split(',').map((f) => f.trim()).filter(Boolean);
    }

    const updated = await Plan.findOneAndUpdate(
      { id },
      { $set: updates },
      { new: true },
    ).select('-_id -__v').lean();
    if (!updated) return res.status(404).json({ error: 'Plan not found' });
    invalidateCache();
    res.json({ success: true, plan: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.deletePlan = async (req, res) => {
  try {
    const id = String(req.params.id || '').trim().toUpperCase();
    if (!id) return res.status(400).json({ error: 'Plan id required' });
    if (id === 'FREE') return res.status(400).json({ error: 'Cannot delete the default FREE plan' });

    const inUse = await User.countDocuments({ role: 'CONTRACTOR', subscriptionPlan: id });
    if (inUse > 0) {
      return res.status(400).json({ error: `${inUse} contractor(s) are currently on ${id}. Reassign them or disable the plan instead.` });
    }
    const result = await Plan.deleteOne({ id });
    if (!result.deletedCount) return res.status(404).json({ error: 'Plan not found' });
    invalidateCache();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
