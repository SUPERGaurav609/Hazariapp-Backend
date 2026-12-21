const crypto = require('node:crypto');
const https = require('node:https');

function getRazorpayCredentials() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
  return { keyId, keySecret };
}

function isRazorpayConfigured() {
  const { keyId, keySecret } = getRazorpayCredentials();
  return Boolean(keyId && keySecret);
}

function razorpayRequest(method, path, body = null) {
  const { keyId, keySecret } = getRazorpayCredentials();
  if (!keyId || !keySecret) {
    return Promise.reject(new Error('Razorpay credentials are not configured in .env'));
  }

  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const auth = Buffer.from(`${keyId}:${keySecret}`).toString('base64');
    const req = https.request(
      {
        hostname: 'api.razorpay.com',
        port: 443,
        path,
        method,
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
        timeout: 15000,
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          let parsed = {};
          try {
            parsed = raw ? JSON.parse(raw) : {};
          } catch {
            parsed = { raw };
          }
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(parsed);
          } else {
            const msg = parsed?.error?.description || parsed?.error?.reason || parsed?.message || `Razorpay API error (${res.statusCode})`;
            reject(new Error(msg));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Razorpay API request timed out'));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function createRazorpayOrder({ amountPaise, currency = 'INR', receipt, notes = {} }) {
  return razorpayRequest('POST', '/v1/orders', {
    amount: Math.round(amountPaise),
    currency,
    receipt: String(receipt || '').slice(0, 40),
    notes,
  });
}

function verifyRazorpaySignature({ orderId, paymentId, signature }) {
  const { keySecret } = getRazorpayCredentials();
  if (!keySecret) return false;
  const expected = crypto
    .createHmac('sha256', keySecret)
    .update(`${orderId}|${paymentId}`)
    .digest('hex');
  const sigBuf = Buffer.from(String(signature || '').trim(), 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

async function fetchRazorpayPayment(paymentId) {
  return razorpayRequest('GET', `/v1/payments/${encodeURIComponent(paymentId)}`);
}

module.exports = {
  getRazorpayCredentials,
  isRazorpayConfigured,
  createRazorpayOrder,
  verifyRazorpaySignature,
  fetchRazorpayPayment,
};
