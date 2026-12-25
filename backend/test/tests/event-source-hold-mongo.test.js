'use strict';

const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `event_source_hold_${process.pid}`;
}
jest.mock('../../src/processor/event-processor', () => ({ processEvent: jest.fn() }));

const mongodb = require('../../src/mongodb');
const data = require('../../src/data');
const integrations = require('../../src/data/integrations');
const { processEvent } = require('../../src/processor/event-processor');
const { createEventHandler } = require('../../src/processor/event-handler');
const { MysqlEventSource } = require('../../src/adapters/MysqlEventSource');

jest.setTimeout(30000);

describeMongo('MySQL source through a database outage (MongoDB)', () => {
  const orgId = 6161;
  let db;
  let source;
  let handler;

  beforeAll(async () => {
    db = await mongodb.connect();
    await mongodb.ensureIndexes();
    await integrations.addIntegration(orgId, { name: 'Target', type: 'E', direction: 'OUTBOUND', isActive: true, targetUrl: 'https://example.test/send', httpMethod: 'POST', outgoingAuthType: 'NONE' });
  });
  afterAll(async () => {
    await db?.dropDatabase();
    await mongodb.close();
  });
  beforeEach(async () => {
    await Promise.all(['event_audit', 'processed_events', 'execution_logs', 'source_checkpoints'].map((name) => db.collection(name).deleteMany({})));
    processEvent.mockReset().mockResolvedValue({ deliveryResults: [{ status: 'SUCCESS' }] });
    source = new MysqlEventSource({ orgId, pool: { query: jest.fn() }, table: 'events', columnMapping: { id: 'id', orgId: 'org_id', eventType: 'event_type', payload: 'payload' } });
    await source._setCheckpoint(0);
    source._fetchMaxId = async () => 2;
    handler = createEventHandler('mysql');
  });
  afterEach(() => jest.restoreAllMocks());

  const useRows = (test) => {
    source._fetchRows = async (from) => [1, 2].filter((id) => id > from).map((id) => ({ _id: id, _orgId: orgId, _eventType: 'E', _payload: { id, test } }));
  };
  const poll = () => source._pollCycle(handler).then(() => null, (error) => error.message);
  const checkpoint = async () => Number((await db.collection('source_checkpoints').findOne({ sourceIdentifier: source.sourceIdentifier })).lastProcessedId);
  const audits = async () => (await db.collection('event_audit').find({}).sort({ sourceId: 1 }).toArray()).map((row) => [row.sourceId, row.status]);

  it('keeps the row while the database is away and delivers it afterwards', async () => {
    useRows('outage');
    const working = mongodb.getDbSafe;
    let away = false;
    jest.spyOn(mongodb, 'getDbSafe').mockImplementation(async () => { if (away) throw new Error('no primary'); return working(); });
    jest.spyOn(source, '_getCheckpoint').mockResolvedValueOnce(0); // the outage begins after the rows were read
    away = true;
    expect(await poll()).toBe('no primary');
    away = false;
    expect(await checkpoint()).toBe(0);
    expect(await poll()).toBeNull();
    expect(await checkpoint()).toBe(2);
    expect(processEvent).toHaveBeenCalledTimes(2);
    expect(await audits()).toEqual([['1', 'DELIVERED'], ['2', 'DELIVERED']]);
  });

  it('writes the FAILED audit row of a row that never works, also when its first audit write is what fails', async () => {
    useRows('poison');
    const record = data.recordEventAudit;
    jest.spyOn(data, 'recordEventAudit').mockImplementation(async (audit) => {
      if (audit.sourceId === '1' && audit.status === 'RECEIVED') throw new Error('cannot store this row');
      return record(audit);
    });
    for (let i = 0; i < 4; i += 1) expect(await poll()).toBe('cannot store this row');
    expect(await poll()).toBeNull();
    expect(await checkpoint()).toBe(2);
    expect(await audits()).toEqual([['1', 'FAILED'], ['2', 'DELIVERED']]);
  });

  it('moves on when the failed attempt left a delivery log behind', async () => {
    useRows('durable');
    processEvent.mockImplementationOnce(async (event) => {
      await data.recordLog(orgId, { eventId: event.eventId, eventType: 'E', status: 'RETRYING', originalPayload: {}, traceId: 'trace-durable' });
      throw new Error('after the first delivery');
    });
    expect(await poll()).toBeNull();
    expect(await checkpoint()).toBe(2);
    expect(processEvent).toHaveBeenCalledTimes(2);
  });
});
