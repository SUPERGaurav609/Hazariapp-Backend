const router = require('express').Router();
const { Plan, ensureDefaultPlans } = require('../models/Plan');
const billingController = require('../controllers/billingController');
const { requireAppAuth, requireContractorOrAdmin } = require('../middleware/requireAppAuth');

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

router.post('/verify-purchase', requireAppAuth, requireContractorOrAdmin, billingController.verifyPurchase);
router.post('/razorpay/create-order', requireAppAuth, requireContractorOrAdmin, billingController.createRazorpayOrder);
router.post('/razorpay/verify', requireAppAuth, requireContractorOrAdmin, billingController.verifyRazorpayPayment);

module.exports = router;

