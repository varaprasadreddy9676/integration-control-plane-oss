'use strict';

// Issue #18: one policy decides whether a delivery may be sent again. Table-driven, server side.

const { replayEligibility, assertReplayAllowed } = require('../../src/processor/replay-eligibility');

const admin = { id: 'u1', role: 'ORG_ADMIN' };
const viewer = { id: 'u2', role: 'VIEWER' };

const action = { id: 'act_aaaaaaaaaaaa', name: 'Partner A', targetUrl: 'https://a.partner.example.test/hook' };
const integration = (extra = {}) => ({ id: 'int-1', isActive: true, updatedAt: new Date('2026-03-01T10:00:00Z'), actions: [action], ...extra });
const failedLog = (extra = {}) => ({
  _id: 'log-1', status: 'FAILED', integrationConfigId: 'int-1', actionId: action.id, eventId: 'evt-1',
  targetUrl: action.targetUrl, originalPayload: { orderId: 'ORD-1' }, ...extra,
});
const deps = (extra = {}) => ({
  loadIntegration: async () => integration(),
  findAccepted: async () => null,
  verification: async () => null,
  sendingPaused: () => false,
  ...extra,
});

const check = (record, { user = admin, integ, opts = {}, d = {} } = {}) =>
  replayEligibility(1, record, user, { ...opts, deps: deps({ ...(integ ? { loadIntegration: async () => integ } : {}), ...d }) });

describe('replayEligibility: a delivery that is fine to send again', () => {
  it('is safe, eligible, with no reasons', async () => {
    const result = await check(failedLog());
    expect(result).toMatchObject({ eligible: true, verdict: 'safe', reasons: [], requires: [] });
  });
  it('describes the destination and revision it would use', async () => {
    const result = await check(failedLog());
    expect(result.current).toEqual({ destination: { id: action.id, name: 'Partner A' }, target: 'a.partner.example.test', revision: '2026-03-01T10:00:00.000Z' });
  });
  it('an abandoned delivery is also fine', async () => {
    expect((await check(failedLog({ status: 'ABANDONED' }))).verdict).toBe('safe');
  });
});

describe('replayEligibility: blocked', () => {
  const blocked = [
    ['already accepted by the partner (this record)', () => failedLog({ status: 'SUCCESS' }), {}, 'ALREADY_ACCEPTED'],
    ['already accepted by the partner (a later delivery of the same event)', () => failedLog(), { d: { findAccepted: async () => ({ _id: 'log-2' }) } }, 'ALREADY_ACCEPTED'],
    ['verification says the provider has it', () => failedLog(), { d: { verification: async () => ({ status: 'DELIVERED', safeToResend: false }) } }, 'PROVIDER_HAS_IT'],
    ['destination was removed', () => failedLog({ actionId: 'act_zzzzzzzzzzzz', targetUrl: 'https://gone.example.test/x' }), {}, 'DESTINATION_CHANGED'],
    ['destination cannot be identified (old record, position only, several destinations)', () => failedLog({ actionId: undefined, actionIndex: 1, targetUrl: undefined }), { integ: integration({ actions: [action, { ...action, id: 'act_bbbbbbbbbbbb', name: 'Partner B' }] }) }, 'DESTINATION_CHANGED'],
    ['already parked for review', () => failedLog({ destinationReview: { required: true, reason: 'x' } }), {}, 'DESTINATION_CHANGED'],
    ['payload redacted', () => failedLog({ redaction: { applied: true } }), {}, 'PAYLOAD_REDACTED'],
    ['payload holds a redacted value', () => failedLog({ originalPayload: { token: '[REDACTED]' } }), {}, 'PAYLOAD_REDACTED'],
    ['payload missing', () => failedLog({ originalPayload: undefined, requestPayload: undefined }), {}, 'PAYLOAD_MISSING'],
    ['integration gone', () => failedLog(), { d: { loadIntegration: async () => null } }, 'INTEGRATION_UNAVAILABLE'],
    ['integration paused', () => failedLog(), { integ: integration({ isActive: false }) }, 'INTEGRATION_PAUSED'],
    ['integration held', () => failedLog(), { integ: integration({ holdPaused: true }) }, 'INTEGRATION_HELD'],
    ['sending paused for the whole system', () => failedLog(), { d: { sendingPaused: () => true } }, 'SENDING_PAUSED'],
    ['the person may not replay', () => failedLog(), { user: viewer }, 'NO_PERMISSION'],
    ['the delivery is still being retried', () => failedLog({ status: 'RETRYING' }), {}, 'NOT_REPLAYABLE'],
  ];

  it.each(blocked)('%s', async (_name, record, options, code) => {
    const result = await check(record(), options);
    expect(result).toMatchObject({ eligible: false, verdict: 'blocked' });
    expect(result.reasonCodes).toContain(code);
    expect(result.reasons.length).toBe(result.reasonCodes.length);
    result.reasons.forEach((reason) => expect(reason).toEqual(expect.any(String)));
  });

  it('keeps every reason when several apply, so the person sees all of them', async () => {
    const result = await check(failedLog({ redaction: { applied: true } }), { integ: integration({ isActive: false }) });
    expect(result.reasonCodes).toEqual(expect.arrayContaining(['PAYLOAD_REDACTED', 'INTEGRATION_PAUSED']));
  });
});

describe('replayEligibility: check first', () => {
  it('an unknown outcome needs the partner checked before anything is sent', async () => {
    const result = await check(failedLog({ outcomeUnknown: { at: new Date(), reason: 'Check partner status' } }));
    expect(result).toMatchObject({ eligible: true, verdict: 'check_first', requires: ['partner_check'] });
    expect(result.reasonCodes).toContain('OUTCOME_UNKNOWN');
  });

  it('a changed target needs the person to confirm it, and shows the original and the current', async () => {
    const result = await check(failedLog({ targetUrl: 'https://old.partner.example.test/hook', integrationRevision: '2026-01-01T00:00:00.000Z' }));
    expect(result).toMatchObject({ eligible: true, verdict: 'check_first', requires: ['confirm_changed_target'] });
    expect(result.reasonCodes).toContain('TARGET_CHANGED');
    expect(result.original).toMatchObject({ target: 'old.partner.example.test', revision: '2026-01-01T00:00:00.000Z' });
    expect(result.current).toMatchObject({ target: 'a.partner.example.test', revision: '2026-03-01T10:00:00.000Z' });
  });

  it('both together need both', async () => {
    const result = await check(failedLog({ outcomeUnknown: { at: new Date() }, targetUrl: 'https://old.partner.example.test/hook' }));
    expect(result.requires.sort()).toEqual(['confirm_changed_target', 'partner_check']);
  });

  it('blocked wins over check first', async () => {
    const result = await check(failedLog({ outcomeUnknown: { at: new Date() }, redaction: { applied: true } }));
    expect(result.verdict).toBe('blocked');
  });

  it('no verification set up is not a reason by itself', async () => {
    expect((await check(failedLog())).verdict).toBe('safe');
  });
});

describe('an edited payload sent with the request', () => {
  it('stands in for a missing or redacted stored payload', async () => {
    const record = failedLog({ originalPayload: undefined, requestPayload: undefined, redaction: { applied: true } });
    const result = await check(record, { opts: { payload: { orderId: 'ORD-1' } } });
    expect(result.verdict).toBe('safe');
  });
  it('is itself checked for redacted values', async () => {
    const result = await check(failedLog(), { opts: { payload: { token: '[REDACTED]' } } });
    expect(result.reasonCodes).toContain('PAYLOAD_REDACTED');
  });
});

describe('dead letters', () => {
  const dlq = (extra = {}) => ({ dlqId: 'dlq_1', status: 'pending', direction: 'OUTBOUND', integrationConfigId: 'int-1', actionId: action.id, payload: { orderId: 'ORD-1' }, ...extra });

  it('a pending entry is eligible', async () => {
    expect((await check(dlq(), { opts: { permission: 'dlq:retry' } })).verdict).toBe('safe');
  });
  it('a resolved entry was already delivered', async () => {
    const result = await check(dlq({ status: 'resolved' }), { opts: { permission: 'dlq:retry' } });
    expect(result.reasonCodes).toContain('ALREADY_ACCEPTED');
  });
  it('an entry parked because its destination changed stays blocked', async () => {
    const result = await check(dlq({ status: 'abandoned', destinationReview: { required: true, reason: 'x' } }), { opts: { permission: 'dlq:retry' } });
    expect(result.reasonCodes).toContain('DESTINATION_CHANGED');
  });
  it('a redacted payload is blocked', async () => {
    const result = await check(dlq({ payload: { a: '[REDACTED]' } }), { opts: { permission: 'dlq:retry' } });
    expect(result.reasonCodes).toContain('PAYLOAD_REDACTED');
  });
  it('permission is the one the entry point needs', async () => {
    const result = await check(dlq(), { user: { id: 'u3', role: 'VIEWER' }, opts: { permission: 'dlq:retry' } });
    expect(result.reasonCodes).toContain('NO_PERMISSION');
  });
});

describe('assertReplayAllowed: the server re-checks at execution', () => {
  it('lets a safe delivery through', async () => {
    await expect(assertReplayAllowed(1, failedLog(), admin, { deps: deps() })).resolves.toMatchObject({ verdict: 'safe' });
  });
  it('refuses a blocked delivery with the reasons and code REPLAY_BLOCKED (409)', async () => {
    await expect(assertReplayAllowed(1, failedLog({ status: 'SUCCESS' }), admin, { deps: deps() })).rejects.toMatchObject({
      status: 409, code: 'REPLAY_BLOCKED', reasons: [expect.any(String)],
    });
  });
  it('refuses check_first until what it requires is done', async () => {
    const record = failedLog({ outcomeUnknown: { at: new Date() } });
    await expect(assertReplayAllowed(1, record, admin, { deps: deps() })).rejects.toMatchObject({ code: 'REPLAY_NEEDS_CHECK', requires: ['partner_check'] });
    await expect(assertReplayAllowed(1, record, admin, { deps: deps(), satisfied: ['partner_check'] })).resolves.toMatchObject({ verdict: 'check_first' });
  });
  it('a changed target needs the confirmation', async () => {
    const record = failedLog({ targetUrl: 'https://old.partner.example.test/hook' });
    await expect(assertReplayAllowed(1, record, admin, { deps: deps() })).rejects.toMatchObject({ code: 'REPLAY_NEEDS_CHECK', requires: ['confirm_changed_target'] });
    await expect(assertReplayAllowed(1, record, admin, { deps: deps(), satisfied: ['confirm_changed_target'] })).resolves.toBeTruthy();
  });
});
