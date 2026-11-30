'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;

if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `logs_secret_redaction_${process.pid}`;
}

describeMongo('Mongo execution log secret redaction', () => {
  let mongodb;
  let executionLogs;
  let db;
  let client;

  beforeAll(async () => {
    mongodb = require('../../src/mongodb');
    executionLogs = require('../../src/data/execution-logs');
    db = await mongodb.getDbSafe();
    const { MongoClient } = require('mongodb');
    client = new MongoClient(TEST_URI);
    await client.connect();
  });

  afterAll(async () => {
    if (db) await db.collection('execution_logs').deleteMany({ traceId: `secret-redaction-${process.pid}` });
    if (client) await client.close();
    if (mongodb?.close) await mongodb.close();
  });

  it('writes secret-free request, response, and error fields through the Mongo data writer', async () => {
    const secret = 'scenario-secret-109';
    await executionLogs.createExecutionLog({
      traceId: `secret-redaction-${process.pid}`,
      orgId: 817264,
      direction: 'OUTBOUND',
      triggerType: 'EVENT',
      request: { url: `https://example.test/?token=${secret}`, method: 'POST', headers: { authorization: `Bearer ${secret}`, 'X-Scenario-Auth': secret }, body: { echo: secret } },
      response: { statusCode: 500, body: `upstream echoed ${secret}` },
      errorMessage: `delivery failed: ${secret}`,
      _redactionAuthHeaders: ['X-Scenario-Auth'],
      _redactionCredentialValues: [secret],
    });
    const row = await db.collection('execution_logs').findOne({ traceId: `secret-redaction-${process.pid}` });
    expect(JSON.stringify(row)).not.toContain(secret);
    expect(row.request.headers.authorization).toBe('[REDACTED]');

    const apiLog = await executionLogs.getExecutionLog(`secret-redaction-${process.pid}`, 817264);
    const apiTrace = await executionLogs.getExecutionTrace(`secret-redaction-${process.pid}`, 817264);
    expect(JSON.stringify(apiLog)).not.toContain(secret);
    expect(JSON.stringify(apiTrace)).not.toContain(secret);
  });
});
