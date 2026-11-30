'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `scheduled_list_visibility_${process.pid}`;
}

const mongodb = require('../../src/mongodb');
const scheduledData = require('../../src/data/scheduled-integrations');

jest.setTimeout(30000);

describeMongo('scheduled list visibility (MongoDB)', () => {
  let db;
  const orgId = 77125;

  beforeAll(async () => { db = await mongodb.connect(); await mongodb.ensureIndexes(); });
  afterAll(async () => { await db?.dropDatabase(); await mongodb.close(); });

  it('always lists old active rows, applies the configurable terminal window, and keeps stats aligned', async () => {
    const old = new Date(Date.now() - 4 * 86400000);
    const statuses = ['PENDING', 'OVERDUE', 'PROCESSING', 'SENT', 'FAILED', 'CANCELLED'];
    for (const status of statuses) {
      const row = await scheduledData.createScheduledIntegration({
        integrationConfigId: `visibility-${status}`, integrationName: 'Visibility', orgId,
        originalEventId: `visibility-${status}`, eventType: 'TEST', scheduledFor: old,
        payload: {}, targetUrl: 'https://example.test', httpMethod: 'POST',
      });
      await db.collection('scheduled_integrations').updateOne({ _id: mongodb.toObjectId(row.id) }, { $set: { status } });
    }

    const visible = await scheduledData.listScheduledIntegrations(orgId, {});
    expect(visible.map((row) => row.status).sort()).toEqual(['OVERDUE', 'PENDING', 'PROCESSING'].sort());
    const stats = await scheduledData.getScheduledIntegrationsStats(orgId, {});
    expect(stats).toMatchObject({ total: 3, pending: 1, overdue: 1, processing: 1 });

    const expanded = await scheduledData.listScheduledIntegrations(orgId, { terminalWindowDays: 10 });
    expect(expanded).toHaveLength(6);
    const expandedStats = await scheduledData.getScheduledIntegrationsStats(orgId, { terminalWindowDays: 10 });
    expect(expandedStats).toMatchObject({ total: 6, sent: 1, failed: 1, cancelled: 1 });
  });
});
