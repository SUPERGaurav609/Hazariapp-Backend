const router = require('express').Router();
const { Plan, ensureDefaultPlans } = require('../models/Plan');

router.get('/', async (_req, res) => {
  try {
    await ensureDefaultPlans();
    const items = await Plan.find({ isActive: true })
      .select('-_id -__v')
      .sort({ sortOrder: 1, monthlyPrice: 1 })
      .lean();
    res.json({ items });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;

