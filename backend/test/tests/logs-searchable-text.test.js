'use strict';

jest.mock('../../src/mongodb', () => ({ getDbSafe: jest.fn() }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));

const { buildSearchableText } = require('../../src/data/logs');

describe('delivery log search text', () => {
  it('finds a recipient nested in an array of tasks', () => {
    const text = buildSearchableText({ requestPayload: { task_body: [{ receiver_number: '919800000001', template: 'x' }] } });
    expect(text).toContain('919800000001');
  });

  it('keeps the top-level identity and profile fields', () => {
    const text = buildSearchableText({ requestPayload: { d: [{ identity: '919800000002', profileData: { Name: 'Test Person', MRN: 'MRN-1' } }] } });
    expect(text).toEqual(expect.stringContaining('919800000002'));
    expect(text).toEqual(expect.stringContaining('Test Person'));
    expect(text).toEqual(expect.stringContaining('MRN-1'));
  });

  it('does not index secrets or whole bodies', () => {
    const text = buildSearchableText({ requestPayload: { token: 'secret-token', apiKey: 'k', message: 'long body text', phone: '919800000003' } });
    expect(text).toBe('919800000003');
  });

  it('is bounded and survives cycles', () => {
    const payload = { phone: '1' };
    payload.self = payload;
    payload.list = Array.from({ length: 2000 }, (_, i) => ({ phone: `9198${String(i).padStart(8, '0')}` }));
    const text = buildSearchableText({ requestPayload: payload });
    expect(text.length).toBeLessThanOrEqual(4000);
  });
});
