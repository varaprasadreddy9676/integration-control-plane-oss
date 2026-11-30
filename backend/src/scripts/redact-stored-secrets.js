'use strict';

// Usage: node src/scripts/redact-stored-secrets.js [--report json] [--apply]
// Dry-run is the default. ClickHouse rows: after applying this Mongo scrub,
// reship affected execution_logs through the existing log shipper so its
// ReplacingMergeTree version replaces older rows. Never apply this script to a
// live database without an owner-approved run and a reviewed JSON report.

const { MongoClient } = require('mongodb');
const config = require('../config');
const { redactSecrets } = require('../utils/secret-redaction');

const FIELDS = ['request', 'requestHeaders', 'response', 'responseBody', 'targetUrl', 'error', 'errorMessage', 'stageProjection', 'steps', 'retryAttempts', 'metadata'];

async function scanAndRedact(db, { apply = false } = {}) {
  const report = {
    mode: apply ? 'apply' : 'dry-run',
    collections: {
      execution_logs: { scanned: 0, changed: 0, updated: 0 },
      integration_configs: { scanned: 0, matched: 0 },
    },
  };
  const integrations = db.collection('integration_configs');
  const collection = db.collection('execution_logs');
  const cursor = collection.find({}, { projection: { _id: 1, integrationConfigId: 1, request: 1, requestHeaders: 1, response: 1, responseBody: 1, targetUrl: 1, error: 1, errorMessage: 1, stageProjection: 1, steps: 1, retryAttempts: 1, metadata: 1 } }).batchSize(250);
  const integrationCache = new Map();
  for await (const row of cursor) {
    report.collections.execution_logs.scanned += 1;
    const id = row.integrationConfigId ? String(row.integrationConfigId) : null;
    let integration = null;
    if (id && !integrationCache.has(id)) {
      report.collections.integration_configs.scanned += 1;
      integration = await integrations.findOne({ _id: row.integrationConfigId }, { projection: { outgoingAuthConfig: 1 } });
      if (integration) report.collections.integration_configs.matched += 1;
      integrationCache.set(id, integration);
    } else if (id) {
      integration = integrationCache.get(id);
    }
    const auth = integration?.outgoingAuthConfig || {};
    const authHeaders = [...Object.keys(auth.headers || []), ...Object.entries(auth).filter(([key, value]) => /^(?:headerName|signatureHeader|signatureHeaderName|apiKeyHeader|apiKeyHeaderName|tokenHeader|tokenHeaderName|customHeader|customHeaderName)$/i.test(key) && typeof value === 'string').map(([, value]) => value)];
    const safe = redactSecrets(row, { authHeaders });
    const update = {};
    for (const key of FIELDS) {
      if (JSON.stringify(safe[key]) !== JSON.stringify(row[key])) update[key] = safe[key];
    }
    if (Object.keys(update).length) {
      report.collections.execution_logs.changed += 1;
      if (apply) {
        const result = await collection.updateOne({ _id: row._id }, { $set: update });
        report.collections.execution_logs.updated += result.modifiedCount || 0;
      }
    }
  }
  report.scanned = report.collections.execution_logs.scanned;
  report.changed = report.collections.execution_logs.changed;
  report.updated = report.collections.execution_logs.updated;
  return report;
}

function parseOptions(argv) {
  const reportIndex = argv.indexOf('--report');
  const reportFormat = reportIndex >= 0 ? argv[reportIndex + 1] : null;
  if (reportIndex >= 0 && reportFormat !== 'json') throw new Error('--report supports only json');
  return { apply: argv.includes('--apply'), reportFormat };
}

async function main({ argv = process.argv.slice(2), MongoClientImpl = MongoClient, uri = config.mongodb.uri, database = config.mongodb.database, write = (value) => process.stdout.write(value) } = {}) {
  const options = parseOptions(argv);
  const client = new MongoClientImpl(uri);
  try {
    await client.connect();
    const report = await scanAndRedact(client.db(database), options);
    if (options.reportFormat === 'json') write(`${JSON.stringify(report, null, 2)}\n`);
    else write(`${options.apply ? 'Applied' : 'Dry run'}: scanned ${report.scanned} execution logs; ${report.changed} need redaction.\n`);
    return report;
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`Redaction backfill failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { scanAndRedact, parseOptions, main };
