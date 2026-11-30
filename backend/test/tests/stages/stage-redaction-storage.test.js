'use strict';

/**
 * Field-level redaction of the stored delivery log (src/stages/redaction.js,
 * applied by src/data/logs.js recordLog and src/data/execution-logs.js).
 *
 * The organisation + integration policy must reach the log itself — event,
 * request and response — not only step recordings, and for integrations with no
 * steps too. A redacted log is marked, and replay refuses it, because resending
 * it would deliver the redacted values to the partner.
 */

jest.mock('../../../src/data/ui-config', () => ({ getUiConfigForEntity: jest.fn() }));
jest.mock('../../../src/data/integrations', () => ({ getIntegrationById: jest.fn() }));
jest.mock('../../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const uiConfigData = require('../../../src/data/ui-config');
const integrationsData = require('../../../src/data/integrations');
const { log } = require('../../../src/logger');
const {
  redactForStorage,
  resolveOrgRedactionPolicy,
  __resetRedactionCache,
} = require('../../../src/stages/redaction');
const { assertReplayable, ReplayError } = require('../../../src/stages/replay');

const PHONE = '+447700900123';
const NAME = 'Jane Doe';

const logPayload = () => ({
  integrationConfigId: 'int-1',
  status: 'SUCCESS',
  originalPayload: { customer: { phone: PHONE, name: NAME }, orderId: 'A-1' },
  requestPayload: { to: PHONE, text: `Hello ${NAME}` },
  responseBody: JSON.stringify({ id: 'msg-1', customer: { phone: PHONE } }),
});

beforeEach(() => {
  __resetRedactionCache();
  jest.clearAllMocks();
  uiConfigData.getUiConfigForEntity.mockResolvedValue({});
  integrationsData.getIntegrationById.mockResolvedValue({});
});

describe('redactForStorage', () => {
  it('masks the organisation policy in the event, request and response of the log', async () => {
    uiConfigData.getUiConfigForEntity.mockResolvedValue({ redaction: { paths: ['customer.phone'], keys: ['to'] } });

    const { doc, applied } = await redactForStorage(33, 'int-1', logPayload());

    expect(applied).toBe(true);
    const stored = JSON.stringify(doc);
    expect(stored).not.toContain(PHONE);
    expect(doc.originalPayload.orderId).toBe('A-1');
    expect(doc.redaction).toEqual({ applied: true, paths: ['customer.phone'], keys: ['to'] });
  });

  it('applies the integration policy even when the integration has no steps', async () => {
    integrationsData.getIntegrationById.mockResolvedValue({ id: 'int-1', redaction: { paths: ['customer.name'] } });

    const { doc } = await redactForStorage(33, 'int-1', logPayload());

    expect(doc.originalPayload.customer.name).not.toBe(NAME);
    expect(doc.originalPayload.customer.phone).toBe(PHONE);
  });

  it('masks a JSON text body and leaves other text alone', async () => {
    uiConfigData.getUiConfigForEntity.mockResolvedValue({ redaction: { paths: ['customer.phone'] } });
    const payload = { ...logPayload(), requestPayload: 'plain text, not JSON' };

    const { doc } = await redactForStorage(33, 'int-1', payload);

    expect(JSON.parse(doc.responseBody).customer.phone).not.toBe(PHONE);
    expect(doc.requestPayload).toBe('plain text, not JSON');
  });

  it('changes nothing, and does not mark the log, without a policy', async () => {
    const payload = logPayload();

    const { doc, applied } = await redactForStorage(33, 'int-1', payload);

    expect(applied).toBe(false);
    expect(doc).toBe(payload);
    expect(doc.redaction).toBeUndefined();
  });

  it('does not change the caller\'s object', async () => {
    uiConfigData.getUiConfigForEntity.mockResolvedValue({ redaction: { paths: ['customer.phone'] } });
    const payload = logPayload();

    await redactForStorage(33, 'int-1', payload);

    expect(payload.originalPayload.customer.phone).toBe(PHONE);
  });

  it('covers nested request.body and response.body of execution logs', async () => {
    uiConfigData.getUiConfigForEntity.mockResolvedValue({ redaction: { paths: ['customer.phone'] } });

    const { doc } = await redactForStorage(33, 'int-1', {
      request: { url: 'https://partner.example/x', body: { customer: { phone: PHONE } } },
      response: { statusCode: 200, body: { customer: { phone: PHONE } } },
    });

    expect(JSON.stringify(doc)).not.toContain(PHONE);
    expect(doc.request.url).toBe('https://partner.example/x');
  });
});

describe('an unreadable policy', () => {
  it('is logged and retried within seconds, not cached as empty for a minute', async () => {
    const realNow = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      uiConfigData.getUiConfigForEntity.mockRejectedValueOnce(new Error('mongo down'));
      await resolveOrgRedactionPolicy(33);
      expect(log).toHaveBeenCalledWith('warn', expect.stringContaining('Redaction policy could not be read'), expect.any(Object));

      uiConfigData.getUiConfigForEntity.mockResolvedValue({ redaction: { paths: ['customer.phone'] } });
      now += 6_000;
      const policy = await resolveOrgRedactionPolicy(33);

      expect(policy.paths).toEqual(['customer.phone']);
      expect(uiConfigData.getUiConfigForEntity).toHaveBeenCalledTimes(2);
    } finally {
      Date.now = realNow;
    }
  });
});

describe('replay of a redacted log', () => {
  it('is refused with a clear reason', () => {
    expect(() => assertReplayable({ redaction: { applied: true } })).toThrow(ReplayError);
    try {
      assertReplayable({ redaction: { applied: true } });
    } catch (error) {
      expect(error.status).toBe(409);
      expect(error.code).toBe('REPLAY_REDACTED');
    }
  });

  it('is allowed for an unredacted log', () => {
    expect(() => assertReplayable({ status: 'FAILED' })).not.toThrow();
    expect(() => assertReplayable({ redaction: null })).not.toThrow();
  });

  it('refuses a truncated request with REPLAY_TRUNCATED and HTTP 409', () => {
    try {
      assertReplayable({ requestPayload: { truncated: true, originalBytes: 5000000, sha256: 'a'.repeat(64) } });
      throw new Error('expected replay refusal');
    } catch (error) {
      expect(error.status).toBe(409);
      expect(error.code).toBe('REPLAY_TRUNCATED');
      expect(error.message).toMatch(/truncated request body/i);
    }
  });

  it('permits a truncated request when the original event payload was restored', () => {
    expect(() => assertReplayable({ requestPayload: { truncated: true, originalBytes: 5000000, sha256: 'a'.repeat(64) } }, { originalPayloadAvailable: true })).not.toThrow();
  });
});
