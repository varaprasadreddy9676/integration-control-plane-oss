'use strict';

/**
 * Field-level redaction (src/stages/redaction.js).
 *
 * The policy decides which payload paths a delivery must never store. It is
 * merged from the organisation default and the integration's own list, applied
 * to every stage of the delivery, and it changes only what is recorded: the real
 * request is untouched (the recorder masks after the call).
 *
 * The last test is the contract: with a policy in place, no value it names can be
 * found in what gets stored — body, result, logs or the cURL the UI builds.
 */

const {
  normalizeRedactionPolicy,
  mergeRedactionPolicies,
  applyRedactionToStages,
  effectiveRedaction,
  resolveOrgRedactionPolicy,
  __resetRedactionCache,
  MAX_PATHS,
} = require('../../../src/stages/redaction');
const { createMasker } = require('../../../src/stages/mask');

jest.mock('../../../src/data/ui-config', () => ({ getUiConfigForEntity: jest.fn() }));

const uiConfigData = require('../../../src/data/ui-config');

const stage = (overrides = {}) => ({
  id: 'build',
  name: 'Build',
  hook: 'before_send',
  recording: { level: 'full', sensitivePaths: [], sensitiveKeys: [] },
  ...overrides,
});

describe('normalizeRedactionPolicy', () => {
  it('trims, de-duplicates and caps each list', () => {
    const many = Array.from({ length: MAX_PATHS + 10 }, (_value, index) => `field.${index}`);
    const policy = normalizeRedactionPolicy({ paths: ['  customer.phone ', 'customer.phone', '', 42, ...many], keys: ['ssn'] });
    expect(policy.paths[0]).toBe('customer.phone');
    expect(policy.paths.filter((path) => path === 'customer.phone')).toHaveLength(1);
    expect(policy.paths).toHaveLength(MAX_PATHS);
    expect(policy.keys).toEqual(['ssn']);
  });

  it('treats junk as an empty policy', () => {
    expect(normalizeRedactionPolicy(null)).toEqual({ paths: [], keys: [] });
    expect(normalizeRedactionPolicy('nope')).toEqual({ paths: [], keys: [] });
    expect(normalizeRedactionPolicy({ paths: 'nope', keys: [1, null] })).toEqual({ paths: [], keys: [] });
  });
});

describe('mergeRedactionPolicies', () => {
  it('adds later entries without dropping earlier ones', () => {
    const merged = mergeRedactionPolicies(
      { paths: ['a.b'], keys: ['phone'] },
      { paths: ['a.b', 'c.d'], keys: [] }
    );
    expect(merged.paths).toEqual(['a.b', 'c.d']);
    expect(merged.keys).toEqual(['phone']);
  });
});

describe('applyRedactionToStages', () => {
  it('applies the policy to every stage and keeps a stage\'s own declarations', () => {
    const stages = [
      stage({ id: 'one', recording: { level: 'full', sensitivePaths: ['own.path'], sensitiveKeys: ['own'] } }),
      stage({ id: 'two' }),
    ];
    const [one, two] = applyRedactionToStages(stages, { paths: ['customer.phone'], keys: ['ssn'] });

    expect(one.recording.sensitivePaths).toEqual(['own.path', 'customer.phone']);
    expect(one.recording.sensitiveKeys).toEqual(['own', 'ssn']);
    expect(two.recording.sensitivePaths).toEqual(['customer.phone']);
  });

  it('returns the stages unchanged for an empty policy', () => {
    const stages = [stage()];
    expect(applyRedactionToStages(stages, { paths: [], keys: [] })).toBe(stages);
    expect(applyRedactionToStages([], null)).toEqual([]);
  });
});

describe('effectiveRedaction', () => {
  beforeEach(() => {
    __resetRedactionCache();
    jest.clearAllMocks();
  });

  it('merges the organisation default with the integration policy', async () => {
    uiConfigData.getUiConfigForEntity.mockResolvedValue({ redaction: { paths: ['customer.phone'], keys: [] } });

    const policy = await effectiveRedaction(33, { redaction: { paths: ['customer.name'], keys: ['ssn'] } });

    expect(policy.paths).toEqual(['customer.phone', 'customer.name']);
    expect(policy.keys).toEqual(['ssn']);
  });

  it('caches the organisation default so a delivery does not wait on configuration', async () => {
    uiConfigData.getUiConfigForEntity.mockResolvedValue({ redaction: { paths: ['customer.phone'] } });

    await resolveOrgRedactionPolicy(33);
    await resolveOrgRedactionPolicy(33);

    expect(uiConfigData.getUiConfigForEntity).toHaveBeenCalledTimes(1);
  });

  it('falls back to the integration policy when the organisation config cannot be read', async () => {
    uiConfigData.getUiConfigForEntity.mockRejectedValue(new Error('mongo down'));

    const policy = await effectiveRedaction(33, { redaction: { paths: ['customer.name'] } });

    expect(policy.paths).toEqual(['customer.name']);
  });
});

describe('contract: a redacted path never reaches a recorded body, result, log or cURL', () => {
  const PHONE = '+447700900123';
  const NAME = 'Jane Doe';

  it('masks the declared paths everywhere the recorder stores', () => {
    const policy = mergeRedactionPolicies({ paths: ['customer.phone', 'customer.name'], keys: [] });
    const [recordedStage] = applyRedactionToStages([stage()], policy);
    const masker = createMasker({
      sensitivePaths: recordedStage.recording.sensitivePaths,
      sensitiveKeys: recordedStage.recording.sensitiveKeys,
    });

    // What a step would have produced before masking.
    const requestBody = { customer: { phone: PHONE, name: NAME }, note: `call ${PHONE}` };
    const result = { status: 'OK', data: { phone: PHONE } };
    const logs = [{ level: 'info', at: '2026-11-27T10:00:00.000Z', message: `sent to ${PHONE}` }];

    const record = masker.scrub({
      calls: [{ id: 1, method: 'POST', url: 'https://partner.example/send', requestBody: masker.maskJson(requestBody) }],
      logs,
      result: masker.maskJson(result),
    });

    const serialised = JSON.stringify(record);
    expect(serialised).not.toContain(PHONE);
    expect(serialised).not.toContain(NAME);
    expect(serialised).toContain('[REDACTED]');

    // The real request is unchanged: masking is for the record, not the send.
    expect(requestBody.customer.phone).toBe(PHONE);
  });

  it('still hides credentials with no policy at all', () => {
    const masker = createMasker({});
    const record = masker.scrub({
      calls: [
        {
          id: 1,
          method: 'POST',
          url: 'https://partner.example/send?api_key=super-secret-value',
          requestHeaders: masker.maskHeaders({ authorization: 'Bearer abc123def' }),
          requestBody: masker.maskJson({ password: 'hunter2' }),
        },
      ],
      logs: [{ level: 'info', message: 'token abc123def' }],
    });

    const serialised = JSON.stringify(record);
    expect(serialised).not.toContain('super-secret-value');
    expect(serialised).not.toContain('abc123def');
    expect(serialised).not.toContain('hunter2');
    expect(serialised).toContain('[REDACTED]');
  });
});
