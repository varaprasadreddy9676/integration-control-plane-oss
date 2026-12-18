'use strict';

// Characterisation (issue #14): stages/verified-replay.js verifyingStage(integration, actionIndex)
// (~line 30) picks the provider check by position. KNOWN BUG: #16.

const { verifyingStage } = require('../../src/stages/verified-replay');

const check = (name) => ({
  id: `check-${name}`,
  name,
  hook: 'after_delivery',
  enabled: true,
  verification: { resendWhen: ['not_found'] },
});

const partnerA = { id: 'dest-a', name: 'Partner A', stages: [check('A')] };
const partnerB = { id: 'dest-b', name: 'Partner B', stages: [check('B')] };

describe('characterisation: verified replay picks the check by position', () => {
  it('current: index 0 uses the check of whichever destination is first right now', () => {
    expect(verifyingStage({ actions: [partnerA, partnerB] }, 0).id).toBe('check-A');
    expect(verifyingStage({ actions: [partnerB, partnerA] }, 0).id).toBe('check-B');
  });

  // KNOWN BUG: #16. A delivery logged for Partner A must be verified with Partner A's check
  // even after Partner B is moved to the front.
  test.failing('should keep using Partner A check after a reorder', () => {
    const reordered = { actions: [partnerB, partnerA] };
    // The log recorded the destination id 'dest-a'; the lookup should honour it. Today the only
    // input is the position, so the lookup cannot tell the two apart.
    expect(verifyingStage(reordered, 0).id).toBe('check-A');
  });
});
