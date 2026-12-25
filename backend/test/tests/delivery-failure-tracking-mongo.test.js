'use strict';

// Every failed delivery counts for the failure alert, 4xx answers included, without opening the
// circuit for them. Needs STAGE_MONGO_TEST_URI.
const TEST_URI = process.env.STAGE_MONGO_TEST_URI;
const describeMongo = TEST_URI ? describe : describe.skip;
if (TEST_URI) {
  process.env.MONGODB_URI = TEST_URI;
  process.env.MONGODB_DATABASE = `failure_tracking_${process.pid}`;
}

const mockRequest = jest.fn();
jest.mock('../../src/services/destination-http-client', () => ({
  ...jest.requireActual('../../src/services/destination-http-client'),
  requestFetchForOrg: (...args) => mockRequest(...args),
}));

const mongodb = require('../../src/mongodb');
const data = require('../../src/data');
const episodes = require('../../src/data/alert-episodes');
const { mapIntegrationFromMongo } = require('../../src/data/helpers');
const { deliverToIntegration } = require('../../src/processor/delivery-engine');
const { createDeliveryFailureHealthWatcher, FAILING_ALERT_AFTER_MS } = require('../../src/services/delivery-failure-health');

jest.setTimeout(30000);
const ORG = 4301;
const reply = (status) => {
  const text = async () => '{}';
  return { ok: status < 300, status, headers: { get: () => null }, text, json: async () => ({}), clone: () => ({ text }) };
};

describeMongo('delivery failure tracking (MongoDB)', () => {
  let configs;
  beforeAll(async () => { configs = (await mongodb.connect()).collection('integration_configs'); });
  afterAll(async () => { await mongodb.getDb().dropDatabase(); await mongodb.close(); });
  beforeEach(async () => { await Promise.all([configs.deleteMany({}), mongodb.getDb().collection(episodes.COLLECTION).deleteMany({})]); });

  const add = async (extra = {}) => (await configs.insertOne({
    orgId: ORG, name: 'Orders', type: 'ORDER', direction: 'OUTBOUND', isActive: true, targetUrl: 'https://api.partner.test/in', httpMethod: 'POST', retryCount: 0, actionDelayMs: 0, ...extra,
  })).insertedId;
  const read = (_id) => configs.findOne({ _id });
  let seq = 0;
  const deliver = async (_id) => {
    seq += 1;
    return deliverToIntegration(mapIntegrationFromMongo(await read(_id)), { id: `f-${seq}`, eventId: `f-${seq}`, event_type: 'ORDER', orgId: ORG, payload: { seq } });
  };

  it('counts 4xx answers and keeps the start of the failures, with the circuit closed; a success clears both', async () => {
    const id = await add({ circuitBreakerThreshold: 2 });
    mockRequest.mockImplementation(async () => reply(400));
    await deliver(id);
    const since = (await read(id)).failingSince;
    expect(since).toBeInstanceOf(Date);
    await deliver(id);
    await deliver(id);
    const failing = await read(id);
    expect(failing).toMatchObject({ failuresInARow: 3, failingSince: since, lastFailureMessage: expect.stringContaining('400') });
    expect(failing.consecutiveFailures || 0).toBe(0);
    expect(failing.circuitState || 'CLOSED').toBe('CLOSED');

    mockRequest.mockImplementation(async () => reply(200));
    await deliver(id);
    expect(await read(id)).toMatchObject({ failuresInARow: 0, failingSince: null });
  });

  it('still opens the circuit for server errors, and counts them once each', async () => {
    const id = await add({ circuitBreakerThreshold: 2 });
    mockRequest.mockImplementation(async () => reply(500));
    await deliver(id);
    await deliver(id);
    expect(await read(id)).toMatchObject({ failuresInARow: 2, consecutiveFailures: 2, circuitState: 'OPEN' });
  });

  it('counts an event once for all its destinations, and one that always fails is not hidden by one that works', async () => {
    const id = await add({ actions: [{ id: 'a', name: 'Broken', targetUrl: 'https://broken.test/in' }, { id: 'b', name: 'Fine', targetUrl: 'https://fine.test/in' }] });
    mockRequest.mockImplementation(async (url) => reply(url.includes('broken') ? 400 : 200));
    await deliver(id);
    await deliver(id);
    expect(await read(id)).toMatchObject({ failuresInARow: 2, lastFailureMessage: expect.stringContaining('400') });
  });

  it('does not take a skipped event for a success', async () => {
    const id = await add();
    await data.recordDeliveryFailure(String(id), { shouldTripCircuit: false, lastErrorMessage: '$odd message' });
    await data.recordDeliverySuccess(String(id), { trackOutcome: false });
    expect(await read(id)).toMatchObject({ failuresInARow: 1, lastFailureMessage: '$odd message' });
  });

  it('raises one alert and one recovery with two processes checking', async () => {
    const id = await add();
    for (let i = 0; i < 3; i += 1) await data.recordDeliveryFailure(String(id), { shouldTripCircuit: false, lastErrorMessage: 'Client error: 404' });
    const alerts = [];
    let now = Date.now();
    const watcher = () => createDeliveryFailureHealthWatcher({
      listCandidates: data.listFailingOrAlertedIntegrations, episodes, recordAlert: async (_org, alert) => alerts.push(alert), log: () => {}, now: () => now,
    });
    const [a, b] = [watcher(), watcher()];
    await Promise.all([a.check(), b.check()]);
    expect(alerts).toEqual([]);
    now += FAILING_ALERT_AFTER_MS + 1000;
    await Promise.all([a.check(), b.check(), a.check()]);
    await data.recordDeliverySuccess(String(id));
    await Promise.all([a.check(), b.check(), watcher().check()]);
    expect(alerts.map((alert) => alert.type)).toEqual(['INTEGRATION_DELIVERY_FAILING', 'INTEGRATION_DELIVERY_RECOVERED']);
    expect(alerts[0].errorMessage).toBe('Client error: 404');
  });
});
