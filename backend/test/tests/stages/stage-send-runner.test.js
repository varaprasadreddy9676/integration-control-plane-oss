'use strict';

jest.mock('../../../src/config', () => ({ security: {}, worker: {}, stages: {} }));
const mockDeliverSingleAction = jest.fn();
jest.mock('../../../src/processor/delivery-engine', () => ({ deliverSingleAction: (...args) => mockDeliverSingleAction(...args) }));

const send = require('../../../src/stages/runners/send');
const { executeStage, executeDeps } = require('../../../src/stages/executor');
const runners = require('../../../src/stages/runners');

describe('send runner', () => {
  it('validates a credential reference and rejects raw secrets', () => {
    expect(send.validate({ target: { url: 'https://api.example.test', auth: { type: 'API_KEY', credentialRef: 'cred-1' } } })).toEqual([]);
    expect(send.validate({ target: { url: 'https://api.example.test', auth: { type: 'API_KEY', apiKey: 'plain-text' } } })).toEqual(expect.arrayContaining([expect.objectContaining({ path: 'target.auth', message: expect.stringContaining('raw credential fields') })]));
  });

  it('calls the supplied delivery sender with a stable idempotency key and records outputs', async () => {
    const calls = [];
    const deps = {
      runners, resolveCredential: async () => null, sendDelivery: async (request) => { calls.push(request); return { status: 'SUCCESS', logId: 'target-log' }; },
    };
    const stage = { id: 'send', name: 'Send', hook: 'after_delivery', runner: { type: 'send', config: { target: { url: 'https://api.example.test', method: 'POST', body: { message: '{{ event.text }}' } } } }, recording: { level: 'full' } };
    const execute = () => executeStage({ stage, integration: { id: 'integration' }, scope: { event: { text: 'hello' }, delivery: {}, stages: {}, vars: {} }, deadline: Date.now() + 3000, meta: { orgId: 1, deliveryId: 'parent', jobId: 'job-1', traceId: 'trace-1', seq: 1 }, deps });
    const first = await execute();
    const second = await execute();
    expect(first).toMatchObject({ outcome: 'ok', data: { deliveryLogId: 'target-log', deliveryStatus: 'SUCCESS' } });
    expect(calls[0].body).toEqual({ message: 'hello' });
    expect(calls[0].idempotencyKey).toBe(calls[1].idempotencyKey);
    expect(calls[0].parentDeliveryId).toBe('parent');
    expect(first.record).toMatchObject({ traceId: 'trace-1', parentDeliveryId: 'parent' });
  });

  it('isolates ad-hoc sends from action zero and gives their log a fresh trace key', async () => {
    mockDeliverSingleAction.mockResolvedValue({ status: 'SUCCESS' });
    const deps = executeDeps();
    await deps.sendDelivery({
      integration: { id: 'i', actions: [{ stages: [{ id: 'recursive' }] }], stages: [{ id: 'parent' }] },
      url: 'https://example.test', method: 'POST', body: {}, orgId: 1, traceId: 'parent-trace', parentDeliveryId: 'parent-log',
    });
    const [integration, , , , actionIndex, childTraceId, , metadata] = mockDeliverSingleAction.mock.calls[0];
    expect(integration).not.toHaveProperty('actions');
    expect(integration).not.toHaveProperty('stages');
    expect(actionIndex).toBe(0);
    expect(childTraceId).not.toBe('parent-trace');
    expect(metadata).toMatchObject({ parentDeliveryId: 'parent-log', parentTraceId: 'parent-trace' });
  });
});
