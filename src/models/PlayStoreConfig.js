const { Schema, model } = require('mongoose');

const PlayStoreConfigSchema = new Schema({
  key: { type: String, unique: true, default: 'primary' },
  packageName: { type: String, default: 'com.aistudio.hazriap.wqkrv' },
  appTitle: { type: String, default: 'MeriHajri Worker Mngt App' },
  rating: { type: Number, default: 0 },
  ratingCount: { type: Number, default: 0 },
  downloads: { type: String, default: '0' },
  version: { type: String, default: '' },
  lastSyncedAt: { type: Number, default: 0 },
  updatedAt: { type: Number, default: () => Date.now() },
}, { collection: 'playstore_config' });

module.exports = model('PlayStoreConfig', PlayStoreConfigSchema);
