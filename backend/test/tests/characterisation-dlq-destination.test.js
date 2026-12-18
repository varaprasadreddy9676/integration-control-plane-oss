'use strict';

jest.mock('node-cron', () => ({ schedule: jest.fn(() => ({ stop: jest.fn() })) }));
const mockFindOne = jest.fn();
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn().mockResolvedValue({ collection: () => ({ findOne: (...args) => mockFindOne(...args) }) }) }));
const mockEntries = jest.fn(); const mockUpdate = jest.fn(); const mockRetry = jest.fn();
jest.mock('../../src/data/dlq', () => ({ getDLQEntriesForRetry: (...a) => mockEntries(...a), updateDLQEntry: (...a) => mockUpdate(...a), recordRetryAttempt: (...a) => mockRetry(...a) }));
const mockExecution = jest.fn(); jest.mock('../../src/data/execution-logs', () => ({ getExecutionLog: (...a) => mockExecution(...a) }));
const mockLog = jest.fn(); jest.mock('../../src/data', () => ({ recordLog: (...a) => mockLog(...a) }));
jest.mock('../../src/processor/auth-helper', () => ({ buildAuthHeaders: jest.fn(async () => ({})), clearCachedToken: jest.fn() }));
jest.mock('../../src/services/transformer', () => ({ applyTransform: jest.fn(async (_i,p) => p), hasResponseTransform: Boolean, applyResponseTransform: jest.fn() }));
const mockDeliver = jest.fn(); jest.mock('../../src/processor/delivery-engine', () => ({ deliverSingleAction: (...a) => mockDeliver(...a) }));
jest.mock('axios', () => jest.fn(async () => ({ status: 200, data: { ok: true }, headers: {} })));
jest.mock('../../src/utils/runtime', () => ({ fetch: jest.fn(), AbortController: class { constructor(){this.signal={};} abort(){} } }));
jest.mock('../../src/services/destination-http-client', () => ({ requestFetchForOrg: jest.fn(), requestAxiosForOrg: jest.fn() }));
jest.mock('../../src/config', () => ({ worker: {} })); jest.mock('../../src/logger', () => ({ log: jest.fn() }));
const { processDLQRetries } = require('../../src/processor/dlq-worker');

describe('DLQ destination position characterization', () => {
  const partnerA = { id: 'partner-a', name: 'A', targetUrl: 'https://a.example.test' };
  const partnerB = { id: 'partner-b', name: 'B', targetUrl: 'https://b.example.test' };
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindOne.mockResolvedValue({ _id: 'integration-1', id: 'integration-1', isActive: true, orgId: 9, actions: [partnerB, partnerA] });
    mockEntries.mockResolvedValue([{ dlqId: 'dlq-1', traceId: 'trace-1', orgId: 9, direction: 'INBOUND', retryCount: 0, maxRetries: 3, integrationConfigId: 'integration-1', payload: {}, metadata: { actionIndex: 0, actionId: 'partner-a' } }]);
    mockExecution.mockResolvedValue({ eventType: 'test.event' }); mockLog.mockResolvedValue('log-1'); mockDeliver.mockResolvedValue({ status: 'SUCCESS', logId: 'log-1' });
  });
  // Current behavior: actionIndex 0 is resolved against the current array, so B receives A's logged retry.
  it('uses the current action at the stored index after reorder', async () => {
    await processDLQRetries();
    expect(mockDeliver.mock.calls[0][1]).toBe(partnerB);
  });
  // KNOWN BUG: #16
  test.failing('resolves reordered retry by stable destination id recorded at log time', async () => {
    await processDLQRetries();
    expect(mockDeliver.mock.calls[0][1]).toBe(partnerA);
  });
  it('uses actionName when actionIndex is absent', async () => {
    mockEntries.mockResolvedValue([{ dlqId:'dlq-2', traceId:'trace-2', orgId:9, direction:'INBOUND', retryCount:0, maxRetries:3, integrationConfigId:'integration-1', payload:{}, metadata:{ actionName:'A' } }]);
    await processDLQRetries();
    expect(mockDeliver.mock.calls[0][1]).toBe(partnerA);
  });
  it('uses the sole action when neither index nor name resolves', async () => {
    mockFindOne.mockResolvedValue({ _id:'integration-1', id:'integration-1', isActive:true, orgId:9, actions:[partnerA] });
    mockEntries.mockResolvedValue([{ dlqId:'dlq-3', traceId:'trace-3', orgId:9, direction:'INBOUND', retryCount:0, maxRetries:3, integrationConfigId:'integration-1', payload:{}, metadata:{} }]);
    await processDLQRetries();
    expect(mockDeliver.mock.calls[0][1]).toBe(partnerA);
  });
});
