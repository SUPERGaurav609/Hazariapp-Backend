const { Schema, model } = require('mongoose');

const UserSchema = new Schema({
  id: Number,
  email: { type: String, default: '' },
  name: { type: String, default: '' },
  businessName: { type: String, default: '' },
  phone: { type: String, default: '' },
  cleanPhone: { type: String, default: '' },
  cleanEmail: { type: String, default: '' },
  passwordHash: { type: String, default: '' },
  role: { type: String, default: 'CONTRACTOR' }, // CONTRACTOR or WORKER
  workerId: { type: Number, default: null },
  tenantId: { type: String, default: 'default' },
  contractorId: { type: String, default: '' },
  ownerUid: { type: String, default: '' },
  country: { type: String, default: '' },
  state: { type: String, default: '' },
  district: { type: String, default: '' },
  userType: { type: String, default: '' },
  profilePhotoUri: { type: String, default: null },
  subscriptionPlan: { type: String, default: 'FREE' },
  subscriptionBilling: { type: String, default: 'MONTHLY' },
  subscriptionExpiry: { type: Number, default: 0 },
  subscriptionPurchaseToken: { type: String, default: '' },
  subscriptionDowngradedAt: { type: Number, default: 0 },
  accountStatus: { type: String, default: 'ACTIVE' }, // ACTIVE, FROZEN, DELETED
  isFrozen: { type: Boolean, default: false },
  frozenAt: { type: Number, default: 0 },
  isDeleted: { type: Boolean, default: false },
  deletedAt: { type: Number, default: 0 },
  createdAt: { type: Number, default: 0 },
  updatedAt: { type: Schema.Types.Mixed },
  _backupKey: String,
}, { collection: 'users', strict: false });

UserSchema.index({ tenantId: 1, role: 1 });
UserSchema.index({ cleanPhone: 1 });
UserSchema.index({ cleanEmail: 1 });

module.exports = model('User', UserSchema);
