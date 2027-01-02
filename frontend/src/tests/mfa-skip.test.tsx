import { describe, it, expect, vi } from 'vitest';
import { skipMfaSetup } from '../services/api';

describe('declining two-step sign-in', () => {
  it('sends only the sign-in challenge, with no session', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ accessToken: 't', user: {} }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    await skipMfaSetup('challenge-1');

    const [url, options] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/\/auth\/mfa\/skip$/);
    expect(JSON.parse(options.body)).toEqual({ mfaToken: 'challenge-1' });
    expect(options.headers.Authorization).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
