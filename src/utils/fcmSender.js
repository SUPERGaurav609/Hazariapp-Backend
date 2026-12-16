const { initializeApp, getApps, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const DeviceToken = require('../models/DeviceToken');
const User = require('../models/User');

let initialized = false;
let initError = null;

function getServiceAccountFromEnv() {
  const rawJson = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed.private_key) {
        parsed.private_key = String(parsed.private_key).replace(/\\n/g, '\n');
      }
      return parsed;
    } catch (error) {
      initError = `Invalid FIREBASE_SERVICE_ACCOUNT_JSON: ${error.message}`;
      return null;
    }
  }

  const projectId = (process.env.FIREBASE_PROJECT_ID || '').trim();
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();

  if (projectId && clientEmail && privateKey) {
    return {
      type: 'service_account',
      project_id: projectId,
      client_email: clientEmail,
      private_key: privateKey,
    };
  }
  return null;
}

function ensureFirebaseApp() {
  if (initialized) return getApps().length > 0;
  if (getApps().length > 0) {
    initialized = true;
    return true;
  }
  const serviceAccount = getServiceAccountFromEnv();
  if (!serviceAccount) return false;
  try {
    initializeApp({
      credential: cert(serviceAccount),
      projectId: serviceAccount.project_id,
    });
    initialized = true;
    initError = null;
    return true;
  } catch (error) {
    initError = error.message;
    return false;
  }
}

exports.isFcmConfigured = () => ensureFirebaseApp();
exports.getFcmInitError = () => initError;

async function resolveTargetFilter(target) {
  if (target === 'CONTRACTORS') return { role: 'CONTRACTOR' };
  if (target === 'WORKERS') return { role: 'WORKER' };
  if (target === 'PAID_PLANS') {
    const paidUsers = await User.find({
      subscriptionTier: { $nin: ['FREE', '', null] },
    }).select('tenantId').lean();
    const tenantIds = paidUsers.map((u) => u.tenantId).filter(Boolean);
    if (tenantIds.length === 0) return null;
    return { role: 'CONTRACTOR', tenantId: { $in: tenantIds } };
  }
  return {};
}

exports.sendPushToTarget = async ({
  title,
  message,
  target = 'ALL',
  priority = 'INFO',
  notificationId = '',
}) => {
  if (!ensureFirebaseApp()) {
    return {
      configured: false,
      totalTokens: 0,
      sentCount: 0,
      failedCount: 0,
      error: initError || 'Firebase Admin credentials not configured in .env',
    };
  }

  const filter = await resolveTargetFilter(target);
  if (filter === null) {
    return { configured: true, totalTokens: 0, sentCount: 0, failedCount: 0 };
  }

  const docs = await DeviceToken.find(filter).select('token').lean();
  const tokens = [...new Set(docs.map((d) => String(d.token || '').trim()).filter(Boolean))];
  if (tokens.length === 0) {
    return { configured: true, totalTokens: 0, sentCount: 0, failedCount: 0 };
  }

  let sentCount = 0;
  let failedCount = 0;
  const invalidTokens = [];
  const messaging = getMessaging();

  for (let i = 0; i < tokens.length; i += 500) {
    const batch = tokens.slice(i, i + 500);
    const response = await messaging.sendEachForMulticast({
      tokens: batch,
      notification: {
        title: String(title),
        body: String(message),
      },
      data: {
        title: String(title),
        message: String(message),
        target: String(target),
        priority: String(priority),
        notificationId: String(notificationId),
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'merihajri_alerts',
          sound: 'default',
        },
      },
    });

    sentCount += response.successCount;
    failedCount += response.failureCount;
    response.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const code = resp.error?.code || '';
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token'
        ) {
          invalidTokens.push(batch[idx]);
        }
      }
    });
  }

  if (invalidTokens.length > 0) {
    await DeviceToken.deleteMany({ token: { $in: invalidTokens } });
  }

  return {
    configured: true,
    totalTokens: tokens.length,
    sentCount,
    failedCount,
  };
};
