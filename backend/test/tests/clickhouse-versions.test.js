'use strict';

const { createEnvironment, describeLive } = require('./helpers/clickhouse-live');
const { logDocumentToRow } = require('../../src/log-store/mapping');
const { createClickHouseStore } = require('../../src/log-store/store');

describeLive('ClickHouse row versions', () => {
  let env;
  beforeAll(async () => { env = await createEnvironment('ch_versions'); }, 30000);
  afterAll(async () => { if (env) await env.close(); }, 30000);

  it('reads the greatest version without relying on background merges or FINAL', async () => {
    const original = logDocumentToRow({ id: 'versioned', orgId: 19, status: 'FAILED', createdAt: new Date('2026-11-28T10:00:00Z'), updatedAt: new Date('2026-11-28T10:00:01Z') });
    const latest = { ...original, version: original.version + 10, status: 'SUCCESS', error_message: '', updated_at: '2026-11-28T10:00:02.000Z' };
    await env.client.insert(env.table, [original, latest]);

    const trace = await createClickHouseStore({ client: env.client, table: env.table }).trace('versioned', 19);

    expect(trace.delivery.status).toBe('SUCCESS');
  }, 30000);
});
