'use strict';

const { createEnvironment, describeLive } = require('./helpers/clickhouse-live');
const { createMongoStore, createClickHouseStore } = require('../../src/log-store/store');
const { logDocumentToRow } = require('../../src/log-store/mapping');

describeLive('MongoDB and ClickHouse stats parity', () => {
  let env;
  beforeAll(async () => { env = await createEnvironment('ch_stats'); }, 30000);
  afterAll(async () => { if (env) await env.close(); }, 30000);

  it('returns matching deduped status, duration, integration and time-bucket statistics', async () => {
    const since = new Date(Date.now() - 3600000); const until = new Date(Date.now() + 3600000);
    const docs = [
      { _id: 'stats-1', id: 'stats-1', messageId: 'message-a', clientIp: '192.0.2.10', searchableText: 'patient 42', orgId: 25, integrationConfigId: 'i-a', status: 'SUCCESS', durationMs: 10, createdAt: new Date(Date.now() - 500000), updatedAt: new Date(Date.now() - 499000) },
      { _id: 'stats-2', id: 'stats-2', messageId: 'message-a', clientIp: '192.0.2.10', searchableText: 'patient 42', orgId: 25, integrationConfigId: 'i-a', status: 'FAILED', durationMs: 20, createdAt: new Date(Date.now() - 400000), updatedAt: new Date(Date.now() - 399000) },
      { _id: 'stats-3', id: 'stats-3', orgId: 25, integrationConfigId: 'i-b', status: 'SUCCESS', durationMs: 30, createdAt: new Date(Date.now() - 300000), updatedAt: new Date(Date.now() - 299000) },
    ];
    await env.mongo.collection('execution_logs').insertMany(docs);
    await env.client.insert(env.table, docs.map((doc) => logDocumentToRow({ ...doc, version: new Date(doc.updatedAt).getTime() * 1000 })));

    const mongo = createMongoStore({ db: env.mongo });
    const clickhouse = createClickHouseStore({ client: env.client, table: env.table });
    const [left, right] = await Promise.all([mongo.stats(25, { since, until, bucket: 'hour' }), clickhouse.stats(25, { since, until, bucket: 'hour' })]);
    expect(right).toEqual(left);
    expect(await clickhouse.summary(25, { integrationConfigId: 'i-a', clientIp: '192.0.2.10', search: 'patient 42', groupBy: 'message' })).toEqual({ total: 1, success: 0, failed: 1, skipped: 0, pending: 0 });
  }, 30000);
});
