const crypto = require('node:crypto');
const https = require('node:https');
const { verifyAdminToken } = require('./adminAuth');
const Admin = require('../models/Admin');

const APP_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const FIREBASE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
const DEFAULT_FIREBASE_PROJECT_ID = 'gen-lang-client-0909650343';

let cachedFirebaseCerts = null;
let cachedCertsExpiresAt = 0;

function getAppSecret() {
  return process.env.APP_JWT_SECRET || process.env.ADMIN_JWT_SECRET || '';
}

function signAppToken(claims) {
  const secret = getAppSecret();
  if (!secret) return null;
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      ...claims,
      iat: now,
      exp: now + APP_TOKEN_TTL_SECONDS,
    }),
  ).toString('base64url');
  const unsigned = `${header}.${payload}`;
  const signature = crypto.createHmac('sha256', secret).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}

function verifyAppToken(token) {
  const secret = getAppSecret();
  if (!secret) return null;
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const unsigned = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', secret).update(unsigned).digest();
  let provided;
  try {
    provided = Buffer.from(parts[2], 'base64url');
  } catch {
    return null;
  }
  if (provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!payload.sub || !payload.role || !payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function fetchFirebaseCerts() {
  const now = Date.now();
  if (cachedFirebaseCerts && now < cachedCertsExpiresAt) {
    return Promise.resolve(cachedFirebaseCerts);
  }
  return new Promise((resolve, reject) => {
    https
      .get(FIREBASE_CERTS_URL, (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`Failed to fetch Firebase certs (${res.statusCode})`));
        }
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const certs = JSON.parse(raw);
            const cacheControl = String(res.headers['cache-control'] || '');
            const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
            const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 3600;
            cachedFirebaseCerts = certs;
            cachedCertsExpiresAt = Date.now() + maxAgeSec * 1000;
            resolve(certs);
          } catch (err) {
            reject(err);
          }
        });
      })
      .on('error', reject);
  });
}

async function verifyFirebaseIdToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  let header;
  let payload;
  try {
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (header.alg !== 'RS256' || !header.kid) return null;

  const projectId = process.env.FIREBASE_PROJECT_ID || DEFAULT_FIREBASE_PROJECT_ID;
  const now = Math.floor(Date.now() / 1000);
  if (
    payload.aud !== projectId ||
    payload.iss !== `https://securetoken.google.com/${projectId}` ||
    !payload.sub ||
    !payload.exp ||
    payload.exp <= now
  ) {
    return null;
  }

  try {
    const certs = await fetchFirebaseCerts();
    const cert = certs[header.kid];
    if (!cert) return null;
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${parts[0]}.${parts[1]}`);
    verifier.end();
    const signature = Buffer.from(parts[2], 'base64url');
    if (!verifier.verify(cert, signature)) return null;
    return payload;
  } catch {
    return null;
  }
}

async function verifyAnyAuthToken(token) {
  if (!token) return null;

  // 1. App JWT (Contractor or Worker session token)
  const appPayload = verifyAppToken(token);
  if (appPayload) {
    const workerAssignments = Array.isArray(appPayload.workerAssignments)
      ? appPayload.workerAssignments
          .map((assignment) => ({
            tenantId: String(assignment?.tenantId || '').trim(),
            workerId: Number(assignment?.workerId),
            defaultSiteId: Number(assignment?.defaultSiteId) || null,
          }))
          .filter((assignment) => assignment.tenantId && Number.isFinite(assignment.workerId) && assignment.workerId > 0)
      : [];
    if (
      appPayload.role === 'WORKER' &&
      workerAssignments.length === 0 &&
      appPayload.tenantId &&
      Number(appPayload.workerId) > 0
    ) {
      workerAssignments.push({
        tenantId: String(appPayload.tenantId),
        workerId: Number(appPayload.workerId),
        defaultSiteId: null,
      });
    }
    return {
      authType: 'app_jwt',
      role: appPayload.role,
      sub: appPayload.sub,
      tenantId: appPayload.tenantId || '',
      ownerUid: appPayload.ownerUid || '',
      workerId: appPayload.workerId ?? null,
      cleanPhone: appPayload.cleanPhone || '',
      cleanEmail: appPayload.cleanEmail || '',
      workerAssignments,
      isAdmin: appPayload.role === 'ADMIN',
    };
  }

  // 2. Admin JWT
  const adminSecret = process.env.ADMIN_JWT_SECRET;
  if (adminSecret) {
    const adminPayload = verifyAdminToken(token, adminSecret);
    if (adminPayload) {
      const admin = await Admin.findById(adminPayload.sub).select('isActive tokenVersion').lean();
      if (!admin?.isActive || Number(admin.tokenVersion || 0) !== Number(adminPayload.ver || 0)) return null;
      return {
        authType: 'admin_jwt',
        role: 'ADMIN',
        sub: adminPayload.sub,
        cleanEmail: adminPayload.email || '',
        isAdmin: true,
      };
    }
  }

  // 3. Firebase ID Token (Google Sign-In / Firebase Auth)
  const fbPayload = await verifyFirebaseIdToken(token);
  if (fbPayload) {
    const uid = fbPayload.user_id || fbPayload.sub;
    return {
      authType: 'firebase',
      role: 'CONTRACTOR',
      sub: uid,
      ownerUid: uid,
      tenantId: `tenant_${uid}`,
      cleanEmail: String(fbPayload.email || '').trim().toLowerCase(),
      cleanPhone: String(fbPayload.phone_number || '').replace(/\D/g, '').slice(-10),
      isAdmin: false,
    };
  }

  return null;
}

module.exports = {
  signAppToken,
  verifyAppToken,
  verifyFirebaseIdToken,
  verifyAnyAuthToken,
};
