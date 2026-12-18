'use strict';

// Usage: node src/scripts/assign-action-ids.js [--apply]
// Gives every destination (integration.actions[i]) a permanent id, and every
// single-destination integration a primaryActionId, in integration_configs and in
// every saved revision (integration_revisions) so old revisions resolve.
//
// Dry-run is the default; --apply writes. Safe to rerun: it only fills in ids that
// are missing and never changes one that exists, so a second run changes nothing.
// A revision's destination is given the id of the current destination with the
// same name; a destination that no longer exists gets an id of its own.

const { MongoClient } = require('mongodb');
const { generateActionId, isActionId, sendsOnce } = require('../utils/action-ids');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The actions with ids filled in (a copy), preferring ids from `byName` for destinations of the same name. */
function withIds(actions, byName = new Map()) {
  const taken = new Set(actions.filter(isObject).map((action) => action.id).filter(isActionId));
  let changed = false;
  const next = actions.map((action) => {
    if (!isObject(action) || isActionId(action.id)) return action;
    const candidate = byName.get(action.name);
    let id = candidate && !taken.has(candidate) ? candidate : generateActionId();
    while (taken.has(id)) id = generateActionId();
    taken.add(id);
    changed = true;
    return { ...action, id };
  });
  return { actions: next, changed };
}

async function assignActionIds(db, { dryRun = false, log = console.log } = {}) {
  const report = { dryRun, integrationsScanned: 0, integrationsChanged: 0, revisionsScanned: 0, revisionsChanged: 0, actionsGivenIds: 0 };
  const configs = db.collection('integration_configs');
  const revisions = db.collection('integration_revisions');
  const current = new Map(); // integration id -> { byName, primaryActionId }

  for (const doc of await configs.find({}).toArray()) {
    report.integrationsScanned += 1;
    const $set = {};
    let actions = doc.actions;
    if (Array.isArray(doc.actions) && doc.actions.length > 0) {
      const result = withIds(doc.actions);
      if (result.changed) {
        $set.actions = result.actions;
        report.actionsGivenIds += result.actions.filter((a, i) => a !== doc.actions[i]).length;
      }
      actions = result.actions;
    }
    let primaryActionId = doc.primaryActionId;
    if (sendsOnce(doc) && !isActionId(primaryActionId)) {
      primaryActionId = generateActionId();
      $set.primaryActionId = primaryActionId;
      report.actionsGivenIds += 1;
    }
    const byName = new Map();
    for (const action of Array.isArray(actions) ? actions : []) if (isObject(action) && action.name && !byName.has(action.name)) byName.set(action.name, action.id);
    current.set(String(doc._id), { byName, primaryActionId });
    if (Object.keys($set).length > 0) {
      report.integrationsChanged += 1;
      if (!dryRun) await configs.updateOne({ _id: doc._id }, { $set });
    }
  }

  for (const revision of await revisions.find({}).toArray()) {
    report.revisionsScanned += 1;
    const snapshot = revision.snapshot;
    if (!isObject(snapshot)) continue;
    const now = current.get(String(revision.integrationId)) || { byName: new Map(), primaryActionId: null };
    const $set = {};
    if (Array.isArray(snapshot.actions) && snapshot.actions.length > 0) {
      const result = withIds(snapshot.actions, now.byName);
      if (result.changed) $set['snapshot.actions'] = result.actions;
    } else if (sendsOnce(snapshot) && !isActionId(snapshot.primaryActionId)) {
      $set['snapshot.primaryActionId'] = isActionId(now.primaryActionId) ? now.primaryActionId : generateActionId();
    }
    if (Object.keys($set).length > 0) {
      report.revisionsChanged += 1;
      if (!dryRun) await revisions.updateOne({ _id: revision._id }, { $set });
    }
  }

  log(`assign-action-ids${dryRun ? ' (dry run)' : ''}: ${report.integrationsChanged} integrations and ${report.revisionsChanged} revisions ${dryRun ? 'would change' : 'changed'}; ${report.integrationsScanned} integrations and ${report.revisionsScanned} revisions scanned; ${report.actionsGivenIds} integration destinations given ids`);
  return report;
}

async function main({ argv = process.argv.slice(2) } = {}) {
  const config = require('../config');
  const client = new MongoClient(config.mongodb.uri);
  await client.connect();
  try {
    return await assignActionIds(client.db(config.mongodb.database), { dryRun: !argv.includes('--apply') });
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

module.exports = { assignActionIds, main };
