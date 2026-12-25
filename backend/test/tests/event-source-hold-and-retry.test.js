'use strict';

// An event whose handling fails before anything durable exists keeps its place in the source and is
// tried again; one that fails every time is recorded as failed before the source moves on.
jest.mock('kafkajs', () => ({ Kafka: jest.fn() }));
jest.mock('../../src/config', () => ({ eventAudit: { enabled: true } }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/worker-heartbeat', () => ({ updateHeartbeat: jest.fn() }));
jest.mock('../../src/processor/event-processor', () => ({ processEvent: jest.fn() }));

let mockDatabaseUp = true;
let mockRows = {};
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => {
    if (!mockDatabaseUp) throw new Error('MongoDB connection unavailable');
    return { collection: (name) => ({ findOne: async () => mockRows[name] || null }) };
  }),
}));
const mockWhenUp = (value) => async () => { if (!mockDatabaseUp) throw new Error('MongoDB connection unavailable'); return value; };
jest.mock('../../src/data', () => ({
  resolveOrgIdFromEvent: jest.fn((event) => event.orgId),
  getBucketTimestamp: jest.fn((date) => date),
  hashPayload: jest.fn(() => 'hash'),
  extractSafePayload: jest.fn(() => ({})),
  extractSourceMetadata: jest.fn(() => ({})),
  recordEventAudit: jest.fn(),
  updateEventAudit: jest.fn(),
  isEventAlreadyProcessed: jest.fn(),
  wasProcessedUnderLegacyId: jest.fn(async () => false),
  listInvalidationProfiles: jest.fn(),
  listConditionProfiles: jest.fn(),
  listIntegrationsForProcessing: jest.fn(),
  markEventComplete: jest.fn(),
  saveProcessedEvent: jest.fn(),
}));

const data = require('../../src/data');
const { processEvent } = require('../../src/processor/event-processor');
const { createEventHandler } = require('../../src/processor/event-handler');
const { MysqlEventSource } = require('../../src/adapters/MysqlEventSource');
const { KafkaEventSource } = require('../../src/adapters/KafkaEventSource');

const ORG = 7;
let run = 0; // the in-memory duplicate cache is shared: every test uses its own payloads
const failedAudits = () => data.updateEventAudit.mock.calls.filter(([, update]) => update.status === 'FAILED').map(([eventId]) => eventId);
const delivered = () => processEvent.mock.calls.map(([event]) => event.payload.n);

beforeEach(() => {
  run += 1;
  jest.clearAllMocks();
  mockDatabaseUp = true;
  mockRows = {};
  data.recordEventAudit.mockImplementation(mockWhenUp('audit'));
  data.updateEventAudit.mockImplementation(mockWhenUp(true));
  data.isEventAlreadyProcessed.mockResolvedValue(false);
  data.listInvalidationProfiles.mockImplementation(mockWhenUp([]));
  data.listConditionProfiles.mockImplementation(mockWhenUp([]));
  data.listIntegrationsForProcessing.mockImplementation(mockWhenUp([{ id: 'integration-1' }]));
  data.saveProcessedEvent.mockResolvedValue(true);
  processEvent.mockReset().mockResolvedValue({ deliveryResults: [{ status: 'SUCCESS', logId: 'log' }] });
});

function mysqlSource(ids, concurrency = 1) {
  const adapter = new MysqlEventSource({
    orgId: ORG, pool: { query: jest.fn() }, table: 'events', concurrency,
    columnMapping: { id: 'id', orgId: 'org_id', eventType: 'event_type', payload: 'payload' },
  });
  let checkpoint = 0;
  adapter._getCheckpoint = async () => checkpoint;
  adapter._setCheckpoint = jest.fn(async (id) => { if (!mockDatabaseUp) throw new Error('MongoDB connection unavailable'); checkpoint = Number(id); });
  adapter._fetchRows = async (from) => ids.filter((id) => id > from).map((id) => ({ _id: id, _orgId: ORG, _eventType: 'E', _payload: { n: id, run } }));
  adapter._fetchMaxId = async () => Math.max(...ids);
  const handler = createEventHandler('mysql');
  return { adapter, poll: () => adapter._pollCycle(handler).then(() => null, (error) => error.message), checkpoint: () => checkpoint };
}

describe('MySQL source', () => {
  it('holds the row through a database outage, however long, and then delivers it once', async () => {
    const source = mysqlSource([1, 2]);
    mockDatabaseUp = false;
    for (let i = 0; i < 12; i += 1) expect(await source.poll()).toMatch(/unavailable/);
    expect(source.checkpoint()).toBe(0);
    expect(source.adapter.retryBlockedUntil).toBeGreaterThan(Date.now());
    expect(processEvent).not.toHaveBeenCalled();

    mockDatabaseUp = true;
    expect(await source.poll()).toBeNull();
    expect(source.checkpoint()).toBe(2);
    expect(delivered()).toEqual([1, 2]);
    expect(failedAudits()).toEqual([]);
  });

  it('records a row that fails every time, then moves on to the next', async () => {
    const source = mysqlSource([1, 2]);
    processEvent.mockImplementation(async (event) => {
      if (event.payload.n === 1) throw new Error('bad row');
      return { deliveryResults: [{ status: 'SUCCESS' }] };
    });
    for (let i = 0; i < 4; i += 1) expect(await source.poll()).toBe('bad row');
    expect(source.checkpoint()).toBe(0);
    expect(failedAudits()).toEqual([]);

    expect(await source.poll()).toBeNull();
    expect(source.checkpoint()).toBe(2);
    expect(failedAudits()).toEqual([`mysql-${ORG}-E-1`]);
    expect(data.recordEventAudit).toHaveBeenCalledWith(expect.objectContaining({ eventId: `mysql-${ORG}-E-1`, status: 'FAILED', errorMessage: 'bad row' }));
    expect(delivered()).toEqual([1, 1, 1, 1, 1, 2]);
  });

  it('does not move past a failed row it cannot record', async () => {
    const source = mysqlSource([1]);
    processEvent.mockRejectedValue(new Error('bad row'));
    data.recordEventAudit.mockImplementation(async (audit) => { if (audit.status === 'FAILED') throw new Error('not writable'); return 'audit'; });
    for (let i = 0; i < 8; i += 1) expect(await source.poll()).toBe('bad row');
    expect(source.checkpoint()).toBe(0);
  });

  it('moves on at once when the failed attempt left a delivery that retries on its own', async () => {
    const source = mysqlSource([1, 2]);
    mockRows = { execution_logs: { _id: 'log' } };
    processEvent.mockRejectedValueOnce(new Error('after the first delivery'));
    expect(await source.poll()).toBeNull();
    expect(source.checkpoint()).toBe(2);
    expect(delivered()).toEqual([1, 2]);
    expect(failedAudits()).toEqual([`mysql-${ORG}-E-1`]);
  });

  it('looks for such a delivery after an outage, before processing the row again', async () => {
    const source = mysqlSource([1]);
    processEvent.mockImplementationOnce(async () => { mockDatabaseUp = false; throw new Error('connection lost'); });
    expect(await source.poll()).toBe('connection lost');
    mockDatabaseUp = true;
    mockRows = { execution_logs: { _id: 'log' } };
    expect(await source.poll()).toBeNull();
    expect(source.checkpoint()).toBe(1);
    expect(processEvent).toHaveBeenCalledTimes(1);
  });

  it('does not deliver again when only the checkpoint failed after processing', async () => {
    const source = mysqlSource([1]);
    processEvent.mockImplementationOnce(async () => { mockDatabaseUp = false; return { deliveryResults: [{ status: 'SUCCESS' }] }; });
    expect(await source.poll()).toMatch(/unavailable/);
    expect(source.checkpoint()).toBe(0);
    mockDatabaseUp = true;
    jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60000); // the in-memory duplicate cache has expired
    expect(await source.poll()).toBeNull();
    Date.now.mockRestore();
    expect(source.checkpoint()).toBe(1);
    expect(processEvent).toHaveBeenCalledTimes(1);
  });

  it('bounds a reminder event that can never be handled', async () => {
    const source = mysqlSource([1]);
    processEvent.mockRejectedValue(Object.assign(new Error('no appointment id'), { retryAppointmentSourceEvent: true }));
    mockRows = { execution_logs: { _id: 'log' } }; // a skip log of the same attempt is not a retry
    for (let i = 0; i < 4; i += 1) expect(await source.poll()).toBe('no appointment id');
    expect(await source.poll()).toBeNull();
    expect(source.checkpoint()).toBe(1);
  });

  it('with concurrency, ends the batch only when the neighbours of a held row have finished', async () => {
    const source = mysqlSource([1, 2, 3], 2);
    let finishSecond;
    processEvent.mockImplementation(async (event) => {
      if (event.payload.n === 1) throw new Error('bad row');
      await new Promise((resolve) => { finishSecond = resolve; });
      return { deliveryResults: [] };
    });
    let ended = false;
    const cycle = source.poll().then((result) => { ended = true; return result; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ended).toBe(false);
    finishSecond();
    expect(await cycle).toBe('bad row');
    expect(delivered()).toEqual([1, 2]); // row 3 is not started
    expect(source.checkpoint()).toBe(0);
  });
});

describe('Kafka source', () => {
  const TOPIC = 'integration-events';
  let adapter;
  let consumer;
  let commits;

  beforeEach(() => {
    jest.useFakeTimers();
    commits = [];
    consumer = {
      commitOffsets: jest.fn(async ([{ offset }]) => { commits.push(offset); }),
      pause: jest.fn(), resume: jest.fn(), seek: jest.fn(), disconnect: jest.fn(async () => {}),
    };
    adapter = new KafkaEventSource({ orgId: ORG, topic: TOPIC });
    adapter.consumer = consumer;
    adapter.handler = createEventHandler('kafka');
  });
  afterEach(() => jest.useRealTimers());

  const message = (offset, value = JSON.stringify({ orgId: ORG, eventType: 'E', payload: { n: offset, run } })) => ({ offset: String(offset), value: Buffer.from(value) });

  it('pauses the partition at the message, reads it again after a growing delay, and commits past it only once handled', async () => {
    mockDatabaseUp = false;
    await adapter._handleMessage(TOPIC, 0, message(5));
    expect(consumer.pause).toHaveBeenCalledWith([{ topic: TOPIC, partitions: [0] }]);
    expect(consumer.seek).toHaveBeenCalledWith({ topic: TOPIC, partition: 0, offset: '5' });
    expect(commits).toEqual(['5']); // the same message, never the next one
    await jest.advanceTimersByTimeAsync(999);
    expect(consumer.resume).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    expect(consumer.resume).toHaveBeenCalledWith([{ topic: TOPIC, partitions: [0] }]);

    await adapter._handleMessage(TOPIC, 0, message(5));
    await jest.advanceTimersByTimeAsync(1999);
    expect(consumer.resume).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(consumer.resume).toHaveBeenCalledTimes(2);

    mockDatabaseUp = true;
    await adapter._handleMessage(TOPIC, 0, message(5));
    expect(delivered()).toEqual([5]);
    expect(commits[commits.length - 1]).toBe('6');
    expect(adapter.holds.size).toBe(0);
  });

  it('records a message that fails every time and commits past it', async () => {
    processEvent.mockRejectedValue(new Error('bad message'));
    for (let i = 0; i < 4; i += 1) await adapter._handleMessage(TOPIC, 0, message(8));
    expect(commits).not.toContain('9');
    await adapter._handleMessage(TOPIC, 0, message(8));
    expect(commits[commits.length - 1]).toBe('9');
    expect(failedAudits()).toEqual([`kafka-${ORG}-E-${TOPIC}-0-8`]);
  });

  it('records a message that is not valid JSON at once, and holds it while the database is away', async () => {
    mockDatabaseUp = false;
    await adapter._handleMessage(TOPIC, 1, message(3, 'not json'));
    expect(commits).toEqual(['3']);
    mockDatabaseUp = true;
    await adapter._handleMessage(TOPIC, 1, message(3, 'not json'));
    expect(commits).toEqual(['3', '4']);
    expect(failedAudits()).toEqual([`kafka-${TOPIC}-1-3`]);
    expect(processEvent).not.toHaveBeenCalled();
  });

  it('does not resume after stop', async () => {
    mockDatabaseUp = false;
    await adapter._handleMessage(TOPIC, 0, message(5));
    await adapter.stop();
    await jest.advanceTimersByTimeAsync(120000);
    expect(consumer.resume).not.toHaveBeenCalled();
  });
});
