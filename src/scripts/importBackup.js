require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');

const BACKUP_PATH = path.join(__dirname, '../../../backup.json');
const MONGO_URI = process.env.MONGO_URI;

// Convert object-map (key->value) to array of documents
function objectToArray(obj) {
  if (!obj || typeof obj !== 'object') return [];
  return Object.entries(obj).map(([key, value]) => ({
    _backupKey: key,
    ...value,
  }));
}

async function importCollection(db, collectionName, data) {
  if (!data || Object.keys(data).length === 0) {
    console.log(`  ⚠️  Skipping ${collectionName} — empty`);
    return;
  }

  const docs = objectToArray(data);
  const collection = db.collection(collectionName);

  // Drop existing data to avoid duplicates on re-import
  await collection.deleteMany({});

  await collection.insertMany(docs, { ordered: false });
  console.log(`  ✅ ${collectionName}: ${docs.length} documents imported`);
}

async function main() {
  console.log('\n📦 Reading backup.json...');
  const raw = fs.readFileSync(BACKUP_PATH, 'utf-8');
  const backup = JSON.parse(raw);

  console.log(`📋 Collections found: ${Object.keys(backup).join(', ')}\n`);

  console.log('🔌 Connecting to MongoDB...');
  await mongoose.connect(MONGO_URI);
  console.log('✅ Connected!\n');

  const db = mongoose.connection.db;

  for (const [collectionName, data] of Object.entries(backup)) {
    await importCollection(db, collectionName, data);
  }

  console.log('\n🎉 Import complete!');
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('❌ Import failed:', err.message);
  process.exit(1);
});
