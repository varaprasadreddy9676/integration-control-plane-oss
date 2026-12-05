import { afterEach, describe, expect, it, vi } from 'vitest';
import { getTenantInfo } from '../services/api';
import { retryTenantLoad } from '../utils/tenant-error';

// The workspace load gates the whole console. A busy or failing gateway used to keep people on the loading
// screen for ~15 seconds (4 attempts with growing waits, then the whole thing once more) before saying anything.
describe('workspace load gives up quickly when the gateway answers with an error', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('tries the tenant call at most twice on 429', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const started = Date.now();
    await expect(getTenantInfo()).rejects.toMatchObject({ statusCode: 429 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('does not repeat the whole load when the gateway answered, but does once when it could not be reached', () => {
    expect(retryTenantLoad(0, Object.assign(new Error('busy'), { statusCode: 429 }))).toBe(false);
    expect(retryTenantLoad(0, Object.assign(new Error('boom'), { statusCode: 500 }))).toBe(false);
    expect(retryTenantLoad(0, new TypeError('Failed to fetch'))).toBe(true);
    expect(retryTenantLoad(1, new TypeError('Failed to fetch'))).toBe(false);
  });
});
