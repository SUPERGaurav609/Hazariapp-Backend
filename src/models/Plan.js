const { Schema, model } = require('mongoose');

const PlanSchema = new Schema({
  id: { type: String, required: true, unique: true, uppercase: true, trim: true },
  title: { type: String, required: true, trim: true },
  monthlyPrice: { type: Number, default: 0 },
  annualPrice: { type: Number, default: 0 },
  maxWorkers: { type: Number, default: 5 },
  hasAds: { type: Boolean, default: false },
  allowReportDownload: { type: Boolean, default: true },
  allowWhatsAppShare: { type: Boolean, default: true },
  description: { type: String, default: '' },
  badge: { type: String, default: '' },
  color: { type: String, default: 'blue' },
  features: { type: [String], default: [] },
  sortOrder: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  updatedAt: { type: Number, default: () => Date.now() },
}, { collection: 'plans', strict: false });

const DEFAULT_PLANS = [
  {
    id: 'FREE',
    title: 'Free Plan',
    monthlyPrice: 0,
    annualPrice: 0,
    maxWorkers: 5,
    hasAds: true,
    allowReportDownload: false,
    allowWhatsAppShare: false,
    description: 'Upto 5 workers + Ads + Muster Card download + Worker login access + Dashboard only (Report download locked)',
    badge: '',
    color: 'slate',
    features: ['Includes ads', 'Worker login access', 'Muster card download', 'Report download locked'],
    sortOrder: 1,
    isActive: true,
  },
  {
    id: 'PREMIUM',
    title: 'Premium Plan',
    monthlyPrice: 99,
    annualPrice: 950,
    maxWorkers: 30,
    hasAds: false,
    allowReportDownload: true,
    allowWhatsAppShare: true,
    description: 'Up to 30 workers + All reports download + Muster card download + WhatsApp share + Zero Ads',
    badge: 'POPULAR',
    color: 'blue',
    features: ['Ad free', 'Full reports download', 'Muster card download', 'WhatsApp report sharing'],
    sortOrder: 2,
    isActive: true,
  },
  {
    id: 'BUSINESS',
    title: 'Business Plan',
    monthlyPrice: 199,
    annualPrice: 1900,
    maxWorkers: 100,
    hasAds: false,
    allowReportDownload: true,
    allowWhatsAppShare: true,
    description: 'Up to 100 workers + All reports download + All features access + Zero Ads',
    badge: 'BEST VALUE',
    color: 'orange',
    features: ['Ad free', 'Full reports download', 'All app features', 'WhatsApp report sharing'],
    sortOrder: 3,
    isActive: true,
  },
  {
    id: 'BUSINESS_PRO',
    title: 'Business Pro Plan',
    monthlyPrice: 399,
    annualPrice: 3830,
    maxWorkers: 999999999,
    hasAds: false,
    allowReportDownload: true,
    allowWhatsAppShare: true,
    description: 'Unlimited workers + All reports download + All features allowed + Zero Ads',
    badge: 'UNLIMITED PRO',
    color: 'violet',
    features: ['Ad free', 'Full reports download', 'All app features', 'WhatsApp report sharing'],
    sortOrder: 4,
    isActive: true,
  },
];

const Plan = model('Plan', PlanSchema);

async function ensureDefaultPlans() {
  const count = await Plan.countDocuments({});
  if (count === 0) {
    const now = Date.now();
    await Plan.insertMany(DEFAULT_PLANS.map((p) => ({ ...p, updatedAt: now })));
  }
}

module.exports = { Plan, ensureDefaultPlans, DEFAULT_PLANS };

