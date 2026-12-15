'use strict';

const target = require('../../src/services/self-check-target');

describe('self-check destination', () => {
  it('answers the gateway itself (secret header) in-process', async () => {
    const res = await target.handleSelfCheckRequest({ url: target.URL_ECHO, headers: { [target.HEADER]: target.token }, method: 'POST' });
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true, selfCheck: true });
  });

  it('refuses anyone without the secret, so it cannot fake a delivery', async () => {
    expect((await target.handleSelfCheckRequest({ url: target.URL_ECHO, headers: {}, method: 'POST' })).status).toBe(403);
    expect((await target.handleSelfCheckRequest({ url: target.URL_ECHO, headers: { [target.HEADER]: 'x'.repeat(48) }, method: 'POST' })).status).toBe(403);
  });

  it('ignores every other address', async () => {
    expect(await target.handleSelfCheckRequest({ url: 'https://example.com/echo', headers: {} })).toBeNull();
    expect(await target.handleSelfCheckRequest({ url: 'http://self-check.invalid/other', headers: {} })).toBeNull();
  });
});
