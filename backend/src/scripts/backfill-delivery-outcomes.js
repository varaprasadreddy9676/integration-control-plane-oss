'use strict';

// Usage: node src/scripts/backfill-delivery-outcomes.js [--apply] [--batch=500]
// Gives every existing delivery log the three outcome layers (gatewayOutcome, partnerOutcome,
// partnerEvidence), derived from its status, responseStatus, httpMethod and stored acknowledgement.
// A held, skipped, HL7 or adapter log that carries a made-up HTTP status has it moved to
// legacyResponseStatus and responseStatus set to null.
//
// Dry-run is the default; --apply writes. Idempotent: a log that has been processed carries
// outcomeBackfilledAt and is never read again, so a second run changes nothing. Batched by _id.

const { MongoClient } = require('mongodb');
const { deriveOutcomes, isHttpStatus } = require('../utils/delivery-outcome');

const DEFAULT_BATCH = 500;

/** The update for one log, or null when there is nothing to say about it yet. */
function updateFor(doc, now) {
  const layers = deriveOutcomes(doc);
  const $set = { outcomeBackfilledAt: now };
  if (layers.gatewayOutcome) $set.gatewayOutcome = layers.gatewayOutcome;
  if (layers.partnerOutcome) $set.partnerOutcome = layers.partnerOutcome;
  if (layers.partnerEvidence) $set.partnerEvidence = layers.partnerEvidence;
  const realHttp = layers.partnerEvidence && layers.partnerEvidence.kind === 'http' && isHttpStatus(layers.partnerEvidence.httpStatus);
  const stored = doc.responseStatus ?? (doc.response && doc.response.statusCode);
  if (layers.gatewayOutcome && !realHttp && stored !== undefined && stored !== null) {
    // Not a partner HTTP answer: keep the old number for audit, stop counting it as one.
    $set.legacyResponseStatus = stored;
    $set.responseStatus = null;
    $set['response.statusCode'] = null;
  }
  return { $set };
}

async function backfillDeliveryOutcomes(db, { dryRun = false, batchSize = DEFAULT_BATCH, now = new Date(), log = console.log } = {}) {
  const logs = db.collection('execution_logs');
  const report = { dryRun, scanned: 0, derived: 0, undetermined: 0, statusCleared: 0, batches: 0 };
  let last = null;
  for (;;) {
    const query = { outcomeBackfilledAt: { $exists: false }, ...(last ? { _id: { $gt: last } } : {}) };
    const batch = await logs.find(query).sort({ _id: 1 }).limit(batchSize).toArray();
    if (batch.length === 0) break;
    report.batches += 1;
    const writes = [];
    for (const doc of batch) {
      report.scanned += 1;
      const update = updateFor(doc, now);
      if (update.$set.gatewayOutcome) report.derived += 1;
      else report.undetermined += 1;
      if ('legacyResponseStatus' in update.$set) report.statusCleared += 1;
      writes.push({ updateOne: { filter: { _id: doc._id, outcomeBackfilledAt: { $exists: false } }, update } });
    }
    if (!dryRun) await logs.bulkWrite(writes, { ordered: false });
    last = batch[batch.length - 1]._id;
    // A dry run writes nothing, so it must move past what it has seen instead of rereading it.
    if (batch.length < batchSize) break;
  }
  log(`backfill-delivery-outcomes${dryRun ? ' (dry run)' : ''}: ${report.scanned} logs scanned, ${report.derived} given outcomes, ${report.undetermined} still unfinished, ${report.statusCleared} made-up HTTP statuses moved to legacyResponseStatus`);
  return report;
}

async function main({ argv = process.argv.slice(2) } = {}) {
  const config = require('../config');
  const batchArg = argv.find((arg) => arg.startsWith('--batch='));
  const client = new MongoClient(config.mongodb.uri);
  await client.connect();
  try {
    return await backfillDeliveryOutcomes(client.db(config.mongodb.database), {
      dryRun: !argv.includes('--apply'),
      batchSize: batchArg ? Number(batchArg.split('=')[1]) || DEFAULT_BATCH : DEFAULT_BATCH,
    });
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}

module.exports = { backfillDeliveryOutcomes, updateFor, main };
