'use strict';

// An accepted send is never reported as failed, whatever fails after it; a send whose answer was lost is
// never repeated by a dead letter unless the integration's own retries would repeat it too.
jest.mock('../../src/config', () => ({ security: {}, worker: {}, delivery: { duplicateGuard: false } }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn(), toObjectId: (id) => id }));
jest.mock('../../src/data', () => ({
  recordLog: jest.fn(), checkCircuitState: jest.fn(async () => ({ isOpen: false })), getUiConfigForEntity: jest.fn(async () => null),
  recordDeliverySuccess: jest.fn(), recordDeliveryFailure: jest.fn(),
}));
jest.mock('../../src/data/dlq', () => ({ createDLQEntry: jest.fn() }));
jest.mock('../../src/services/destination-http-client', () => ({ requestFetchForOrg: jest.fn() }));
jest.mock('../../src/services/transformer', () => ({ applyTransform: jest.fn(async (_integration, payload) => payload) }));
jest.mock('../../src/processor/auth-helper', () => ({ buildAuthHeaders: jest.fn(async () => ({})) }));
jest.mock('../../src/services/communication/adapter-registry', () => ({ send: jest.fn() }));
jest.mock('../../src/services/hl7/mllp-client', () => ({ sendMllpMessage: jest.fn() }));
jest.mock('../../src/stages/redaction', () => ({ effectiveRedaction: jest.fn(async () => null) }));
jest.mock('../../src/utils/event-utils', () => ({ ...jest.requireActual('../../src/utils/event-utils'), sleep: jest.fn(async () => {}) }));
const mockFail = jest.fn(async () => {});
const mockSuccess = jest.fn(async () => {});
jest.mock('../../src/utils/execution-logger', () => ({
  createExecutionLogger: () => ({ executionLogId: 'log-1', start: async () => {}, addStep: async () => {}, updateStatus: async () => {}, success: mockSuccess, fail: mockFail }),
}));

const data = require('../../src/data');
const { log } = require('../../src/logger');
const { createDLQEntry } = require('../../src/data/dlq');
const { sleep } = require('../../src/utils/event-utils');
const { requestFetchForOrg } = require('../../src/services/destination-http-client');
const adapterRegistry = require('../../src/services/communication/adapter-registry');
const { sendMllpMessage } = require('../../src/services/hl7/mllp-client');
const { deliverSingleAction, deliverToIntegration } = require('../../src/processor/delivery-engine');
const { deliverScheduledIntegration } = require('../../src/processor/scheduler-worker');

const HL7 = 'MSH|^~\\&|GW|HIS|RIS|RAD|20260101010101||ORM^O01|MSG-1|P|2.3\r';
const integration = { id: 'i1', name: 'Target', orgId: 5, targetUrl: 'https://example.test/send' };
const event = (payload = { n: 1 }) => ({ id: 'e1', eventId: 'e1', event_type: 'E', orgId: 5, payload });
const email = { name: 'Mail', kind: 'COMMUNICATION', communicationConfig: { channel: 'EMAIL', provider: 'SMTP' } };
const hl7Action = { name: 'Order', kind: 'HL7_MLLP', hl7Config: { host: 'hl7.example.test', port: 2575 } };
const http = { name: 'Post', targetUrl: 'https://example.test/send' };
const answer = (status) => { const make = () => ({ status, headers: { get: () => null }, text: async () => 'ok', clone: make }); return make(); };
const errors = () => log.mock.calls.filter(([level]) => level === 'error').map(([, message]) => message);

beforeEach(() => {
  jest.clearAllMocks();
  data.recordLog.mockReset().mockResolvedValue('log-1');
  data.recordDeliverySuccess.mockReset().mockResolvedValue(undefined);
  adapterRegistry.send.mockResolvedValue({ messageId: 'm1' });
  sendMllpMessage.mockReset().mockResolvedValue({ accepted: true, ack: { code: 'AA' }, rawAck: 'MSA|AA|MSG-1' });
  requestFetchForOrg.mockReset().mockResolvedValue(answer(200));
});

describe('accepted, but the log cannot be written', () => {
  const sends = [
    ['email', () => deliverSingleAction(integration, email, event()), () => adapterRegistry.send],
    ['HL7', () => deliverSingleAction(integration, hl7Action, event(HL7)), () => sendMllpMessage],
    ['HTTP action', () => deliverSingleAction(integration, http, event()), () => requestFetchForOrg],
    ['HTTP', () => deliverToIntegration(integration, event(), false, 0, null, 't1', true), () => requestFetchForOrg],
    ['scheduled HTTP', () => deliverScheduledIntegration({ id: 's1', orgId: 5, payload: { n: 1 }, targetUrl: 'https://example.test/send', httpMethod: 'POST' }, { ...integration, retryCount: 5 }), () => requestFetchForOrg],
  ];

  it.each(sends)('%s: writes the log again, not the message', async (_name, send, sender) => {
    data.recordLog.mockRejectedValueOnce(new Error('database away'));
    expect(await send()).toMatchObject({ status: 'SUCCESS', logId: 'log-1' });
    expect(sender()).toHaveBeenCalledTimes(1);
    expect(data.recordLog).toHaveBeenCalledTimes(2);
    expect(data.recordLog.mock.calls.every(([, row]) => row.status === 'SUCCESS')).toBe(true);
    expect(createDLQEntry).not.toHaveBeenCalled();
  });

  it.each(sends)('%s: stays accepted when the log can never be written, after a bounded number of tries', async (_name, send, sender) => {
    data.recordLog.mockRejectedValue(new Error('database away'));
    expect(await send()).toMatchObject({ status: 'SUCCESS' });
    expect(sender()).toHaveBeenCalledTimes(1);
    expect(data.recordLog.mock.calls.length).toBeLessThanOrEqual(4);
    expect(sleep.mock.calls.length).toBeLessThanOrEqual(2);
    expect(errors().join()).toMatch(/preserving accepted delivery outcome/);
    expect(createDLQEntry).not.toHaveBeenCalled();
    expect(mockFail).not.toHaveBeenCalled();
  });

  it('email: a failure after the log was written does not write it again', async () => {
    data.recordDeliverySuccess.mockRejectedValue(new Error('database away'));
    expect(await deliverSingleAction(integration, email, event())).toEqual({ status: 'SUCCESS', logId: 'log-1' });
    expect(data.recordLog).toHaveBeenCalledTimes(1);
  });

  it('a refused email is still a failure', async () => {
    adapterRegistry.send.mockRejectedValue(new Error('mailbox unavailable'));
    expect(await deliverSingleAction(integration, email, event())).toMatchObject({ status: 'FAILED' });
    expect(createDLQEntry).toHaveBeenCalledTimes(1);
  });
});

describe('HL7 without an acknowledgement', () => {
  it.each(['HL7_ACK_TIMEOUT', 'HL7_CONNECTION_CLOSED', 'HL7_ACK_PARSE_ERROR'])('%s: the outcome is unknown, for the caller, the log and the dead letter', async (code) => {
    sendMllpMessage.mockRejectedValue(Object.assign(new Error('no answer'), { code }));
    expect(await deliverSingleAction(integration, hl7Action, event(HL7))).toMatchObject({ status: 'FAILED', outcomeUnknown: true });
    expect(data.recordLog.mock.calls[0][1]).toMatchObject({ gatewayOutcome: 'sent', partnerOutcome: 'unknown' });
    expect(createDLQEntry).toHaveBeenCalledWith(expect.objectContaining({ outcomeUnknown: true }));
  });

  it.each(['HL7_CONNECT_ERROR', 'HL7_CONNECT_TIMEOUT'])('%s: nothing was sent, so it stays retryable', async (code) => {
    sendMllpMessage.mockRejectedValue(Object.assign(new Error('refused'), { code }));
    expect(await deliverSingleAction(integration, hl7Action, event(HL7))).not.toHaveProperty('outcomeUnknown');
    expect(createDLQEntry.mock.calls[0][0]).not.toHaveProperty('outcomeUnknown');
  });
});

describe('HTTP timeouts and the dead letter', () => {
  const timeout = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
  const refused = Object.assign(new Error('refused'), { code: 'ECONNREFUSED' });
  const single = (retryCount, attempt_count = 0) => deliverToIntegration({ ...integration, retryCount }, { ...event(), attempt_count }, false, 0, null, 't1', true);

  it('retries a timeout by default, so its dead letter may too', async () => {
    requestFetchForOrg.mockRejectedValue(timeout);
    expect(await single(3)).toMatchObject({ status: 'RETRYING', outcomeUnknown: true });
    expect(mockFail).not.toHaveBeenCalled();
    await single(3, 3);
    expect(mockFail.mock.calls[0][1]).not.toHaveProperty('outcomeUnknown');
  });

  it('parks a timeout when the integration does not retry, but not a refused connection', async () => {
    requestFetchForOrg.mockRejectedValue(timeout);
    await single(0);
    expect(mockFail.mock.calls[0][1]).toMatchObject({ outcomeUnknown: true });
    await deliverSingleAction({ ...integration, retryCount: 0 }, http, event());
    expect(createDLQEntry).toHaveBeenLastCalledWith(expect.objectContaining({ outcomeUnknown: true }));
    requestFetchForOrg.mockRejectedValue(refused);
    await single(0);
    expect(mockFail.mock.calls[1][1]).not.toHaveProperty('outcomeUnknown');
  });

  it('does the same for a scheduled send', async () => {
    const scheduled = { id: 's1', orgId: 5, payload: { n: 1 }, targetUrl: 'https://example.test/send', httpMethod: 'POST' };
    requestFetchForOrg.mockRejectedValue(timeout);
    await deliverScheduledIntegration(scheduled, { ...integration, retryCount: 0 });
    expect(mockFail.mock.calls[0][1]).toMatchObject({ outcomeUnknown: true });
    await deliverScheduledIntegration({ ...scheduled, attemptCount: 2 }, { ...integration, retryCount: 3 });
    expect(mockFail.mock.calls[1][1]).not.toHaveProperty('outcomeUnknown');
  });
});

describe('one of several destinations fails unexpectedly', () => {
  const several = { ...integration, actions: [{ ...http, id: 'a1', name: 'First' }, { ...http, id: 'a2', name: 'Second' }] };

  it('still sends to the others, and parks the failed one for a person', async () => {
    requestFetchForOrg.mockResolvedValueOnce(answer(500));
    data.recordLog.mockRejectedValueOnce(new Error('unexpected')).mockRejectedValueOnce(new Error('unexpected'));
    const result = await deliverToIntegration(several, event(), false, 0, null, 't1', true);
    expect(requestFetchForOrg).toHaveBeenCalledTimes(2);
    expect(result.status).toBe('PARTIAL_SUCCESS');
    expect(createDLQEntry).toHaveBeenCalledTimes(1);
    expect(createDLQEntry).toHaveBeenCalledWith(expect.objectContaining({ actionId: 'a1', outcomeUnknown: true }));
  });

  it('gives the event back to the source when the failure cannot be stored either', async () => {
    requestFetchForOrg.mockResolvedValueOnce(answer(500));
    data.recordLog.mockRejectedValueOnce(new Error('database away')).mockRejectedValueOnce(new Error('database away'));
    createDLQEntry.mockRejectedValueOnce(new Error('database away'));
    await expect(deliverToIntegration(several, event(), false, 0, null, 't1', true)).rejects.toThrow('database away');
  });
});
