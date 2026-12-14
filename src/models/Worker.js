const { Schema, model } = require('mongoose');

const WorkerSchema = new Schema({
  id: Number,
  name: { type: String, required: true },
  phone: { type: String, default: '' },
  cleanPhone: { type: String, default: '' },
  dailyWage: { type: Number, default: 500 },
  defaultSiteId: { type: Number, default: null },
  joinedDate: { type: String, default: '' },
  leftDate: { type: String, default: '' },
  hasLoginAccess: { type: Schema.Types.Mixed, default: false },
  loginPin: { type: String, default: '1234' },
  isForeman: { type: Schema.Types.Mixed, default: false },
  foremanId: { type: Number, default: null },
  tenantId: { type: String, default: 'default' },
  contractorId: { type: String, default: '' },
  ownerUid: { type: String, default: '' },
  contractorName: { type: String, default: '' },
  contractorBusiness: { type: String, default: '' },
  photoUri: { type: String, default: null },
  gender: { type: String, default: 'MALE' },
  isDeleted: { type: Schema.Types.Mixed, default: false },
  createdAt: { type: Number, default: 0 },
  updatedAt: { type: Schema.Types.Mixed },
  _backupKey: String,
}, { collection: 'workers', strict: false });

WorkerSchema.index({ tenantId: 1, isDeleted: 1 });
WorkerSchema.index({ tenantId: 1, cleanPhone: 1 });
WorkerSchema.index({ cleanPhone: 1, tenantId: 1, id: 1 });

module.exports = model('Worker', WorkerSchema);
