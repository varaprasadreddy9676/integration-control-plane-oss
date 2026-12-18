'use strict';

// Issue #16: stages/verified-replay.js picks the provider check of the destination the delivery
// was for (by its permanent id), not of whatever sits at the same position now.

const mockLogDoc = { _id: 'log-1', status: 'FAILED', orgId: 1, integrationConfigId: 'cfg-1', actionIndex: 0 };
jest.mock('../../src/mongodb', () => ({
  toObjectId: (v) => v,
  getDbSafe: async () => ({ collection: () => ({ findOne: async () => mockLogDoc }) }),
}));

const { verifyingStage, checkAndReplay } = require('../../src/stages/verified-replay');

const check = (name) => ({
  id: `check-${name}`,
  name,
  hook: 'after_delivery',
  enabled: true,
  verification: { resendWhen: ['not_found'] },
});

const partnerA = { id: 'act_aaaaaaaaaaaa', name: 'Partner A', targetUrl: 'https://a.partner.example.test', stages: [check('A')] };
const partnerB = { id: 'act_bbbbbbbbbbbb', name: 'Partner B', targetUrl: 'https://b.partner.example.test', stages: [check('B')] };

describe('verification stage per destination', () => {
  it('uses the check of the destination in the record, even after a reorder', () => {
    const record = { actionId: partnerA.id, actionIndex: 0 };
    expect(verifyingStage({ actions: [partnerA, partnerB] }, record).id).toBe('check-A');
    expect(verifyingStage({ actions: [partnerB, partnerA] }, record).id).toBe('check-A');
  });

  it('uses the check of the other destination for the other record', () => {
    expect(verifyingStage({ actions: [partnerB, partnerA] }, { actionId: partnerB.id, actionIndex: 1 }).id).toBe('check-B');
  });

  it('finds no check when the destination was removed (nothing at its old position stands in)', () => {
    expect(verifyingStage({ actions: [partnerB] }, { actionId: partnerA.id, actionIndex: 0 })).toBeNull();
  });

  it('finds no check for an old record with two destinations and no id', () => {
    expect(verifyingStage({ actions: [partnerA, partnerB] }, { actionIndex: 0 })).toBeNull();
  });

  it('uses the only destination for an old record', () => {
    expect(verifyingStage({ actions: [partnerB] }, { actionIndex: 5 }).id).toBe('check-B');
  });
});

describe('check-and-replay with an unidentifiable destination', () => {
  it('refuses before checking or sending, with the reason', async () => {
    const replay = jest.fn();
    const audit = jest.fn();
    const deps = { loadIntegration: async () => ({ id: 'cfg-1', actions: [partnerA, partnerB] }), executeDeps: {}, audit, replay };
    await expect(checkAndReplay(1, 'log-1', { reason: 'partner asked' }, deps)).rejects.toMatchObject({
      status: 409,
      code: 'DESTINATION_CHANGED',
      message: 'Destination changed since this delivery: review before sending',
    });
    expect(replay).not.toHaveBeenCalled();
  });
});

describe('check-and-replay asks the one replay policy first (issue #18)', () => {
  const integration = { id: 'cfg-1', actions: [partnerA] };
  const baseDeps = (eligibility) => ({
    loadIntegration: jest.fn(async () => integration),
    executeDeps: {},
    audit: jest.fn(),
    replay: jest.fn(),
    eligibility,
  });

  it('a blocked delivery stops before the partner is asked and before anything is sent', async () => {
    const blocked = Object.assign(new Error('The partner already accepted this delivery'), { code: 'REPLAY_BLOCKED', status: 409 });
    const deps = baseDeps(jest.fn().mockRejectedValue(blocked));
    await expect(checkAndReplay(1, 'log-1', { reason: 'again' }, deps)).rejects.toBe(blocked);
    expect(deps.eligibility).toHaveBeenCalledWith(expect.objectContaining({ _id: 'log-1' }), integration);
    expect(deps.replay).not.toHaveBeenCalled();
    expect(deps.audit).not.toHaveBeenCalled();
  });
});
