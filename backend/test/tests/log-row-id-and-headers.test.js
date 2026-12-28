'use strict';

const { redactSecrets } = require('../../src/utils/secret-redaction');

describe('ordinary headers in logs', () => {
  it('stay readable even when typed among the sign-in headers, while the key stays hidden', () => {
    const out = redactSecrets(
      { requestHeaders: { Authorization: 'Api-Key abcdef123456', 'Content-Type': 'application/json', 'X-Partner': 'zzz999888' } },
      { authHeaders: ['Authorization', 'Content-Type', 'X-Partner'] },
    );
    expect(out.requestHeaders['Content-Type']).toBe('application/json');
    expect(out.requestHeaders.Authorization).toMatch(/REDACTED/);
    expect(out.requestHeaders['X-Partner']).toMatch(/REDACTED/);
  });
});
