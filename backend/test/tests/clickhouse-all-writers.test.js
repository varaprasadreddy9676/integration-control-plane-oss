'use strict';

// The app's own data layer and the test must talk to the same database. Take it from
// the connection string when MONGODB_DATABASE is not given, before anything loads config.
if (process.env.MONGODB_URI && !process.env.MONGODB_DATABASE) {
  try { process.env.MONGODB_DATABASE = new URL(process.env.MONGODB_URI).pathname.replace(/^\//, '') || 'icp_test'; } catch (_error) { process.env.MONGODB_DATABASE = 'icp_test'; }
}

const { MongoClient, ObjectId } = require('mongodb');
const { describeLive, createEnvironment, waitFor } = require('./helpers/clickhouse-live');
const { createDeliveryLogWriter } = require('../../src/log-store/clickhouse/writer');
const { createLogShipper } = require('../../src/log-store/shipper');

describeLive('ClickHouse captures every Mongo execution log writer', () => {
  let env; let appMongo; let appDb; let shipper; let writer;
  const orgId = Number(String(Date.now()).slice(-6)) + 100000;
  const ids = [];

  beforeAll(async () => {
    env = await createEnvironment('ch_writers');
    appMongo = new MongoClient(process.env.MONGODB_URI); await appMongo.connect(); appDb = appMongo.db(process.env.MONGODB_DATABASE);
    writer = createDeliveryLogWriter({ client: env.client, table: env.table, batchSize: 50 });
    shipper = createLogShipper({ db: appDb, client: env.client, writer, table: env.table, mode: 'poll', batchSize: 500, pollIntervalMs: 100, leaseMs: 6000, owner: `all-writers-${orgId}` });
    await shipper.start();
  }, 30000);

  afterAll(async () => {
    if (shipper) await shipper.stop(); if (writer) await writer.stop();
    if (appDb && ids.length) await appDb.collection('execution_logs').deleteMany({ _id: { $in: ids } });
    try { await require('../../src/mongodb').close(); } catch (_error) {}
    if (appMongo) await appMongo.close(); if (env) await env.close();
  }, 30000);

  async function latest(id) {
    const rows = await env.client.query(`SELECT argMax(status, version) AS status, argMax(steps, version) AS steps, argMax(follow_up, version) AS follow_up, argMax(stage_summary, version) AS stage_summary, argMax(stage_projection, version) AS stage_projection, argMax(request_payload, version) AS request_payload FROM ${env.table} WHERE org_id = {org:UInt64} AND id = {id:String} GROUP BY org_id,id FORMAT JSONEachRow`, { org: orgId, id });
    return rows[0] || null;
  }

  it('ships inserts and mutations from create/update/step, recordLog insert/update, follow-up, stages, abandon, bulk retry and bulk scrub paths', async () => {
    const execution = require('../../src/data/execution-logs');
    const logs = require('../../src/data/logs');
    const followUps = require('../../src/data/delivery-follow-ups');
    const stageState = require('../../src/stages/store/state');
    const stageOutbox = require('../../src/stages/outbox');

    const created = await execution.createExecutionLog({ orgId, direction: 'OUTBOUND', triggerType: 'EVENT', status: 'PENDING', integrationName: 'create-path', targetUrl: 'https://example.test/create' });
    const createdId = new ObjectId(created.executionLogId); ids.push(createdId);
    await execution.updateExecutionLog(created.executionLogId, { status: 'SUCCESS', durationMs: 11 });
    await execution.addExecutionStep(created.executionLogId, { name: 'created-step', status: 'success' });

    const traceId = `record-${orgId}`;
    await logs.recordLog(orgId, { traceId, direction: 'OUTBOUND', triggerType: 'EVENT', status: 'FAILED', integrationName: 'record-path', requestPayload: { phase: 'insert' } });
    const recordDoc = await appDb.collection('execution_logs').findOne({ orgId, traceId }); ids.push(recordDoc._id);
    await logs.recordLog(orgId, { id: traceId, direction: 'OUTBOUND', triggerType: 'EVENT', status: 'SUCCESS', attemptCount: 2, stageRecords: [{ runId: 'inline-stage', stageId: 'inline', at: new Date(), status: 'SUCCESS' }] });

    const followId = new ObjectId(); ids.push(followId);
    await appDb.collection('execution_logs').insertOne({ _id: followId, id: followId.toString(), orgId, status: 'SUCCESS', createdAt: new Date(), startedAt: new Date(), updatedAt: new Date() });
    await followUps.markLog(orgId, followId.toString(), { status: 'DELIVERED', checks: 2, done: true });

    const stageId = new ObjectId(); ids.push(stageId);
    await appDb.collection('execution_logs').insertOne({ _id: stageId, id: stageId.toString(), orgId, status: 'SUCCESS', createdAt: new Date(), startedAt: new Date(), updatedAt: new Date(), stageOutbox: [{ intentId: 'missing-stage', hook: 'on_failure', groupId: 'missing-group', stageId: 'missing', definitionHash: 'missing-definition', at: new Date(), input: {} }], stageProjection: [], stagePendingAt: new Date() });
    const run = { orgId, deliveryId: stageId.toString(), runId: 'state-run', seq: 1, at: new Date(), status: 'SUCCESS', done: true, outcome: 'ok', integrationId: 'stage-int', stage: { id: 'confirm', name: 'Confirm', hook: 'after_delivery' } };
    await stageState.advanceSummary(run);
    await stageOutbox.drainLog(orgId, stageId.toString());

    const abandonedId = new ObjectId(); ids.push(abandonedId);
    await appDb.collection('execution_logs').insertOne({ _id: abandonedId, id: abandonedId.toString(), orgId, status: 'RETRYING', createdAt: new Date(), startedAt: new Date(), updatedAt: new Date() });
    await execution.markLogAsAbandoned(abandonedId.toString());

    const retryId = new ObjectId(); ids.push(retryId);
    await appDb.collection('execution_logs').insertOne({ _id: retryId, id: retryId.toString(), orgId, status: 'FAILED', createdAt: new Date(), startedAt: new Date(), updatedAt: new Date() });
    await logs.bulkRetryLogs(orgId, [retryId.toString()]);

    const scrubId = new ObjectId(); ids.push(scrubId);
    await appDb.collection('execution_logs').insertOne({ _id: scrubId, id: scrubId.toString(), orgId, status: 'SUCCESS', createdAt: new Date(), startedAt: new Date(), updatedAt: new Date(), requestPayload: { blob: 'A'.repeat(700) } });
    await appDb.collection('execution_logs').bulkWrite([{ updateOne: { filter: { _id: scrubId }, update: { $set: { requestPayload: { blob: '[BASE64_REDACTED: 700 chars]' }, updatedAt: new Date() } } } }]);

    const targets = [created.executionLogId, recordDoc._id.toString(), followId.toString(), stageId.toString(), abandonedId.toString(), retryId.toString(), scrubId.toString()];
    await waitFor(async () => {
      const results = await Promise.all(targets.map((id) => latest(id)));
      return results.every(Boolean) ? results : null;
    }, 20000);
    const [createdRow, recordRow, followRow, stageRow, abandonedRow, retryRow, scrubRow] = await Promise.all(targets.map((id) => latest(id)));
    expect(createdRow.status).toBe('SUCCESS');
    expect(JSON.parse(createdRow.steps)).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'created-step' })]));
    expect(recordRow.status).toBe('SUCCESS');
    expect(JSON.parse(recordRow.stage_projection)).toEqual(expect.arrayContaining([expect.objectContaining({ runId: 'inline-stage' })]));
    expect(JSON.parse(followRow.follow_up)).toMatchObject({ status: 'DELIVERED', checks: 2 });
    expect(JSON.parse(stageRow.stage_summary)).toMatchObject({ confirm: { status: 'SUCCESS' } });
    expect(abandonedRow.status).toBe('ABANDONED');
    expect(retryRow.status).toBe('RETRYING');
    expect(JSON.parse(scrubRow.request_payload).blob).toContain('BASE64_REDACTED');
  }, 60000);
});
