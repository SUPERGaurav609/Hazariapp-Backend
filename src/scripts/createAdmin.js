require('dotenv').config({ path: require('node:path').resolve(__dirname, '../../.env') });
const mongoose = require('mongoose');
const Admin = require('../models/Admin');
const { hashPassword } = require('../utils/adminAuth');

async function createAdmin() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || '');
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) throw new Error('Set a valid ADMIN_EMAIL in backend/.env');
  if (password.length < 8) throw new Error('ADMIN_PASSWORD must be at least 8 characters');
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is missing from backend/.env');

  await mongoose.connect(process.env.MONGO_URI);
  const passwordHash = await hashPassword(password);
  const existing = await Admin.exists({ email });
  await Admin.updateOne(
    { email },
    { $set: { email, displayName: process.env.ADMIN_DISPLAY_NAME || 'System Admin', passwordHash, isActive: true, updatedAt: Date.now() }, $setOnInsert: { createdAt: Date.now() } },
    { upsert: true },
  );
  console.log(`Admin account ${existing ? 'updated' : 'created'}: ${email}`);
}

createAdmin()
  .catch((error) => {
    console.error(`Admin setup failed: ${error.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });
