require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const mongoose = require('mongoose');

const DRY_RUN = process.argv.includes('--dry-run');

function ts(doc) {
  const u = Number(doc.updatedAt || 0);
  if (Number.isFinite(u) && u > 0) return u;
  const c = Number(doc.createdAt || 0);
  if (Number.isFinite(c) && c > 0) return c;
  const parsed = Date.parse(doc.updatedAt || doc.createdAt || '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function isPlaceholderName(name) {
  const n = String(name || '').trim().toLowerCase();
  return !n || n.startsWith('worker (') || n === 'worker';
}

function pickBestUser(docs) {
  return [...docs].sort((a, b) => {
    const paidA = a.subscriptionPlan && a.subscriptionPlan !== 'FREE' ? 1 : 0;
    const paidB = b.subscriptionPlan && b.subscriptionPlan !== 'FREE' ? 1 : 0;
    if (paidB !== paidA) return paidB - paidA;
    const verA = a.subscriptionVerified ? 1 : 0;
    const verB = b.subscriptionVerified ? 1 : 0;
    if (verB !== verA) return verB - verA;
    const locA = (a.country ? 1 : 0) + (a.state ? 1 : 0) + (a.district ? 1 : 0) + (a.userType ? 1 : 0);
    const locB = (b.country ? 1 : 0) + (b.state ? 1 : 0) + (b.district ? 1 : 0) + (b.userType ? 1 : 0);
    if (locB !== locA) return locB - locA;
    return ts(b) - ts(a);
  })[0];
}

function pickBestWorker(docs) {
  return [...docs].sort((a, b) => {
    const delA = a.isDeleted ? 1 : 0;
    const delB = b.isDeleted ? 1 : 0;
    if (delA !== delB) return delA - delB;
    const nameA = isPlaceholderName(a.name) ? 0 : 1;
    const nameB = isPlaceholderName(b.name) ? 0 : 1;
    if (nameB !== nameA) return nameB - nameA;
    const loginA = a.hasLoginAccess ? 1 : 0;
    const loginB = b.hasLoginAccess ? 1 : 0;
    if (loginB !== loginA) return loginB - loginA;
    const wageA = Number(a.dailyWage || 0) > 0 && Number(a.dailyWage) !== 500 ? 1 : 0;
    const wageB = Number(b.dailyWage || 0) > 0 && Number(b.dailyWage) !== 500 ? 1 : 0;
    if (wageB !== wageA) return wageB - wageA;
    return ts(b) - ts(a);
  })[0];
}

async function dedupeUsers(db) {
  const col = db.collection('users');
  const docs = await col.find({}).toArray();
  const groups = new Map();
  for (const d of docs) {
    const key = d.tenantId && d.tenantId !== 'default'
      ? `${d.tenantId}::${d.role || 'CONTRACTOR'}`
      : `${d.tenantId || 'default'}::${d.role || 'CONTRACTOR'}::${d.cleanPhone || ''}::${d.cleanEmail || ''}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }

  let deleted = 0;
  for (const list of groups.values()) {
    if (list.length <= 1) continue;
    const winner = pickBestUser(list);
    const mergedPatch = {};
    for (const field of ['name', 'businessName', 'email', 'cleanEmail', 'phone', 'cleanPhone', 'passwordHash', 'country', 'state', 'district', 'userType', 'ownerUid']) {
      if (!winner[field]) {
        const donor = list.find((d) => d[field]);
        if (donor) mergedPatch[field] = donor[field];
      }
    }
    const loserIds = list.filter((d) => String(d._id) !== String(winner._id)).map((d) => d._id);
    if (!DRY_RUN) {
      if (Object.keys(mergedPatch).length > 0) {
        await col.updateOne({ _id: winner._id }, { $set: mergedPatch });
      }
      await col.deleteMany({ _id: { $in: loserIds } });
    }
    deleted += loserIds.length;
  }
  console.log(`users: ${docs.length} -> ${docs.length - deleted} (removed ${deleted})`);
}

async function dedupeWorkers(db) {
  const col = db.collection('workers');
  const docs = await col.find({}).toArray();
  const groups = new Map();

  for (const d of docs) {
    const tid = String(d.tenantId || 'default');
    const phone = String(d.cleanPhone || '').trim();
    let key;
    if (phone.length >= 10) {
      key = `${tid}::phone::${phone}`;
    } else if (tid !== 'default') {
      key = `${tid}::id::${d.id}::${String(d.name || '').trim().toLowerCase()}`;
    } else {
      key = `${tid}::id::${d.id}::${String(d.name || '').trim().toLowerCase()}`;
    }
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }

  let deleted = 0;
  for (const list of groups.values()) {
    if (list.length <= 1) continue;
    const winner = pickBestWorker(list);
    const loserIds = list.filter((d) => String(d._id) !== String(winner._id)).map((d) => d._id);
    if (!DRY_RUN) {
      await col.deleteMany({ _id: { $in: loserIds } });
    }
    deleted += loserIds.length;
  }

  // Second pass: within non-default tenants, dedupe identical (tenantId, id) if same name
  const remaining = DRY_RUN ? docs : await col.find({}).toArray();
  const idGroups = new Map();
  for (const d of remaining) {
    const tid = String(d.tenantId || 'default');
    if (tid === 'default') continue;
    const key = `${tid}::${d.id}::${String(d.name || '').trim().toLowerCase()}`;
    if (!idGroups.has(key)) idGroups.set(key, []);
    idGroups.get(key).push(d);
  }
  for (const list of idGroups.values()) {
    if (list.length <= 1) continue;
    const winner = pickBestWorker(list);
    const loserIds = list.filter((d) => String(d._id) !== String(winner._id)).map((d) => d._id);
    if (!DRY_RUN) {
      await col.deleteMany({ _id: { $in: loserIds } });
    }
    deleted += loserIds.length;
  }

  console.log(`workers: ${docs.length} -> ${docs.length - deleted} (removed ${deleted})`);
}

async function dedupeSites(db) {
  const col = db.collection('sites');
  const docs = await col.find({}).toArray();
  const groups = new Map();
  for (const d of docs) {
    const tid = String(d.tenantId || 'default');
    const name = String(d.name || '').trim().toLowerCase();
    const key = tid !== 'default' ? `${tid}::${d.id}` : `${tid}::${d.id}::${name}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  let deleted = 0;
  for (const list of groups.values()) {
    if (list.length <= 1) continue;
    const winner = [...list].sort((a, b) => ts(b) - ts(a))[0];
    const loserIds = list.filter((d) => String(d._id) !== String(winner._id)).map((d) => d._id);
    if (!DRY_RUN) {
      await col.deleteMany({ _id: { $in: loserIds } });
    }
    deleted += loserIds.length;
  }
  console.log(`sites: ${docs.length} -> ${docs.length - deleted} (removed ${deleted})`);
}

async function dedupeAttendances(db) {
  const col = db.collection('attendances');
  const docs = await col.find({}).toArray();
  const groups = new Map();
  for (const d of docs) {
    const tid = String(d.tenantId || 'default');
    const wid = Number(d.workerId || 0);
    const date = String(d.date || '').trim();
    const phone = String(d.cleanPhone || '').trim();
    const key = wid > 0
      ? `${tid}::${wid}::${date}${tid === 'default' && phone ? `::${phone}` : ''}`
      : `${tid}::phone::${phone}::${date}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  let deleted = 0;
  for (const list of groups.values()) {
    if (list.length <= 1) continue;
    const winner = [...list].sort((a, b) => {
      const ua = Number(a.units || 0);
      const ub = Number(b.units || 0);
      if (ub !== ua) return ub - ua;
      return ts(b) - ts(a);
    })[0];
    const loserIds = list.filter((d) => String(d._id) !== String(winner._id)).map((d) => d._id);
    if (!DRY_RUN) {
      await col.deleteMany({ _id: { $in: loserIds } });
    }
    deleted += loserIds.length;
  }
  console.log(`attendances: ${docs.length} -> ${docs.length - deleted} (removed ${deleted})`);
}

async function dedupeAdvances(db) {
  const col = db.collection('advances');
  const docs = await col.find({}).toArray();
  const groups = new Map();
  for (const d of docs) {
    const tid = String(d.tenantId || 'default');
    const key = `${tid}::${d.workerId}::${String(d.date || '').trim()}::${Number(d.amount || 0)}::${String(d.notes || '').trim()}::${String(d.paymentMode || 'CASH').trim()}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  }
  let deleted = 0;
  for (const list of groups.values()) {
    if (list.length <= 1) continue;
    const winner = [...list].sort((a, b) => ts(b) - ts(a))[0];
    const loserIds = list.filter((d) => String(d._id) !== String(winner._id)).map((d) => d._id);
    if (!DRY_RUN) {
      await col.deleteMany({ _id: { $in: loserIds } });
    }
    deleted += loserIds.length;
  }
  console.log(`advances: ${docs.length} -> ${docs.length - deleted} (removed ${deleted})`);
}

async function main() {
  console.log(DRY_RUN ? '--- DRY RUN ---' : '--- LIVE DEDUPLICATION ---');
  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;
  await dedupeUsers(db);
  await dedupeWorkers(db);
  await dedupeSites(db);
  await dedupeAttendances(db);
  await dedupeAdvances(db);
  await mongoose.disconnect();
  console.log('Done.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
