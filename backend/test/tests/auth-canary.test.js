'use strict';

/**
 * The auth canary (src/services/auth-canary.js).
 *
 * A cheap HEAD through the ordinary recorder: the credential is applied to the
 * target's origin, the record masks it, and the answer is reduced to one word.
 * The fake client here stands in for the partner, so the classifications and the
 * masking are provable without a network.
 */

const { probeIntegration, classifyProbe, MESSAGES } = require('../../src/services/auth-canary');

const integration = {
  id: 'int-1',
  targetUrl: 'https://partner.example.test/hooks/appointments',
  outgoingAuthType: 'API_KEY',
  outgoingAuthConfig: { headerName: 'X-API-Key', apiKey: 'super-secret-key' },
};

const respond = (status, body = '{}') => async () => ({
  status,
  headers: { 'content-type': 'application/json' },
  body,
  durationMs: 12,
  redirects: [],
  finalUrl: undefined,
  bodyTruncated: false,
});

describe('classifyProbe', () => {
  it.each([
    [200, 'ok'],
    [202, 'ok'],
    [302, 'ok'],
    [401, 'credential-refused'],
    [403, 'credential-refused'],
    [400, 'reachable'],
    [404, 'reachable'],
    [405, 'reachable'],
    [429, 'reachable'],
    [500, 'partner-error'],
    [503, 'partner-error'],
  ])('reads HTTP %s as %s', (status, expected) => {
    expect(classifyProbe({ statusCode: status })).toBe(expected);
  });

  it('reads no answer as unreachable', () => {
    expect(classifyProbe({ error: new Error('ECONNREFUSED') })).toBe('unreachable');
    expect(classifyProbe({})).toBe('unreachable');
  });
});

describe('probeIntegration', () => {
  it('asks HEAD, sends no body, and applies the credential', async () => {
    let seen = null;
    const request = async (call) => {
      seen = call;
      return { status: 200, headers: {}, body: '', durationMs: 5, redirects: [], bodyTruncated: false };
    };

    const result = await probeIntegration({ orgId: 33, integration, request });

    expect(result.outcome).toBe('ok');
    expect(seen.method).toBe('HEAD');
    expect(seen.body).toBeUndefined();
    // The client adds the credential only for the approved origin (see
    // stages/http/client.js); the recorder hands it over for that purpose.
    expect(seen.credential.headers['X-API-Key']).toBe('super-secret-key');
    expect(seen.credential.origins).toEqual(['https://partner.example.test']);
    expect(seen.url).toBe(integration.targetUrl);
  });

  it('never keeps the credential in the record', async () => {
    const result = await probeIntegration({ orgId: 33, integration, request: respond(401) });

    expect(result.outcome).toBe('credential-refused');
    const serialised = JSON.stringify(result.record);
    expect(serialised).not.toContain('super-secret-key');
    expect(serialised).toContain('[REDACTED]');
    expect(result.record.calls).toHaveLength(1);
    expect(result.record.calls[0]).toMatchObject({ method: 'HEAD', statusCode: 401 });
  });

  it('reports a partner failure as partner-error, not a credential problem', async () => {
    const result = await probeIntegration({ orgId: 33, integration, request: respond(503) });

    expect(result.outcome).toBe('partner-error');
    expect(result.message).toBe(MESSAGES['partner-error']);
  });

  it('reports a network failure as unreachable and keeps the error', async () => {
    const request = async () => {
      const error = new Error('connect ECONNREFUSED');
      error.code = 'NETWORK';
      throw error;
    };

    const result = await probeIntegration({ orgId: 33, integration, request });

    expect(result.outcome).toBe('unreachable');
    expect(result.record.error).toMatch(/ECONNREFUSED/);
  });

  it('refuses to probe an integration with no target', async () => {
    const result = await probeIntegration({ orgId: 33, integration: { ...integration, targetUrl: '' }, request: respond(200) });

    expect(result).toMatchObject({ outcome: 'unreachable', record: null });
    expect(result.message).toMatch(/no target URL/);
  });

  it('applies the integration redaction policy to what it records', async () => {
    const request = async (call) => ({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ phone: '+447700900123' }),
      durationMs: 5,
      redirects: [],
      bodyTruncated: false,
    });

    const result = await probeIntegration({
      orgId: 33,
      integration,
      request,
      redaction: { paths: ['phone'] },
    });

    expect(JSON.stringify(result.record)).not.toContain('+447700900123');
    expect(JSON.stringify(result.record)).toContain('[REDACTED]');
  });
});

describe('a credential that cannot be built', () => {
  it('is reported as credential-unusable, not thrown as a server error', async () => {
    let probe;
    jest.isolateModules(() => {
      jest.doMock('../../src/processor/auth-helper', () => ({
        buildAuthHeaders: jest.fn().mockRejectedValue(new Error('Invalid JSON in tokenRequestBody secret=abc123')),
      }));
      ({ probeIntegration: probe } = require('../../src/services/auth-canary'));
    });
    const request = jest.fn();

    const result = await probe({ orgId: 33, integration, request });

    expect(result.outcome).toBe('credential-unusable');
    expect(request).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('abc123');
    jest.dontMock('../../src/processor/auth-helper');
  });
});

describe('messages', () => {
  it('never claim more than the answer proves', () => {
    expect(MESSAGES.ok).toMatch(/only if this address requires one/);
    expect(MESSAGES.reachable).toMatch(/does not confirm the credential either way/);
  });
});
