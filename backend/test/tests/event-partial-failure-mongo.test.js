'use strict';

// One integration's unexpected error, or a row that could not be stored, must cost neither the other
// integrations of the event nor a second send of what is done.
const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `event_partial_failure_${process.pid}`;
}
jest.mock('../../src/processor/delivery-engine', () => ({ deliverToIntegration: jest.fn() }));

const mongodb = require('../../src/mongodb');
const data = require('../../src/data');
const eventSources = require('../../src/data/event-sources');
const integrations = require('../../src/data/integrations');
const { deliverToIntegration } = require('../../src/processor/delivery-engine');
const { createEventHandler } = require('../../src/processor/event-handler');
const { HttpPushAdapter } = require('../../src/adapters/HttpPushAdapter');

jest.setTimeout(30000);

describeMongo('an event of which some integrations fail unexpectedly (MongoDB)', () => {
  let db;
  let orgId = 7300;
  let failures; // integration name -> errors still to throw
  let sent;

  beforeAll(async () => { db = await mongodb.connect(); await mongodb.ensureIndexes(); });
  afterAll(async () => { await db?.dropDatabase(); await mongodb.close(); });
  beforeEach(() => {
    orgId += 1;
    sent = [];
    failures = {};
    deliverToIntegration.mockReset().mockImplementation(async (integration, event) => {
      if (failures[integration.name] > 0) {
        failures[integration.name] -= 1;
        if (failures.afterLog) await data.recordLog(orgId, { integrationConfigId: integration.id, eventId: event.eventId, eventType: 'E', status: 'PENDING', originalPayload: {}, traceId: `t-${orgId}-${integration.name}` });
        throw new Error(`${integration.name} broke`);
      }
      sent.push(integration.name);
      const logId = await data.recordLog(orgId, { integrationConfigId: integration.id, eventId: event.eventId, eventType: 'E', status: 'SUCCESS', originalPayload: {}, traceId: `t-${orgId}-${integration.name}` });
      return { status: 'SUCCESS', logId };
    });
  });
  afterEach(() => jest.restoreAllMocks());

  const add = (name, extra = {}) => integrations.addIntegration(orgId, { name, type: 'E', direction: 'OUTBOUND', isActive: true, targetUrl: 'https://example.test/send', httpMethod: 'POST', outgoingAuthType: 'NONE', ...extra });
  const delayed = { deliveryMode: 'DELAYED', schedulingConfig: { script: 'return Date.now() + 3600000;' } };
  const event = () => ({ id: `row-${orgId}`, eventId: `event-${orgId}`, orgId, event_type: 'E', payload: { orgId } });
  const audit = () => db.collection('event_audit').findOne({ eventId: `event-${orgId}` });
  const source = () => ({ ack: jest.fn(async () => {}), nack: jest.fn(async () => {}), retryCurrent: jest.fn(async () => {}) });

  it('runs the others, holds the event, and then runs only the one that is missing', async () => {
    await add('A'); await add('B'); await add('C');
    failures = { B: 1 };
    const handler = createEventHandler('kafka');
    const ctx = source();

    await handler(event(), ctx);
    expect(sent.sort()).toEqual(['A', 'C']);
    expect(ctx.retryCurrent).toHaveBeenCalledTimes(1);
    expect(ctx.ack).not.toHaveBeenCalled();

    await handler(event(), ctx);
    expect(sent.sort()).toEqual(['A', 'B', 'C']);
    expect(ctx.ack).toHaveBeenCalledTimes(1);
    expect(ctx.nack).not.toHaveBeenCalled();
    expect(await audit()).toMatchObject({ status: 'DELIVERED', deliveryStatus: { integrationsMatched: 3, deliveredCount: 3, failedCount: 0 } });
  });

  it('does not run an integration again whose delivery is logged already, and finishes the event', async () => {
    await add('A'); await add('B');
    failures = { A: 1, afterLog: true };
    const ctx = source();
    await createEventHandler('kafka')(event(), ctx);
    expect(sent).toEqual(['B']);
    expect(deliverToIntegration).toHaveBeenCalledTimes(2);
    expect(ctx.ack).toHaveBeenCalledTimes(1);
    expect((await audit()).deliveryStatus).toMatchObject({ deliveredCount: 1, failedCount: 1 });
  });

  it('gives up on an integration that always fails, without sending the others again', async () => {
    await add('A'); await add('B');
    failures = { B: 99 };
    const handler = createEventHandler('kafka');
    const ctx = source();
    for (let i = 0; i < 5; i += 1) await handler(event(), ctx);
    expect(sent).toEqual(['A']);
    expect(ctx.retryCurrent).toHaveBeenCalledTimes(4);
    expect(ctx.nack).toHaveBeenCalledTimes(1);
    expect(await audit()).toMatchObject({ status: 'FAILED', errorMessage: 'B broke' });
  });

  it('keeps an event whose scheduled row could not be stored, and stores each row once', async () => {
    await add('Later 1', delayed); await add('Later 2', delayed); await add('Now');
    const create = data.createScheduledIntegration;
    let broken = 1;
    jest.spyOn(data, 'createScheduledIntegration').mockImplementation(async (input) => {
      if (input.integrationName === 'Later 1' && broken) { broken -= 1; throw new Error('not writable'); }
      return create(input);
    });
    const handler = createEventHandler('mysql');
    const ctx = source();
    await handler(event(), ctx);
    expect(ctx.retryCurrent).toHaveBeenCalledTimes(1);
    expect(ctx.ack).not.toHaveBeenCalled();
    await handler(event(), ctx);
    expect(ctx.ack).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(['Now']);
    const rows = await db.collection('scheduled_integrations').find({ orgId }).toArray();
    expect(rows.map((row) => row.integrationName).sort()).toEqual(['Later 1', 'Later 2']);
  });

  it('does not store a row twice when its write went through and only the answer was lost', async () => {
    await add('Held', {
      deliveryMode: 'WAIT_FOR_CONDITION', resourceType: 'BOOKING', subjectExtraction: { mode: 'PATHS', paths: { bookingId: ['orgId'] } },
      conditionConfig: { payloadStrategy: 'ORIGINAL_EVENT', releaseRules: [{ eventTypes: ['GO'], action: 'RELEASE_HELD', matchKeys: ['bookingId'] }] },
    });
    const create = data.createHeldOutboundDelivery;
    jest.spyOn(data, 'createHeldOutboundDelivery').mockImplementation(async (input) => { await create(input); throw new Error('connection reset'); });
    const ctx = source();
    await createEventHandler('mysql')(event(), ctx);
    expect(ctx.ack).toHaveBeenCalledTimes(1);
    expect(data.createHeldOutboundDelivery).toHaveBeenCalledTimes(1);
    expect(await db.collection('held_outbound_deliveries').countDocuments({ orgId })).toBe(1);
  });

  it('does not repeat lifecycle rules, which could cancel what the first attempt scheduled', async () => {
    await add('A'); await add('B');
    failures = { B: 1 };
    const profiles = jest.spyOn(data, 'listInvalidationProfiles');
    const handler = createEventHandler('kafka');
    const ctx = source();
    await handler(event(), ctx);
    await handler(event(), ctx);
    expect(ctx.ack).toHaveBeenCalledTimes(1);
    expect(profiles).toHaveBeenCalledTimes(1);
  });

  it('HTTP push: the next attempt runs the missing integration, also after a restart', async () => {
    await add('A'); await add('B');
    failures = { B: 1 };
    await db.collection('pending_events').insertOne({ orgId, eventId: `event-${orgId}`, event_type: 'E', payload: { orgId }, status: 'pending', attempts: 0, createdAt: new Date() });
    const attempt = async () => {
      await db.collection('pending_events').updateOne({ orgId }, { $unset: { availableAt: '' } });
      await new HttpPushAdapter({ orgId, queueData: eventSources })._pollOnce(createEventHandler('http_push'));
      return db.collection('pending_events').findOne({ orgId });
    };
    expect(await attempt()).toMatchObject({ status: 'pending', settledIntegrations: [expect.objectContaining({ status: 'SUCCESS' })] });
    expect(sent).toEqual(['A']);
    expect((await attempt()).status).toBe('done');
    expect(sent).toEqual(['A', 'B']);
  });

  describe('Kafka ids from before topic and partition were part of them', () => {
    const legacyEventId = () => `kafka-${orgId}-E-5`;
    const kafkaEvent = (payload) => ({ ...event(), legacyEventId: legacyEventId(), payload });
    beforeEach(async () => {
      await add('A');
      await data.saveProcessedEvent(`old-key-${orgId}`, 'kafka-5', 'E', orgId, legacyEventId());
      await data.recordEventAudit({ eventId: legacyEventId(), source: 'kafka', sourceId: `kafka-5-${orgId}`, orgId, eventType: 'E', payloadHash: data.hashPayload({ n: 1, orgId }), receivedAt: new Date(), status: 'DELIVERED', timeline: [] });
    });

    it('skips the very message that was processed under its old id', async () => {
      const ctx = source();
      await createEventHandler('kafka')(kafkaEvent({ n: 1, orgId }), ctx);
      expect(ctx.ack).toHaveBeenCalledTimes(1);
      expect(sent).toEqual([]);
    });

    it('delivers the message of another partition that had the same old id', async () => {
      await createEventHandler('kafka')(kafkaEvent({ n: 2, orgId }), source());
      expect(sent).toEqual(['A']);
    });
  });
});
