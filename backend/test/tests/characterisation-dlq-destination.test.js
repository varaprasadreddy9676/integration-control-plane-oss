'use strict';

jest.mock('node-cron', () => ({ schedule: jest.fn(() => ({ stop: jest.fn() })) }));
const mockFindOne = jest.fn();
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn().mockResolvedValue({ collection: () => ({ findOne: (...args) => mockFindOne(...args) }) }) }));
const mockEntries = jest.fn(); const mockUpdate = jest.fn(); const mockRetry = jest.fn();
jest.mock('../../src/data/dlq', () => ({ getDLQEntriesForRetry: (...a) => mockEntries(...a), claimDLQEntry: async (id) => (await mockEntries()).find((e) => e.dlqId === id), updateDLQEntry: (...a) => mockUpdate(...a), recordRetryAttempt: (...a) => mockRetry(...a) }));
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

describe('DLQ recovery resolves the destination by id', () => {
  const partnerA = { id: 'act_aaaaaaaaaaaa', name: 'A', targetUrl: 'https://a.example.test' };
  const partnerB = { id: 'act_bbbbbbbbbbbb', name: 'B', targetUrl: 'https://b.example.test' };
  const entry = (extra = {}) => ({ dlqId: 'dlq-1', traceId: 'trace-1', orgId: 9, direction: 'INBOUND', retryCount: 0, maxRetries: 3, integrationConfigId: 'integration-1', payload: {}, metadata: {}, ...extra });
  beforeEach(() => {
    jest.clearAllMocks();
    mockFindOne.mockResolvedValue({ _id: 'integration-1', id: 'integration-1', isActive: true, orgId: 9, actions: [partnerB, partnerA] });
    mockEntries.mockResolvedValue([entry({ actionId: partnerA.id, metadata: { actionIndex: 0, actionId: partnerA.id } })]);
    mockExecution.mockResolvedValue({ eventType: 'test.event' }); mockLog.mockResolvedValue('log-1'); mockDeliver.mockResolvedValue({ status: 'SUCCESS', logId: 'log-1' });
  });
  it('retries the destination that failed after a reorder, and logs its new position', async () => {
    await processDLQRetries();
    expect(mockDeliver.mock.calls[0][1]).toBe(partnerA);
    expect(mockDeliver.mock.calls[0][4]).toBe(1);
  });
  it('does not send when the destination was removed, and parks the entry with the reason', async () => {
    mockFindOne.mockResolvedValue({ _id: 'integration-1', id: 'integration-1', isActive: true, orgId: 9, actions: [partnerB] });
    await processDLQRetries();
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith('dlq-1', 9, expect.objectContaining({ status: 'abandoned', resolutionMethod: 'destination_changed', resolutionNotes: 'Destination was removed' }));
    expect(mockRetry).not.toHaveBeenCalled();
  });
  it('old entry with a name and an unchanged URL resolves', async () => {
    mockEntries.mockResolvedValue([entry({ metadata: { actionName: 'A', targetUrl: partnerA.targetUrl } })]);
    await processDLQRetries();
    expect(mockDeliver.mock.calls[0][1]).toBe(partnerA);
  });
  it('old entry with only a name and two destinations is blocked', async () => {
    mockEntries.mockResolvedValue([entry({ metadata: { actionName: 'A' } })]);
    await processDLQRetries();
    expect(mockDeliver).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith('dlq-1', 9, expect.objectContaining({ resolutionNotes: 'Destination changed since this delivery: review before sending' }));
  });
  it('old entry with a position only and two destinations is blocked', async () => {
    mockEntries.mockResolvedValue([entry({ metadata: { actionIndex: 0 } })]);
    await processDLQRetries();
    expect(mockDeliver).not.toHaveBeenCalled();
  });
  it('old entry resolves to the sole destination', async () => {
    mockFindOne.mockResolvedValue({ _id:'integration-1', id:'integration-1', isActive:true, orgId:9, actions:[partnerA] });
    mockEntries.mockResolvedValue([entry({ dlqId: 'dlq-3' })]);
    await processDLQRetries();
    expect(mockDeliver.mock.calls[0][1]).toBe(partnerA);
  });
});
