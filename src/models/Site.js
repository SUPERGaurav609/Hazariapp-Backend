const { Schema, model } = require('mongoose');

const SiteSchema = new Schema({
  id: Number,
  name: { type: String, required: true },
  location: { type: String, default: '' },
  tenantId: { type: String, default: 'default' },
  contractorId: { type: String, default: '' },
  ownerUid: { type: String, default: '' },
  contractorName: { type: String, default: '' },
  contractorBusiness: { type: String, default: '' },
  photoUri: { type: String, default: null },
  createdAt: { type: Number, default: 0 },
  updatedAt: { type: Schema.Types.Mixed },
  _backupKey: String,
}, { collection: 'sites', strict: false });

SiteSchema.index({ tenantId: 1 });

module.exports = model('Site', SiteSchema);
