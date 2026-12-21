const { Schema, model } = require('mongoose');

const SubscriptionPaymentSchema = new Schema({
  tenantId: { type: String, required: true, index: true },
  contractorName: { type: String, default: '' },
  businessName: { type: String, default: '' },
  phone: { type: String, default: '' },
  email: { type: String, default: '' },
  planId: { type: String, required: true, uppercase: true, trim: true },
  planTitle: { type: String, default: '' },
  billing: { type: String, default: 'MONTHLY', uppercase: true, trim: true },
  amount: { type: Number, default: 0 },
  currency: { type: String, default: 'INR' },
  orderId: { type: String, default: '' },
  paymentId: { type: String, required: true, unique: true, trim: true },
  gateway: { type: String, default: 'RAZORPAY' },
  method: { type: String, default: '' },
  status: { type: String, default: 'PAID' },
  paidAt: { type: Number, default: () => Date.now() },
  expiryAt: { type: Number, default: 0 },
}, { collection: 'subscription_payments' });

SubscriptionPaymentSchema.index({ paidAt: -1 });

module.exports = model('SubscriptionPayment', SubscriptionPaymentSchema);
