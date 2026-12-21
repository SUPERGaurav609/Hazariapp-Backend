const User = require('../models/User');
const { Plan, ensureDefaultPlans } = require('../models/Plan');
const SubscriptionPayment = require('../models/SubscriptionPayment');
const { hasTenantAccess } = require('../middleware/requireAppAuth');
const { verifyPlaySubscription } = require('../utils/googlePlayVerifier');
const {
  getRazorpayCredentials,
  isRazorpayConfigured,
  createRazorpayOrder,
  verifyRazorpaySignature,
  fetchRazorpayPayment,
} = require('../utils/razorpayHelper');

function resolvePlanFromProductId(productId) {
  const lower = String(productId || '').trim().toLowerCase().replace(/[-\s]/g, '_');
  if (!lower) return null;
  if (lower.includes('business_pro') || lower.includes('businesspro') || lower.includes('399') || lower.includes('3830')) {
    return 'BUSINESS_PRO';
  }
  if (lower.includes('business') || lower.includes('199') || lower.includes('1900') || lower.includes('1910')) {
    return 'BUSINESS';
  }
  if (lower.includes('premium') || lower.includes('99') || lower.includes('950')) {
    return 'PREMIUM';
  }
  return null;
}

exports.verifyPurchase = async (req, res) => {
  try {
    const { tenantId, productId, purchaseToken } = req.body || {};
    if (!tenantId || !productId || !purchaseToken) {
      return res.status(400).json({
        verified: false,
        error: 'tenantId, productId, and purchaseToken are required',
      });
    }

    if (!hasTenantAccess(req.auth, { tenantId })) {
      return res.status(403).json({ verified: false, error: 'Access denied for this tenant' });
    }

    const planCode = resolvePlanFromProductId(productId);
    if (!planCode) {
      return res.status(400).json({ verified: false, error: `Unknown subscription productId: ${productId}` });
    }

    // Prevent reusing the same purchaseToken across different tenants
    const tokenOwner = await User.findOne({
      role: 'CONTRACTOR',
      subscriptionPurchaseToken: String(purchaseToken).trim(),
      tenantId: { $ne: tenantId },
    }).select({ tenantId: 1 }).lean();

    if (tokenOwner) {
      return res.status(409).json({
        verified: false,
        error: 'This purchase token is already linked to another account',
      });
    }

    const result = await verifyPlaySubscription({
      productId: String(productId).trim(),
      purchaseToken: String(purchaseToken).trim(),
    });

    if (!result.configured) {
      return res.status(503).json({ verified: false, error: result.error });
    }

    if (!result.verified) {
      return res.status(400).json({ verified: false, error: result.error || 'Purchase verification failed' });
    }

    // Only trust the cycle returned by Google Play, or an explicit cycle in a
    // legacy product ID. The client-submitted billing value is not authoritative.
    const lowerProductId = String(productId).toLowerCase();
    const normalizedBilling = result.billing || (
      lowerProductId.includes('annual') || lowerProductId.includes('year')
        ? 'ANNUAL'
        : lowerProductId.includes('monthly') || lowerProductId.includes('month')
          ? 'MONTHLY'
          : null
    );
    if (!normalizedBilling) {
      return res.status(502).json({
        verified: false,
        error: 'Google Play verified the purchase but did not return a recognizable base plan',
      });
    }

    const expiryMs = Number(result.expiryMs || 0);
    const updateResult = await User.updateOne(
      { tenantId, role: 'CONTRACTOR' },
      {
        $set: {
          subscriptionPlan: planCode,
          subscriptionBilling: normalizedBilling,
          subscriptionExpiry: expiryMs,
          subscriptionPurchaseToken: String(purchaseToken).trim(),
          updatedAt: Date.now(),
        },
      },
    );
    if (updateResult.matchedCount === 0) {
      return res.status(404).json({
        verified: false,
        error: 'No contractor account was found for this subscription',
      });
    }

    const contractor = await User.findOne({ tenantId, role: 'CONTRACTOR' })
      .select('name businessName phone email')
      .lean();
    await ensureDefaultPlans();
    const planDoc = await Plan.findOne({ id: normalizedPlanId }).select('title monthlyPrice annualPrice').lean();
    const paidAmount = Number(payment.amount || 0) > 0
      ? Number(payment.amount) / 100
      : (normalizedBilling === 'ANNUAL' ? Number(planDoc?.annualPrice || 0) : Number(planDoc?.monthlyPrice || 0));

    await SubscriptionPayment.findOneAndUpdate(
      { paymentId: cleanPaymentId },
      {
        $set: {
          tenantId,
          contractorName: contractor?.name || '',
          businessName: contractor?.businessName || '',
          phone: contractor?.phone || '',
          email: contractor?.email || '',
          planId: normalizedPlanId,
          planTitle: planDoc?.title || normalizedPlanId,
          billing: normalizedBilling,
          amount: paidAmount,
          currency: payment.currency || 'INR',
          orderId: cleanOrderId,
          paymentId: cleanPaymentId,
          gateway: 'RAZORPAY',
          method: payment.method || '',
          status: 'PAID',
          paidAt: now,
          expiryAt: expiryMs,
        },
      },
      { upsert: true, new: true }
    );

    return res.json({
      verified: true,
      subscriptionPlan: planCode,
      subscriptionBilling: normalizedBilling,
      subscriptionExpiry: expiryMs,
    });
  } catch (error) {
    return res.status(500).json({ verified: false, error: error.message });
  }
};

exports.createRazorpayOrder = async (req, res) => {
  try {
    if (!isRazorpayConfigured()) {
      return res.status(503).json({ error: 'Razorpay credentials are not configured on server' });
    }
    const { tenantId, planId, billing = 'MONTHLY' } = req.body || {};
    if (!tenantId || !planId) {
      return res.status(400).json({ error: 'tenantId and planId are required' });
    }
    if (!hasTenantAccess(req.auth, { tenantId })) {
      return res.status(403).json({ error: 'Access denied for this tenant' });
    }

    const normalizedPlanId = String(planId).trim().toUpperCase();
    const normalizedBilling = String(billing || 'MONTHLY').trim().toUpperCase() === 'ANNUAL'
      ? 'ANNUAL'
      : 'MONTHLY';

    if (normalizedPlanId === 'FREE') {
      return res.status(400).json({ error: 'Free plan does not require payment' });
    }

    await ensureDefaultPlans();
    const plan = await Plan.findOne({ id: normalizedPlanId, isActive: true }).lean();
    if (!plan) {
      return res.status(404).json({ error: `Subscription plan not found: ${normalizedPlanId}` });
    }

    const amountRupees = normalizedBilling === 'ANNUAL'
      ? Number(plan.annualPrice || 0)
      : Number(plan.monthlyPrice || 0);
    if (!Number.isFinite(amountRupees) || amountRupees <= 0) {
      return res.status(400).json({ error: 'Invalid plan price for Razorpay checkout' });
    }

    const receipt = `mh_${String(tenantId).slice(-12)}_${Date.now().toString(36)}`;
    const order = await createRazorpayOrder({
      amountPaise: Math.round(amountRupees * 100),
      currency: 'INR',
      receipt,
      notes: {
        tenantId: String(tenantId),
        planId: normalizedPlanId,
        billing: normalizedBilling,
      },
    });

    const { keyId } = getRazorpayCredentials();
    return res.json({
      success: true,
      keyId,
      orderId: order.id,
      amount: order.amount,
      currency: order.currency || 'INR',
      planId: normalizedPlanId,
      billing: normalizedBilling,
      planTitle: plan.title || normalizedPlanId,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
};

exports.verifyRazorpayPayment = async (req, res) => {
  try {
    if (!isRazorpayConfigured()) {
      return res.status(503).json({ verified: false, error: 'Razorpay credentials are not configured on server' });
    }
    const {
      tenantId,
      planId,
      billing = 'MONTHLY',
      razorpay_order_id: orderId,
      razorpay_payment_id: paymentId,
      razorpay_signature: signature,
    } = req.body || {};

    if (!tenantId || !planId || !orderId || !paymentId || !signature) {
      return res.status(400).json({
        verified: false,
        error: 'tenantId, planId, razorpay_order_id, razorpay_payment_id, and razorpay_signature are required',
      });
    }
    if (!hasTenantAccess(req.auth, { tenantId })) {
      return res.status(403).json({ verified: false, error: 'Access denied for this tenant' });
    }

    const cleanOrderId = String(orderId).trim();
    const cleanPaymentId = String(paymentId).trim();
    const cleanSignature = String(signature).trim();

    if (!verifyRazorpaySignature({ orderId: cleanOrderId, paymentId: cleanPaymentId, signature: cleanSignature })) {
      return res.status(400).json({ verified: false, error: 'Invalid Razorpay payment signature' });
    }

    const tokenOwner = await User.findOne({
      role: 'CONTRACTOR',
      subscriptionPurchaseToken: cleanPaymentId,
      tenantId: { $ne: tenantId },
    }).select({ tenantId: 1 }).lean();

    if (tokenOwner) {
      return res.status(409).json({
        verified: false,
        error: 'This payment is already linked to another account',
      });
    }

    const payment = await fetchRazorpayPayment(cleanPaymentId);
    const validStatus = payment?.status === 'captured' || payment?.status === 'authorized';
    if (!validStatus || payment?.order_id !== cleanOrderId) {
      return res.status(400).json({
        verified: false,
        error: 'Razorpay payment could not be confirmed for this order',
      });
    }

    const normalizedPlanId = String(planId).trim().toUpperCase();
    const normalizedBilling = String(billing || 'MONTHLY').trim().toUpperCase() === 'ANNUAL'
      ? 'ANNUAL'
      : 'MONTHLY';
    const now = Date.now();
    const durationMs = normalizedBilling === 'ANNUAL'
      ? 365 * 24 * 60 * 60 * 1000
      : 30 * 24 * 60 * 60 * 1000;
    const expiryMs = now + durationMs;

    const updateResult = await User.updateOne(
      { tenantId, role: 'CONTRACTOR' },
      {
        $set: {
          subscriptionPlan: normalizedPlanId,
          subscriptionBilling: normalizedBilling,
          subscriptionExpiry: expiryMs,
          subscriptionPurchaseToken: cleanPaymentId,
          updatedAt: now,
        },
      },
    );
    if (updateResult.matchedCount === 0) {
      return res.status(404).json({
        verified: false,
        error: 'No contractor account was found for this subscription',
      });
    }

    const contractor = await User.findOne({ tenantId, role: 'CONTRACTOR' })
      .select('name businessName phone email')
      .lean();
    await ensureDefaultPlans();
    const planDoc = await Plan.findOne({ id: normalizedPlanId }).select('title monthlyPrice annualPrice').lean();
    const paidAmount = Number(payment.amount || 0) > 0
      ? Number(payment.amount) / 100
      : (normalizedBilling === 'ANNUAL' ? Number(planDoc?.annualPrice || 0) : Number(planDoc?.monthlyPrice || 0));

    await SubscriptionPayment.findOneAndUpdate(
      { paymentId: cleanPaymentId },
      {
        $set: {
          tenantId,
          contractorName: contractor?.name || '',
          businessName: contractor?.businessName || '',
          phone: contractor?.phone || '',
          email: contractor?.email || '',
          planId: normalizedPlanId,
          planTitle: planDoc?.title || normalizedPlanId,
          billing: normalizedBilling,
          amount: paidAmount,
          currency: payment.currency || 'INR',
          orderId: cleanOrderId,
          paymentId: cleanPaymentId,
          gateway: 'RAZORPAY',
          method: payment.method || '',
          status: 'PAID',
          paidAt: now,
          expiryAt: expiryMs,
        },
      },
      { upsert: true, new: true }
    );

    return res.json({
      verified: true,
      subscriptionPlan: normalizedPlanId,
      subscriptionBilling: normalizedBilling,
      subscriptionExpiry: expiryMs,
      paymentId: cleanPaymentId,
    });
  } catch (error) {
    return res.status(500).json({ verified: false, error: error.message });
  }
};
