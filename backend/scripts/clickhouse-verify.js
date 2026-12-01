#!/usr/bin/env node
'use strict';

const { MongoClient } = require('mongodb');
const config = require('../src/config');
const { createClickHouseClient } = require('../src/log-store/clickhouse/client');
const { logDocumentToRow, attemptDocumentToRow } = require('../src/log-store/mapping');

function optionsFrom(argv) {
  const options = { sample: 50 };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i]; const value = argv[++i];
    if (!['--since', '--until', '--org', '--sample'].includes(key) || !value) throw new Error(`Unknown or incomplete option: ${key}`);
    if (key === '--since' || key === '--until') {
      const date = new Date(value); if (!Number.isFinite(date.getTime())) throw new Error(`${key} must be a valid date.`); options[key.slice(2)] = date;
    } else if (key === '--org') {
      if (!/^\d+$/.test(value)) throw new Error('--org must be a positive organization id.'); options.org = Number(value);
    } else {
      const sample = Number(value); if (!Number.isInteger(sample) || sample < 1 || sample > 500) throw new Error('--sample must be between 1 and 500.'); options.sample = sample;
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

function clickhouseFilter(field, options) {
  const clauses = [];
  const params = {};
  if (options.org) { clauses.push('org_id = {org:UInt64}'); params.org = options.org; }
  if (options.since) { clauses.push(`${field} >= parseDateTime64BestEffort({since:String})`); params.since = options.since.toISOString(); }
  if (options.until) { clauses.push(`${field} < parseDateTime64BestEffort({until:String})`); params.until = options.until.toISOString(); }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function clickhouseString(value) { return `'${String(value).replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`; }

async function verify({ options = optionsFrom(process.argv.slice(2)), mongoUrl = config.mongodb.uri, mongoDatabase = config.mongodb.database, clickhouseConfig = config.logs.clickhouse, logger = console } = {}) {
  if (!mongoUrl || !clickhouseConfig.url) throw new Error('MONGODB_URI and CLICKHOUSE_URL are required.');
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(clickhouseConfig.database) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(clickhouseConfig.table)) throw new Error('ClickHouse database and table names must be simple identifiers.');
  const clickhouse = createClickHouseClient(clickhouseConfig); const mongo = new MongoClient(mongoUrl);
  const tables = [
    { collection: 'execution_logs', field: 'updatedAt', chField: 'updated_at', table: clickhouseConfig.table, map: logDocumentToRow },
    { collection: 'delivery_attempts', field: 'attemptedAt', chField: 'attempted_at', table: 'delivery_attempts', map: attemptDocumentToRow },
  ];
  const report = {};
  try {
    await mongo.connect(); const db = mongo.db(mongoDatabase);
    for (const item of tables) {
      const filter = mongoFilter(item.field, options); const sourceCount = await db.collection(item.collection).countDocuments(filter);
      const ch = clickhouseFilter(item.chField, options);
      const targetRows = await clickhouse.query(`SELECT count() AS count FROM (SELECT org_id, id FROM ${clickhouseConfig.database}.${item.table} ${ch.where} GROUP BY org_id, id)`, ch.params);
      const targetCount = Number(targetRows[0]?.count || 0);
      const sample = await db.collection(item.collection).find(filter).sort({ [item.field]: -1, _id: -1 }).limit(options.sample).toArray();
      const sampleIds = sample.map((document) => item.map(document).id).filter(Boolean);
      let missingIds = [];
      if (sampleIds.length) {
        const params = { ...ch.params, ids: `[${sampleIds.map(clickhouseString).join(',')}]` };
        const prefix = ch.where ? `${ch.where} AND` : 'WHERE';
        const rows = await clickhouse.query(`SELECT DISTINCT id FROM ${clickhouseConfig.database}.${item.table} ${prefix} id IN {ids:Array(String)}`, params);
        const present = new Set(rows.map((row) => String(row.id)));
        missingIds = sampleIds.filter((id) => !present.has(id));
      }
      report[item.collection] = { sourceCount, clickhouseCount: targetCount, sampleCount: sampleIds.length, missingSampleIds: missingIds };
      if (sourceCount !== targetCount || missingIds.length) throw new Error(`${item.collection} verification failed: MongoDB ${sourceCount}, ClickHouse ${targetCount}, missing samples ${missingIds.length}.`);
      logger.log(`${item.collection}: ${sourceCount} row(s) match; ${sampleIds.length} sampled id(s) found.`);
    }
    return report;
  } finally { await mongo.close(); }
}

if (require.main === module) verify().then((result) => console.log(JSON.stringify(result))).catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { verify, optionsFrom, mongoFilter, clickhouseFilter, clickhouseString };
