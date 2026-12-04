#!/usr/bin/env node
'use strict';

const { MongoClient } = require('mongodb');
const config = require('../src/config');
const { createClickHouseClient } = require('../src/log-store/clickhouse/client');
const { ensureVersionedSchema } = require('../src/log-store/clickhouse/schema');
const { logDocumentToRow, attemptDocumentToRow } = require('../src/log-store/mapping');

function optionsFrom(argv) {
  const options = { batch: 200, rate: 2000, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--dry-run') { options.dryRun = true; continue; }
    if (!['--since', '--until', '--rate', '--org', '--batch-size'].includes(key) || !argv[i + 1]) throw new Error(`Unknown or incomplete option: ${key}`);
    const value = argv[++i];
    if (key === '--since' || key === '--until') {
      const date = new Date(value);
      if (!Number.isFinite(date.getTime())) throw new Error(`${key} must be a valid date.`);
      options[key.slice(2)] = date;
    } else if (key === '--org') {
      if (!/^\d+$/.test(value)) throw new Error('--org must be a positive organization id.');
      options.org = Number(value);
    } else {
      const number = Number(value);
      if (!Number.isInteger(number) || number < 1 || number > 10000) throw new Error(`${key} must be between 1 and 10000.`);
      options[key === '--rate' ? 'rate' : 'batch'] = number;
    }
  }
  if (options.since && options.until && options.since >= options.until) throw new Error('--since must be earlier than --until.');
  return options;
}

function mongoFilter(field, options) {
  const filter = {};
  if (options.org) filter.orgId = options.org;
  if (options.since || options.until) filter[field] = { ...(options.since ? { $gte: options.since } : {}), ...(options.until ? { $lt: options.until } : {}) };
  return filter;
}

async function backfill({ options = optionsFrom(process.argv.slice(2)), mongoUrl = config.mongodb.uri, mongoDatabase = config.mongodb.database, clickhouseConfig = config.logs.clickhouse, logger = console } = {}) {
  if (!mongoUrl) throw new Error('MONGODB_URI is required.');
  if (!clickhouseConfig.url) throw new Error('CLICKHOUSE_URL is required.');
  const client = createClickHouseClient(clickhouseConfig);
  const mongo = new MongoClient(mongoUrl);
  let inserted = { delivery_logs: 0, delivery_attempts: 0 };
  try {
    await mongo.connect();
    const db = mongo.db(mongoDatabase);
    if (!options.dryRun) await ensureVersionedSchema(client, clickhouseConfig.database, clickhouseConfig.table);
    const jobs = [
      { collection: 'execution_logs', field: 'updatedAt', table: clickhouseConfig.table, map: logDocumentToRow },
      { collection: 'delivery_attempts', field: 'attemptedAt', table: 'delivery_attempts', map: attemptDocumentToRow },
    ];
    for (const job of jobs) {
      const cursor = db.collection(job.collection).find(mongoFilter(job.field, options)).sort({ [job.field]: 1, _id: 1 });
      let batch = [];
      for await (const document of cursor) {
        batch.push(job.map(document));
        if (batch.length >= options.batch) {
          if (!options.dryRun) await client.insert(`${clickhouseConfig.database}.${job.table}`, batch);
          inserted[job.collection === 'execution_logs' ? 'delivery_logs' : 'delivery_attempts'] += batch.length;
          batch = [];
          if (options.rate) await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.ceil(options.batch * 1000 / options.rate))));
        }
      }
      if (batch.length) {
        if (!options.dryRun) await client.insert(`${clickhouseConfig.database}.${job.table}`, batch);
        inserted[job.collection === 'execution_logs' ? 'delivery_logs' : 'delivery_attempts'] += batch.length;
      }
      logger.log(`${job.collection}: ${inserted[job.collection === 'execution_logs' ? 'delivery_logs' : 'delivery_attempts']} row(s) ${options.dryRun ? 'would be written' : 'written'}.`);
    }
    return inserted;
  } finally { await mongo.close(); }
}

if (require.main === module) backfill().then((result) => console.log(JSON.stringify(result))).catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { backfill, mongoFilter, optionsFrom };
