'use strict';

const { redactSecrets } = require('../../src/utils/secret-redaction');
const { logDocumentToRow, attemptDocumentToRow } = require('../../src/log-store/mapping');

describe('stored log secret redaction', () => {
  it.each(['authorization', 'proxy-authorization', 'x-api-key', 'api-key', 'apikey', 'x-auth-token', 'cookie', 'set-cookie'])('masks %s headers without retaining a secret fingerprint', (header) => {
    const result = redactSecrets({ request: { headers: { [header]: 'secret-value' } } });
    expect(JSON.stringify(result)).not.toContain('secret-value');
    expect(JSON.stringify(result)).toContain('[REDACTED]');
    expect(redactSecrets({ request: { headers: { [header]: 'secret-value' } } })).toEqual(result);
  });

  it.each(['token', 'key', 'secret', 'signature', 'apikey', 'access_token', 'password'])('masks %s query values', (name) => {
    const result = redactSecrets({ targetUrl: `https://example.test/?${name}=secret-value` });
    expect(result.targetUrl).not.toContain('secret-value');
    expect(redactSecrets(result)).toEqual(result);
  });

  it('masks configured auth headers and exact credentials echoed in response and errors', () => {
    const result = redactSecrets({
      request: { headers: { 'X-Custom-Auth': 'custom-secret' } },
      responseBody: 'echo custom-secret',
      response: { body: { token: 'custom-secret' } },
      errorMessage: 'failed with custom-secret',
    }, { authHeaders: ['X-Custom-Auth'], credentialValues: ['custom-secret'] });
    expect(JSON.stringify(result)).not.toContain('custom-secret');
    expect(result.responseBody).toContain('[REDACTED:credential]');
    expect(result.response.body.token).toBe('[REDACTED]');
  });

  it('redacts sensitive headers inside JSON-encoded response bodies before storage', () => {
    const responseBody = JSON.stringify({ headers: { 'x-api-key': 'echoed-secret' }, body: { ok: true } });
    const result = redactSecrets({ responseBody });

    expect(result.responseBody).not.toContain('echoed-secret');
    expect(JSON.parse(result.responseBody).headers['x-api-key']).toBe('[REDACTED]');
  });

  it('redacts short known credentials without treating empty credentials as a match-all', () => {
    const result = redactSecrets({
      request: { headers: { 'x-custom-auth': 'ab' } },
      responseBody: 'echo ab',
      errorMessage: 'empty=',
    }, { authHeaders: ['x-custom-auth'], credentialValues: ['ab', ''] });
    expect(result.responseBody).toBe('echo [REDACTED:credential]');
    expect(result.errorMessage).toBe('empty=');
  });

  it('collects credentials from relative request URLs so echoed values are scrubbed too', () => {
    const result = redactSecrets({ request: { url: '/callback?token=relative-secret' }, responseBody: 'relative-secret' });
    expect(result.request.url).not.toContain('relative-secret');
    expect(result.responseBody).toBe('[REDACTED:credential]');
  });

  it('masks credential-like headers and response headers, URL secrets in errors, and encoded JSON credentials', () => {
    const result = redactSecrets({
      responseHeaders: { 'x-client-secret': 'header-secret' },
      errorMessage: 'request failed https://user:pass@api.test/x?refresh_token=refresh-secret',
      responseBody: '{"password":"json-secret"}',
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toMatch(/header-secret|pass@|refresh-secret|json-secret/);
  });

  it('does not globally scrub one-character credential values or leave partial credential echoes', () => {
    const result = redactSecrets({ otp: '1', message: '101 accepted', bearer: 'Bearer abc', token: 'abc_real_secret_tail' });
    expect(result.message).toBe('101 accepted');
    expect(result.token).toBe('[REDACTED]');
    expect(result.token).not.toContain('_real_secret_tail');
    expect(redactSecrets({ headers: { 'x-auth': 'ok' }, message: 'okay' })).toEqual({ headers: { 'x-auth': '[REDACTED]' }, message: 'okay' });
  });

  it('does not expose a brute-forceable four-hex credential fingerprint', () => {
    const result = redactSecrets({ token: '123456' }).token;
    expect(result).not.toMatch(/fingerprint:[a-f0-9]{4}\]/);
  });

  it('keeps ClickHouse request and response columns secret free', () => {
    const row = logDocumentToRow({ id: 'delivery-1', request: { headers: { authorization: 'Bearer secret-value' } }, response: { body: 'secret-value' } });
    expect(JSON.stringify(row)).not.toContain('secret-value');
    const attempt = attemptDocumentToRow({ deliveryLogId: 'delivery-1', orgId: 1, request: { headers: { authorization: 'Bearer secret-value' } } });
    expect(JSON.stringify(attempt)).not.toContain('secret-value');
  });
});
