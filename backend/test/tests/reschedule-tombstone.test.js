'use strict';

const { applyRescheduleTombstone } = require('../../src/data/scheduled-integrations');

describe('reschedule tombstones', () => {
  it('applies an org scoped pending reschedule when the original reminder is later created', async () => {
    const result = applyRescheduleTombstone('2026-11-30T10:00:00Z', { action: 'RESCHEDULE_PENDING', rescheduledFor: '2026-12-01T10:00:00Z' });
    expect(result.toISOString()).toBe('2026-12-01T10:00:00.000Z');
  });
});
