require('dotenv').config({ path: require('path').join(__dirname, '../../.env') });
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');

const BACKUP_PATH = path.join(__dirname, '../../../backup.json');

async function main() {
  const raw = fs.readFileSync(BACKUP_PATH, 'utf-8');
  const backup = JSON.parse(raw);

  await mongoose.connect(process.env.MONGO_URI);
  const db = mongoose.connection.db;

  console.log('\n========== IMPORT VERIFICATION ==========\n');

  let allOk = true;

  for (const [collectionName, data] of Object.entries(backup)) {
    const backupCount = Object.keys(data).length;
    const dbCount = await db.collection(collectionName).countDocuments();
    const sample = await db.collection(collectionName).findOne({}, { projection: { _id: 0, _backupKey: 1 } });
    const status = dbCount === backupCount ? '✅' : '❌ MISMATCH';
    if (dbCount !== backupCount) allOk = false;

    console.log(`${status} ${collectionName}`);
    console.log(`   Backup: ${backupCount} | MongoDB: ${dbCount}`);
    console.log(`   Sample key: ${sample ? sample._backupKey : 'N/A'}`);
    console.log('');
  }

  // Also check fields of one advance doc
  console.log('========== SAMPLE DATA CHECK ==========\n');
  for (const collectionName of Object.keys(backup)) {
    const doc = await db.collection(collectionName).findOne({}, { projection: { _id: 0, _backupKey: 0 } });
    if (doc) {
      console.log(`[${collectionName}] Sample document fields:`);
      console.log(JSON.stringify(doc, null, 2).substring(0, 400));
      console.log('...\n');
    }
  }

  console.log('=========================================');
  console.log(allOk ? '\n🎉 ALL DATA IMPORTED CORRECTLY!' : '\n⚠️  SOME COLLECTIONS HAVE MISMATCH!');

  await mongoose.disconnect();
}

main().catch(e => { console.error('Error:', e.message); process.exit(1); });
