const router = require('express').Router();
const Notification = require('../models/Notification');
const DeviceToken = require('../models/DeviceToken');
const { verifyAppToken } = require('../utils/appAuth');

function extractOptionalAuth(req) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ')) return null;
  try {
    return verifyAppToken(header.slice(7).trim());
  } catch {
    return null;
  }
}

router.get('/', async (req, res) => {
  try {
    const role = String(req.query.role || 'ALL').toUpperCase();
    const targets = ['ALL'];
    if (role === 'CONTRACTOR' || role === 'CONTRACTORS') targets.push('CONTRACTORS', 'PAID_PLANS');
    if (role === 'WORKER' || role === 'WORKERS') targets.push('WORKERS');
    const items = await Notification.find({
      isActive: true,
      target: { $in: targets },
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();
    res.json({
      items: items.map((n) => ({ ...n, id: String(n._id), _id: undefined, __v: undefined })),
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/register-token', async (req, res) => {
  try {
    const {
      token,
      role,
      tenantId = '',
      phone = '',
      ownerUid = '',
      workerId = null,
      platform = 'android',
    } = req.body || {};

    const cleanToken = String(token || '').trim();
    if (!cleanToken) {
      return res.status(400).json({ error: 'FCM token is required' });
    }

    const auth = extractOptionalAuth(req);
    const resolvedRole = String(auth?.role || role || 'CONTRACTOR').toUpperCase();
    const normalizedRole = ['CONTRACTOR', 'WORKER', 'UNKNOWN'].includes(resolvedRole)
      ? resolvedRole
      : 'CONTRACTOR';

    await DeviceToken.findOneAndUpdate(
      { token: cleanToken },
      {
        $set: {
          token: cleanToken,
          role: normalizedRole,
          tenantId: String(auth?.tenantId || tenantId || '').trim(),
          phone: String(auth?.cleanPhone || phone || '').trim(),
          ownerUid: String(auth?.ownerUid || ownerUid || '').trim(),
          workerId: auth?.workerId ?? workerId ?? null,
          platform: String(platform || 'android').trim(),
          updatedAt: Date.now(),
        },
      },
      { upsert: true, new: true }
    );

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.delete('/unregister-token', async (req, res) => {
  try {
    const cleanToken = String(req.body?.token || req.query?.token || '').trim();
    if (!cleanToken) return res.status(400).json({ error: 'FCM token is required' });
    await DeviceToken.deleteOne({ token: cleanToken });
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
