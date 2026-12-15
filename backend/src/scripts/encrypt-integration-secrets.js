'use strict';
/**
 * One-off backfill: encrypt the integration credentials that were stored in
 * plaintext before encryption at rest (utils/secrets-at-rest.js) shipped.
 *
 * Run it AFTER deploying the code that can read both plaintext and encrypted
 * values. It is safe to run again: already-encrypted values are left alone.
 *
 *   node src/scripts/encrypt-integration-secrets.js            # dry run
 *   node src/scripts/encrypt-integration-secrets.js --commit   # write
 *
 * Paranoid on purpose:
 *   - loads config.js, so it encrypts with exactly the key the app uses;
 *   - reads and writes with the raw driver (not through the app's layer), so it
 *     sees what is really stored;
 *   - every document must decrypt back to its original before anything is written;
 *   - backs up the documents it will change to integration_configs_plaintext_backup_<ts>.
 *     That backup holds the plaintext credentials: drop it once a delivery has
 *     been confirmed working.
 */

// Production runs Node 14; index.js normally installs this for the whole app.
if (!Object.hasOwn) {
  Object.hasOwn = (obj, prop) => Object.prototype.hasOwnProperty.call(obj, prop);
}
const config = require('../config'); // same .env loading as the app, so the same key
const { MongoClient } = require('mongodb');
const { encryptSecretFields, decryptSecrets } = require('../utils/secrets-at-rest');

const COLLECTION = 'integration_configs';

async function main() {
  // The checks below are only meaningful against what is really stored.
  if (require('mongodb').Collection.prototype[Symbol.for('icp.encryptionAtRestInstalled')]) {
    throw new Error('The encryption layer is installed in this process; run this script on its own.');
  }
  const commit = process.argv.includes('--commit');
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error('MONGODB_URI is required');

  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });
  await client.connect();
  try {
    const db = client.db(config.mongodb.database);
    const col = db.collection(COLLECTION);
    const docs = await col.find({}).toArray();

    const planned = [];
    const failures = [];
    for (const doc of docs) {
      const encrypted = encryptSecretFields(doc);
      const $set = {};
      for (const key of Object.keys(doc)) {
        if (key === '_id') continue;
        if (JSON.stringify(encrypted[key]) !== JSON.stringify(doc[key])) $set[key] = encrypted[key];
      }
      if (!Object.keys($set).length) continue;
      // The whole point: what we write must read back as exactly what was there.
      if (JSON.stringify(decryptSecrets(encrypted)) !== JSON.stringify(doc)) {
        failures.push(`${doc.name || doc._id} (org ${doc.orgId})`);
        continue;
      }
      planned.push({ doc, $set });
    }

    console.log(`Mode       : ${commit ? 'COMMIT (will write)' : 'DRY RUN (no writes)'}`);
    console.log(`Configs    : ${docs.length}`);
    console.log(`To encrypt : ${planned.length}`);
    for (const { doc, $set } of planned) {
      console.log(`  - ${doc.name} (org ${doc.orgId}, ${doc.direction || '?'}, ${doc.isActive ? 'active' : 'inactive'}): ${Object.keys($set).join(', ')}`);
    }
    if (failures.length) {
      console.log(`Round-trip failures (left untouched): ${failures.join('; ')}`);
      if (commit) throw new Error('Refusing to commit while any document fails its round-trip check.');
    }
    if (!commit || !planned.length) {
      if (!commit) console.log('\nDry run complete. Re-run with --commit to apply.');
      return;
    }

    const backupName = `${COLLECTION}_plaintext_backup_${new Date().toISOString().replace(/[:.]/g, '-')}`;
    await db.collection(backupName).insertMany(planned.map(({ doc }) => ({ ...doc, _backupOf: doc._id })));
    console.log(`\nBackup     : ${backupName} (${planned.length} docs — contains plaintext; drop after verifying)`);

    let written = 0;
    for (const { doc, $set } of planned) {
      await col.updateOne({ _id: doc._id }, { $set });
      written += 1;
    }
    console.log(`Encrypted  : ${written}`);
  } finally {
    await client.close().catch(() => {});
  }
}

main().catch((err) => {
  console.error(`\nERROR: ${err.message}`);
  process.exitCode = 1;
});
