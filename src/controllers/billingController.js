const User = require('../models/User');
const { hasTenantAccess } = require('../middleware/requireAppAuth');
const { verifyPlaySubscription } = require('../utils/googlePlayVerifier');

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
    const { tenantId, productId, purchaseToken, billing } = req.body || {};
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

    const normalizedBilling =
      String(billing || '').toUpperCase() === 'ANNUAL' ||
      String(productId).toLowerCase().includes('annual') ||
      String(productId).toLowerCase().includes('year')
        ? 'ANNUAL'
        : 'MONTHLY';

    const expiryMs = Number(result.expiryMs || 0);
    await User.updateOne(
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
