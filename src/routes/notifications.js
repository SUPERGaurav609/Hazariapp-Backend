const router = require('express').Router();
const Notification = require('../models/Notification');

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

module.exports = router;
