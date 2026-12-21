const https = require('node:https');
const User = require('../models/User');
const Worker = require('../models/Worker');
const Site = require('../models/Site');
const Attendance = require('../models/Attendance');
const Advance = require('../models/Advance');
const { Plan, ensureDefaultPlans } = require('../models/Plan');
const SubscriptionPayment = require('../models/SubscriptionPayment');
const Notification = require('../models/Notification');
const AdMobEntry = require('../models/AdMobEntry');
const PlayStoreConfig = require('../models/PlayStoreConfig');
const { sendPushToTarget } = require('../utils/fcmSender');

// --- Push Notifications ---
exports.listNotifications = async (_req, res) => {
  try {
    const items = await Notification.find({}).sort({ createdAt: -1 }).limit(100).lean();
    res.json({
      items: items.map((n) => ({ ...n, id: String(n._id), _id: undefined, __v: undefined })),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.createNotification = async (req, res) => {
  try {
    const { title, message, target = 'ALL', priority = 'INFO' } = req.body || {};
    if (!String(title || '').trim() || !String(message || '').trim()) {
      return res.status(400).json({ error: 'Title and message are required' });
    }
    const created = await Notification.create({
      title: String(title).trim(),
      message: String(message).trim(),
      target: ['ALL', 'CONTRACTORS', 'WORKERS', 'PAID_PLANS'].includes(target) ? target : 'ALL',
      priority: ['INFO', 'WARNING', 'PROMO'].includes(priority) ? priority : 'INFO',
      createdBy: req.admin?.email || 'Admin',
      createdAt: Date.now(),
    });
    const obj = created.toObject();
    const fcm = await sendPushToTarget({
      title: obj.title,
      message: obj.message,
      target: obj.target,
      priority: obj.priority,
      notificationId: String(obj._id),
    });
    res.status(201).json({
      success: true,
      item: { ...obj, id: String(obj._id), _id: undefined, __v: undefined },
      fcm,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.deleteNotification = async (req, res) => {
  try {
    const result = await Notification.deleteOne({ _id: req.params.id });
    if (!result.deletedCount) return res.status(404).json({ error: 'Notification not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// --- Subscriber Count & Amount ---
exports.getSubscribersSummary = async (req, res) => {
  try {
    await ensureDefaultPlans();
    const plans = await Plan.find({}).select('-_id -__v').lean();
    const plansById = Object.fromEntries(plans.map((p) => [p.id, p]));

    const contractors = await User.find({ role: 'CONTRACTOR' })
      .select('-_id -_backupKey -__v -passwordHash')
      .sort({ updatedAt: -1 })
      .lean();

    const now = Date.now();
    const q = String(req.query.q || '').trim().toLowerCase();
    const planFilter = String(req.query.plan || '').trim().toUpperCase();

    const breakdownMap = {};
    for (const p of plans) {
      breakdownMap[p.id] = {
        planId: p.id,
        title: p.title,
        count: 0,
        activeCount: 0,
        expiredCount: 0,
        totalAmount: 0,
      };
    }

    let paidCount = 0;
    let activePaidCount = 0;
    let totalRevenue = 0;

    const enriched = contractors.map((u) => {
      const planId = String(u.subscriptionPlan || 'FREE').toUpperCase();
      const billing = String(u.subscriptionBilling || 'MONTHLY').toUpperCase();
      const plan = plansById[planId];
      const amount = plan
        ? (billing === 'ANNUAL' ? Number(plan.annualPrice || 0) : Number(plan.monthlyPrice || 0))
        : 0;
      const expiry = Number(u.subscriptionExpiry || 0);
      const isPaid = planId !== 'FREE';
      const isExpired = isPaid && expiry > 0 && expiry < now;
      const paymentId = String(u.subscriptionPurchaseToken || '').trim();
      const paymentSource = !isPaid
        ? 'FREE'
        : paymentId.startsWith('pay_')
          ? 'RAZORPAY'
          : paymentId
            ? 'GOOGLE_PLAY'
            : 'ADMIN';
      const location = [u.district, u.state, u.country].filter(Boolean).join(', ');
      const accountStatus = u.isDeleted ? 'DELETED' : (u.isFrozen ? 'FROZEN' : 'ACTIVE');

      if (!breakdownMap[planId]) {
        breakdownMap[planId] = {
          planId,
          title: plan?.title || planId,
          count: 0,
          activeCount: 0,
          expiredCount: 0,
          totalAmount: 0,
        };
      }
      breakdownMap[planId].count += 1;
      if (isExpired) breakdownMap[planId].expiredCount += 1;
      else breakdownMap[planId].activeCount += 1;

      if (isPaid) {
        paidCount += 1;
        if (!isExpired) activePaidCount += 1;
        breakdownMap[planId].totalAmount += amount;
        totalRevenue += amount;
      }

      return {
        tenantId: u.tenantId,
        name: u.name,
        businessName: u.businessName,
        phone: u.phone,
        email: u.email,
        location,
        accountStatus,
        subscriptionPlan: planId,
        subscriptionBilling: billing,
        subscriptionExpiry: expiry,
        paymentId,
        paymentSource,
        amount,
        isPaid,
        status: !isPaid ? 'FREE' : (isExpired ? 'EXPIRED' : 'ACTIVE'),
      };
    });

    const filtered = enriched.filter((item) => {
      if (planFilter === 'PAID' && !item.isPaid) return false;
      if (planFilter && planFilter !== 'PAID' && item.subscriptionPlan !== planFilter) return false;
      if (q) {
        const hay = `${item.name} ${item.businessName} ${item.phone} ${item.email} ${item.tenantId} ${item.paymentId} ${item.location}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    const payments = await SubscriptionPayment.find({}).sort({ paidAt: -1 }).limit(100).lean();
    const razorpayRevenue = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

    res.json({
      summary: {
        totalContractors: contractors.length,
        paidSubscribers: paidCount,
        activePaidSubscribers: activePaidCount,
        freeUsers: contractors.length - paidCount,
        totalRevenue,
        razorpayRevenue,
        paymentTransactionsCount: payments.length,
      },
      planBreakdown: Object.values(breakdownMap),
      items: filtered,
      payments: payments.map((p) => ({ ...p, id: String(p._id), _id: undefined, __v: undefined })),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// --- AdMob Earned Amount ---
exports.listAdMobEntries = async (_req, res) => {
  try {
    const items = await AdMobEntry.find({}).sort({ date: -1, createdAt: -1 }).limit(180).lean();
    const totals = items.reduce(
      (acc, row) => {
        const earned = Number(row.earnedAmountInr || 0);
        const imps = Number(row.impressions || 0);
        const clks = Number(row.clicks || 0);
        acc.totalEarned += earned;
        acc.totalImpressions += imps;
        acc.totalClicks += clks;
        if (row.placement === 'WORKER_PORTAL') {
          acc.workerPortalEarned += earned;
          acc.workerPortalImpressions += imps;
          acc.workerPortalClicks += clks;
          acc.workerPortalCount += 1;
        } else if (row.placement === 'CONTRACTOR_BANNER' || row.placement === 'INTERSTITIAL') {
          acc.contractorPortalEarned += earned;
          acc.contractorPortalImpressions += imps;
          acc.contractorPortalClicks += clks;
          acc.contractorPortalCount += 1;
        } else {
          acc.combinedEarned += earned;
        }
        return acc;
      },
      {
        totalEarned: 0,
        totalImpressions: 0,
        totalClicks: 0,
        workerPortalEarned: 0,
        workerPortalImpressions: 0,
        workerPortalClicks: 0,
        workerPortalCount: 0,
        contractorPortalEarned: 0,
        contractorPortalImpressions: 0,
        contractorPortalClicks: 0,
        contractorPortalCount: 0,
        combinedEarned: 0,
      },
    );

    res.json({
      totals,
      items: items.map((row) => ({ ...row, id: String(row._id), _id: undefined, __v: undefined })),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.createAdMobEntry = async (req, res) => {
  try {
    const {
      date,
      placement = 'ALL',
      impressions = 0,
      clicks = 0,
      earnedAmountInr = 0,
      notes = '',
    } = req.body || {};
    if (!date) return res.status(400).json({ error: 'Date is required (YYYY-MM-DD)' });

    const created = await AdMobEntry.create({
      date: String(date).trim(),
      placement: ['ALL', 'CONTRACTOR_BANNER', 'WORKER_PORTAL', 'INTERSTITIAL'].includes(placement)
        ? placement
        : 'ALL',
      impressions: Math.max(0, Number(impressions) || 0),
      clicks: Math.max(0, Number(clicks) || 0),
      earnedAmountInr: Math.max(0, Number(earnedAmountInr) || 0),
      notes: String(notes || '').trim(),
      createdAt: Date.now(),
    });
    const obj = created.toObject();
    res.status(201).json({
      success: true,
      item: { ...obj, id: String(obj._id), _id: undefined, __v: undefined },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.deleteAdMobEntry = async (req, res) => {
  try {
    const result = await AdMobEntry.deleteOne({ _id: req.params.id });
    if (!result.deletedCount) return res.status(404).json({ error: 'AdMob entry not found' });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// --- Play Store Data (Rating, Count, Downloads) ---
function fetchHtml(url) {
  return new Promise((resolve, reject) => {
    https
      .get(
        url,
        {
          headers: {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            'Accept-Language': 'en-US,en;q=0.9',
          },
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error(`Play Store returned HTTP ${res.statusCode}`));
          }
          let html = '';
          res.on('data', (chunk) => {
            html += chunk;
          });
          res.on('end', () => resolve(html));
        },
      )
      .on('error', reject);
  });
}

exports.getPlayStoreData = async (_req, res) => {
  try {
    let doc = await PlayStoreConfig.findOne({ key: 'primary' }).select('-_id -__v').lean();
    if (!doc) {
      doc = (await PlayStoreConfig.create({ key: 'primary' })).toObject();
      delete doc._id;
      delete doc.__v;
    }
    res.json(doc);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.updatePlayStoreData = async (req, res) => {
  try {
    const {
      packageName,
      appTitle,
      rating,
      ratingCount,
      downloads,
      version,
      syncLive,
    } = req.body || {};

    let existing = await PlayStoreConfig.findOne({ key: 'primary' }).lean();
    const pkg = String(packageName || existing?.packageName || 'com.aistudio.hazriap.wqkrv').trim();

    if (syncLive) {
      try {
        const url = `https://play.google.com/store/apps/details?id=${encodeURIComponent(pkg)}&hl=en&gl=IN`;
        const html = await fetchHtml(url);
        const ratingMatch = html.match(/Rated\s+([\d.]+)\s+stars/i) || html.match(/"ratingValue"\s*:\s*"?([\d.]+)"?/i);
        const countMatch = html.match(/([\d,]+)\s+reviews/i) || html.match(/"ratingCount"\s*:\s*"?(\d+)"?/i);
        const downloadsMatch = html.match(/([0-9,]+\+?)\s*<\/div>\s*<div[^>]*>Downloads/i) || html.match(/"interactionCount"\s*:\s*"?([^"]+)"?/i);

        const nextRating = ratingMatch ? Number(ratingMatch[1]) : (existing?.rating || 0);
        const nextCount = countMatch ? Number(String(countMatch[1]).replace(/,/g, '')) : (existing?.ratingCount || 0);
        const nextDownloads = downloadsMatch ? String(downloadsMatch[1]).trim() : (existing?.downloads || '0');

        const updated = await PlayStoreConfig.findOneAndUpdate(
          { key: 'primary' },
          {
            $set: {
              packageName: pkg,
              rating: nextRating,
              ratingCount: nextCount,
              downloads: nextDownloads,
              lastSyncedAt: Date.now(),
              updatedAt: Date.now(),
            },
          },
          { upsert: true, new: true },
        ).select('-_id -__v').lean();

        return res.json({ success: true, syncedLive: true, item: updated });
      } catch (err) {
        return res.status(502).json({ error: `Could not fetch live Play Store page: ${err.message}` });
      }
    }

    const updates = {
      packageName: pkg,
      updatedAt: Date.now(),
    };
    if (appTitle !== undefined) updates.appTitle = String(appTitle).trim();
    if (rating !== undefined) updates.rating = Math.min(5, Math.max(0, Number(rating) || 0));
    if (ratingCount !== undefined) updates.ratingCount = Math.max(0, Number(ratingCount) || 0);
    if (downloads !== undefined) updates.downloads = String(downloads).trim();
    if (version !== undefined) updates.version = String(version).trim();

    const updated = await PlayStoreConfig.findOneAndUpdate(
      { key: 'primary' },
      { $set: updates },
      { upsert: true, new: true },
    ).select('-_id -__v').lean();

    res.json({ success: true, item: updated });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

// --- Worker Muster Card ---
exports.getWorkerMusterCard = async (req, res) => {
  try {
    const tenantId = String(req.params.tenantId || '').trim();
    const workerId = Number(req.params.workerId);
    if (!tenantId || !Number.isFinite(workerId)) {
      return res.status(400).json({ error: 'Valid tenantId and workerId are required' });
    }

    const now = new Date();
    const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || ''))
      ? String(req.query.month)
      : defaultMonth;

    const [yearNum, monthNum] = month.split('-').map(Number);
    const daysInMonth = new Date(yearNum, monthNum, 0).getDate();

    const [worker, contractor, sites, attendances, advances] = await Promise.all([
      Worker.findOne({ tenantId, id: workerId }).select('-_id -_backupKey -__v -loginPin').lean(),
      User.findOne({ tenantId, role: 'CONTRACTOR' }).select('-_id -_backupKey -__v -passwordHash').lean(),
      Site.find({ tenantId }).select('-_id -_backupKey -__v').lean(),
      Attendance.find({ tenantId, workerId, date: { $regex: `^${month}-` } }).select('-_id -_backupKey -__v').lean(),
      Advance.find({ tenantId, workerId, date: { $regex: `^${month}-` } }).select('-_id -_backupKey -__v').lean(),
    ]);

    if (!worker) {
      return res.status(404).json({ error: 'Worker not found' });
    }

    const sitesById = Object.fromEntries(sites.map((s) => [s.id, s.name]));
    const siteName = (worker.defaultSiteId && sitesById[worker.defaultSiteId]) || 'All Sites';
    const contractorName = contractor?.businessName || contractor?.name || tenantId;
    const dailyWage = Number(worker.dailyWage || 500);
    const cleanPhone = String(worker.cleanPhone || worker.phone || '').replace(/\D/g, '').slice(-10);

    const matchOr = [{ tenantId, workerId }];
    if (cleanPhone.length === 10) {
      matchOr.push({ cleanPhone, tenantId: { $in: [tenantId, 'default'] } });
    }

    const [matchedAtts, matchedAdvs] = await Promise.all([
      Attendance.find({ $or: matchOr, date: { $regex: `^${month}-` } }).select('-_id -_backupKey -__v').lean(),
      Advance.find({ $or: matchOr, date: { $regex: `^${month}-` } }).select('-_id -_backupKey -__v').lean(),
    ]);

    const attByDay = {};
    for (const a of matchedAtts) {
      const day = Number(String(a.date || '').split('-').pop());
      if (!day) continue;
      const status = String(a.status || 'P');
      const units = status === 'A' ? 0 : Number(a.units ?? (status === '½' ? 0.5 : status === 'P½' ? 1.5 : status === 'PP' ? 2 : 1));
      const existing = attByDay[day];
      if (!existing || units > existing.units) {
        attByDay[day] = { status, units };
      }
    }
    let totalHajri = 0;
    for (const entry of Object.values(attByDay)) {
      totalHajri += Number(entry.units || 0);
    }

    const advByDay = {};
    let totalAdvance = 0;
    for (const adv of matchedAdvs) {
      const day = Number(String(adv.date || '').split('-').pop());
      const amt = Number(adv.amount || 0);
      totalAdvance += amt;
      if (day) {
        advByDay[day] = (advByDay[day] || 0) + amt;
      }
    }

    const totalPay = totalHajri * dailyWage;
    const balance = totalPay - totalAdvance;

    res.json({
      month,
      daysInMonth,
      contractorName,
      siteName,
      worker,
      attByDay,
      advByDay,
      totals: {
        totalHajri,
        totalPay,
        totalAdvance,
        balance,
      },
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
