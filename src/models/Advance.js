const { Schema, model } = require('mongoose');

const AdvanceSchema = new Schema({
  id: Number,
  workerId: { type: Number, required: true },
  siteId: { type: Number, default: null },
  date: { type: String, required: true }, // yyyy-MM-dd
  amount: { type: Number, required: true },
  notes: { type: String, default: '' },
  tenantId: { type: String, default: 'default' },
  contractorId: { type: String, default: '' },
  ownerUid: { type: String, default: '' },
  paymentMode: { type: String, default: 'CASH' }, // CASH or ONLINE
  workerName: { type: String, default: '' },
  dailyWage: { type: Number, default: 0 },
  phone: { type: String, default: '' },
  cleanPhone: { type: String, default: '' },
  contractorName: { type: String, default: '' },
  contractorBusiness: { type: String, default: '' },
  updatedAt: { type: Schema.Types.Mixed },
  _backupKey: String,
}, { collection: 'advances', strict: false });

AdvanceSchema.index({ tenantId: 1, date: 1 });
AdvanceSchema.index({ workerId: 1, date: 1 });
AdvanceSchema.index({ ownerUid: 1 });

module.exports = model('Advance', AdvanceSchema);
