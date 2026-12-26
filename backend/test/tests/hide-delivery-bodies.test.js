'use strict';

const { hideDeliveryBodies, refuseBodyExport, withoutBodies, shortError } = require('../../src/middleware/hide-delivery-bodies');

const SECRET = 'Patient Asha';
const delivery = {
  id: 'd1', status: 'FAILED', eventType: 'BILL_CREATED', responseStatus: 400, createdAt: new Date('2026-12-01T00:00:00Z'),
  payload: { name: SECRET }, originalPayload: { name: SECRET }, requestPayload: { name: SECRET }, transformedPayload: SECRET,
  responseBody: SECRET, searchableText: SECRET, subject: { name: SECRET }, dataFetched: [{ name: SECRET }],
  targetUrl: `https://sms.example/send?text=${SECRET}`,
  errorMessage: `HTTP 400: ${SECRET} not found`, error: { code: 'BAD', message: `Rejected {"name":"${SECRET}"}`, stack: SECRET },
  request: { method: 'POST', headers: { a: 'b' }, body: { name: SECRET } }, response: { statusCode: 400, body: SECRET },
  retryAttempts: [{ attemptNumber: 1, status: 'FAILED', responseBody: SECRET, requestPayload: { name: SECRET } }],
  metadata: { scriptLogs: [{ message: SECRET }] },
  attempts: [{ steps: [{ name: 'Send', durationMs: 9, logs: [{ message: SECRET }], kept: { a: SECRET }, result: { status: 'OK', data: { a: SECRET } }, calls: [{ url: 'https://x.example/a', requestBody: SECRET, responseBody: SECRET, statusCode: 400 }] }] }],
};

const answer = (user, body = { data: [delivery] }, statusCode = 200) => {
  const json = jest.fn();
  const res = { statusCode, json };
  hideDeliveryBodies({ user }, res, () => undefined);
  res.json(body);
  return json.mock.calls[0][0];
};

describe('what a delivery carried', () => {
  const previous = process.env.DEMO_VIEWER_EMAIL;
  afterEach(() => { if (previous === undefined) delete process.env.DEMO_VIEWER_EMAIL; else process.env.DEMO_VIEWER_EMAIL = previous; });

  it.each([
    ['a viewer', { role: 'VIEWER', email: 'v@example.com' }],
    ['a portal session', { role: 'INTEGRATION_EDITOR', isPortalSession: true }],
    ['an API key with the viewer role', { role: 'VIEWER', apiKeyId: 'k' }],
  ])('never reaches %s', (_who, user) => {
    const text = JSON.stringify(answer(user));
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text).data[0]).toMatchObject({
      id: 'd1', status: 'FAILED', responseStatus: 400, createdAt: '2026-12-01T00:00:00.000Z', targetUrl: 'https://sms.example/send',
      errorMessage: 'HTTP 400', error: { code: 'BAD', message: 'Rejected' }, response: { statusCode: 400 },
      attempts: [{ steps: [{ name: 'Send', durationMs: 9, result: { status: 'OK' }, calls: [{ statusCode: 400 }] }] }],
    });
  });

  it.each(['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN', 'INTEGRATION_EDITOR', 'ORG_USER'])('still reaches %s', (role) => {
    const body = { data: [delivery] };
    expect(answer({ role }, body)).toBe(body);
  });

  it('reaches the shared visitor of the public demo, and only them', () => {
    process.env.DEMO_VIEWER_EMAIL = 'demo@example.com';
    expect(JSON.stringify(answer({ role: 'VIEWER', email: 'Demo@example.com' }))).toContain(SECRET);
    expect(JSON.stringify(answer({ role: 'VIEWER', email: 'v@example.com' }))).not.toContain(SECRET);
    expect(JSON.stringify(answer({ role: 'VIEWER', email: 'demo@example.com', isPortalSession: true }))).not.toContain(SECRET);
    process.env.DEMO_VIEWER_EMAIL = '';
    expect(JSON.stringify(answer({ role: 'VIEWER', email: '' }))).not.toContain(SECRET);
  });

  it('leaves the stored document and error answers alone', () => {
    withoutBodies(delivery);
    expect(delivery.payload.name).toBe(SECRET);
    const refusal = { error: 'Log not found', code: 'NOT_FOUND' };
    expect(answer({ role: 'VIEWER' }, refusal, 404)).toBe(refusal);
  });

  it('keeps a list of deliveries that is called logs, without their bodies', () => {
    const list = answer({ role: 'VIEWER' }, { total: 1, logs: [delivery] });
    expect(list.logs).toHaveLength(1);
    expect(list.logs[0]).toMatchObject({ id: 'd1', status: 'FAILED' });
    expect(JSON.stringify(list)).not.toContain(SECRET);
  });

  it('refuses exports to them', () => {
    const next = jest.fn();
    refuseBodyExport({ user: { role: 'VIEWER' } }, {}, next);
    expect(next.mock.calls[0][0].message).toContain('cannot export');
    refuseBodyExport({ user: { role: 'ORG_ADMIN' } }, {}, next);
    expect(next.mock.calls[1]).toEqual([]);
  });

  it("keeps the gateway's own words of an error", () => {
    expect(shortError('Could not resolve partner.example: getaddrinfo ENOTFOUND')).toBe('Could not resolve partner.example: getaddrinfo ENOTFOUND');
    expect(shortError('Request timed out')).toBe('Request timed out');
  });
});
