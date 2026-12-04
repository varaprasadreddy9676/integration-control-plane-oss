'use strict';

const { mapLogFromMongo, mapIntegrationFromMongo } = require('../../src/data/helpers');

describe('data helpers', () => {
  it('does not expose finishedAt as deliveredAt for failed logs', () => {
    const mapped = mapLogFromMongo({
      _id: { toString: () => 'log-1' },
      status: 'FAILED',
      createdAt: new Date('2026-03-11T10:00:00.000Z'),
      finishedAt: new Date('2026-03-11T10:01:00.000Z'),
      deliveredAt: null,
      request: {},
      response: {},
    });

    expect(mapped.deliveredAt).toBeUndefined();
    expect(mapped.finishedAt).toBe('2026-03-11T10:01:00.000Z');
  });

  it('preserves backend-only integration version and hold controls in the runtime mapping', () => {
    const mapped = mapIntegrationFromMongo({ _id: { toString: () => 'integration-1' }, orgId: 1, name: 'I', isActive: true, versionMode: 'latest', holdPaused: true });
    expect(mapped).toMatchObject({ versionMode: 'latest', holdPaused: true });
    expect(mapIntegrationFromMongo({ _id: { toString: () => 'integration-2' }, orgId: 1, name: 'Old', isActive: true })).toMatchObject({ versionMode: null, holdPaused: false });
  });

  it("keeps the integration's own wait between destinations (it was dropped, so the organization default always applied)", () => {
    expect(mapIntegrationFromMongo({ _id: 'a', name: 'x', actionDelayMs: 3000 }).actionDelayMs).toBe(3000);
    expect(mapIntegrationFromMongo({ _id: 'a', name: 'x', actionDelayMs: 0 }).actionDelayMs).toBe(0);
    expect(mapIntegrationFromMongo({ _id: 'a', name: 'x' }).actionDelayMs).toBeNull();
  });
});
