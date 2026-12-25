const { Schema, model } = require('mongoose');

const AdminSchema = new Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  displayName: { type: String, default: 'System Admin' },
  phone: { type: String, default: '', trim: true },
  cleanPhone: { type: String, default: '', trim: true },
  resetOtp: { type: String, default: '', select: false },
  resetOtpExpiresAt: { type: Number, default: 0, select: false },
  passwordHash: { type: String, required: true, select: false },
  isActive: { type: Boolean, default: true },
  tokenVersion: { type: Number, default: 0 },
  createdAt: { type: Number, default: Date.now },
  updatedAt: { type: Number, default: Date.now },
  lastLoginAt: { type: Number, default: 0 },
}, { collection: 'admins', versionKey: false });

module.exports = model('Admin', AdminSchema);
