const { Schema, model } = require('mongoose');

const NotificationSchema = new Schema({
  title: { type: String, required: true, trim: true },
  message: { type: String, required: true, trim: true },
  target: {
    type: String,
    enum: ['ALL', 'CONTRACTORS', 'WORKERS', 'PAID_PLANS'],
    default: 'ALL',
  },
  priority: {
    type: String,
    enum: ['INFO', 'WARNING', 'PROMO'],
    default: 'INFO',
  },
  createdBy: { type: String, default: 'Admin' },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Number, default: () => Date.now() },
}, { collection: 'notifications' });

NotificationSchema.index({ createdAt: -1 });

module.exports = model('Notification', NotificationSchema);
