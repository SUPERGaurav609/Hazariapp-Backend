const crypto = require('node:crypto');
const https = require('node:https');

const DEFAULT_PACKAGE_NAME = 'com.aistudio.hazriap.wqkrv';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ANDROID_PUBLISHER_SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

let cachedAccessToken = null;
let cachedAccessTokenExpiresAt = 0;

function getServiceAccountConfig() {
  const rawJson = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
  if (rawJson && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (parsed.client_email && parsed.private_key) {
        return {
          clientEmail: parsed.client_email,
          privateKey: String(parsed.private_key).replace(/\\n/g, '\n'),
        };
      }
    } catch {
      return null;
    }
  }
  const clientEmail = (process.env.GOOGLE_PLAY_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.GOOGLE_PLAY_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  if (clientEmail && privateKey) {
    return { clientEmail, privateKey };
  }
  return null;
}

function httpsJsonRequest(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers }, (res) => {
      let raw = '';
      res.on('data', (chunk) => {
        raw += chunk;
      });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = raw ? JSON.parse(raw) : null;
        } catch {
          parsed = { raw };
        }
        resolve({ statusCode: res.statusCode || 500, data: parsed });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function getGoogleAccessToken(config) {
  const nowMs = Date.now();
  if (cachedAccessToken && nowMs < cachedAccessTokenExpiresAt - 60000) {
    return cachedAccessToken;
  }

  const nowSec = Math.floor(nowMs / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: config.clientEmail,
      scope: ANDROID_PUBLISHER_SCOPE,
      aud: GOOGLE_TOKEN_URL,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  ).toString('base64url');

  const unsigned = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  signer.end();
  const signature = signer.sign(config.privateKey, 'base64url');
  const assertion = `${unsigned}.${signature}`;

  const formBody = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  }).toString();

  const res = await httpsJsonRequest(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Content-Length': Buffer.byteLength(formBody),
    },
    body: formBody,
  });

  if (res.statusCode !== 200 || !res.data?.access_token) {
    throw new Error(res.data?.error_description || res.data?.error || 'Failed to obtain Google OAuth token');
  }

  cachedAccessToken = res.data.access_token;
  cachedAccessTokenExpiresAt = nowMs + Number(res.data.expires_in || 3600) * 1000;
  return cachedAccessToken;
}

async function verifyPlaySubscription({ productId, purchaseToken }) {
  const config = getServiceAccountConfig();
  if (!config) {
    return {
      configured: false,
      verified: false,
      error: 'Google Play Service Account is not configured on the server',
    };
  }

  const packageName = (process.env.GOOGLE_PLAY_PACKAGE_NAME || DEFAULT_PACKAGE_NAME).trim();
  const accessToken = await getGoogleAccessToken(config);
  const headers = { Authorization: `Bearer ${accessToken}` };

  // 1. Try Subscriptions v2 API first
  const v2Url =
    `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}` +
    `/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;
  const v2Res = await httpsJsonRequest(v2Url, { headers });

  if (v2Res.statusCode === 200 && v2Res.data) {
    const state = String(v2Res.data.subscriptionState || '');
    const lineItems = Array.isArray(v2Res.data.lineItems) ? v2Res.data.lineItems : [];
    const matchingItem = lineItems.find((item) => item.productId === productId);
    if (!matchingItem) {
      return {
        configured: true,
        verified: false,
        error: 'The verified purchase does not contain the requested subscription product',
      };
    }
    const expiryIso = matchingItem?.expiryTime;
    const expiryMs = expiryIso ? Date.parse(expiryIso) : 0;
    const basePlanId = String(matchingItem?.offerDetails?.basePlanId || '').trim().toLowerCase();
    const billing = basePlanId === 'annual' || basePlanId === 'yearly' || basePlanId === 'year'
      ? 'ANNUAL'
      : basePlanId === 'monthly' || basePlanId === 'month'
        ? 'MONTHLY'
        : null;
    const isActive =
      (state === 'SUBSCRIPTION_STATE_ACTIVE' || state === 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD') &&
      expiryMs > Date.now();

    if (!isActive) {
      return {
        configured: true,
        verified: false,
        error: `Subscription is not active (${state || 'expired'})`,
      };
    }

    if (!billing) {
      return {
        configured: true,
        verified: false,
        error: `Unsupported or missing subscription base plan: ${basePlanId || 'unknown'}`,
      };
    }

    return {
      configured: true,
      verified: true,
      expiryMs,
      productId: matchingItem.productId,
      basePlanId,
      billing,
      state,
    };
  }

  // 2. Fallback to Subscriptions v1 API
  if (productId) {
    const v1Url =
      `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(packageName)}` +
      `/purchases/subscriptions/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}`;
    const v1Res = await httpsJsonRequest(v1Url, { headers });

    if (v1Res.statusCode === 200 && v1Res.data) {
      const expiryMs = Number(v1Res.data.expiryTimeMillis || 0);
      const cancelReason = v1Res.data.cancelReason;
      if (expiryMs <= Date.now()) {
        return {
          configured: true,
          verified: false,
          error: 'Subscription has already expired',
        };
      }
      return {
        configured: true,
        verified: true,
        expiryMs,
        productId,
        cancelReason,
      };
    }
  }

  const apiErr = v2Res.data?.error?.message || `Google Play verification failed (${v2Res.statusCode})`;
  return {
    configured: true,
    verified: false,
    error: apiErr,
  };
}

module.exports = { verifyPlaySubscription };
