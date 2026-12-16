const { Schema, model } = require('mongoose');

const AdMobEntrySchema = new Schema({
  date: { type: String, required: true, trim: true }, // YYYY-MM-DD
  placement: {
    type: String,
    enum: ['ALL', 'CONTRACTOR_BANNER', 'WORKER_PORTAL', 'INTERSTITIAL'],
    default: 'ALL',
  },
  impressions: { type: Number, default: 0 },
  clicks: { type: Number, default: 0 },
  earnedAmountInr: { type: Number, default: 0 },
  notes: { type: String, default: '' },
  createdAt: { type: Number, default: () => Date.now() },
}, { collection: 'admob_entries' });

AdMobEntrySchema.index({ date: -1 });

module.exports = model('AdMobEntry', AdMobEntrySchema);
