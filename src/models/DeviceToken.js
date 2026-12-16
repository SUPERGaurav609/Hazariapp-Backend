const { Schema, model } = require('mongoose');

const DeviceTokenSchema = new Schema({
  token: { type: String, required: true, unique: true, trim: true },
  role: {
    type: String,
    enum: ['CONTRACTOR', 'WORKER', 'UNKNOWN'],
    default: 'CONTRACTOR',
  },
  tenantId: { type: String, default: '', trim: true },
  phone: { type: String, default: '', trim: true },
  ownerUid: { type: String, default: '', trim: true },
  workerId: { type: Number, default: null },
  platform: { type: String, default: 'android', trim: true },
  updatedAt: { type: Number, default: () => Date.now() },
}, { collection: 'device_tokens' });

DeviceTokenSchema.index({ role: 1, tenantId: 1 });
DeviceTokenSchema.index({ updatedAt: -1 });

module.exports = model('DeviceToken', DeviceTokenSchema);
