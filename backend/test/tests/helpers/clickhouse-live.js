'use strict';

const { MongoClient } = require('mongodb');
const { createClickHouseClient } = require('../../../src/log-store/clickhouse/client');
const { ensureVersionedSchema } = require('../../../src/log-store/clickhouse/schema');

const live = Boolean(process.env.CLICKHOUSE_URL && process.env.MONGODB_URI);
const describeLive = live ? describe : describe.skip;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function createEnvironment(prefix) {
  const tag = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const mongoClient = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 5000 });
  await mongoClient.connect();
  const mongo = mongoClient.db(`${prefix}_${tag}`);
  const database = `${prefix}_${tag}`;
  const client = createClickHouseClient({ url: process.env.CLICKHOUSE_URL, database: '' });
  await ensureVersionedSchema(client, database);
  return { mongoClient, mongo, client, database, table: `${database}.delivery_logs`, async close() { await client.command(`DROP DATABASE IF EXISTS ${database}`); await mongoClient.db(database).dropDatabase(); await mongoClient.close(); } };
}

async function waitFor(check, timeoutMs = 10000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const result = await check();
    if (result) return result;
    await wait(100);
  }
  throw new Error(`Timed out waiting ${timeoutMs}ms for condition`);
}

module.exports = { live, describeLive, createEnvironment, waitFor, wait };
