const { Schema, model } = require('mongoose');

const AttendanceSchema = new Schema({
  id: Number,
  workerId: { type: Number, required: true },
  siteId: { type: Number, required: true },
  date: { type: String, required: true }, // yyyy-MM-dd
  units: { type: Number, default: 1.0 },
  status: { type: String, default: 'P' }, // P, P½, PP, A
  overtimeHours: { type: Number, default: 0.0 },
  notes: { type: String, default: '' },
  tenantId: { type: String, default: 'default' },
  contractorId: { type: String, default: '' },
  ownerUid: { type: String, default: '' },
  workerName: { type: String, default: '' },
  dailyWage: { type: Number, default: 0 },
  phone: { type: String, default: '' },
  cleanPhone: { type: String, default: '' },
  contractorName: { type: String, default: '' },
  contractorBusiness: { type: String, default: '' },
  updatedAt: { type: Schema.Types.Mixed },
  _backupKey: String,
}, { collection: 'attendances', strict: false });

AttendanceSchema.index({ tenantId: 1, date: 1 });
AttendanceSchema.index({ workerId: 1, date: 1 });
AttendanceSchema.index({ ownerUid: 1 });

module.exports = model('Attendance', AttendanceSchema);
