import { afterEach, describe, expect, it, vi } from 'vitest';

describe('activity tracker unload flush', () => {
  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('sends unload batches with bearer auth using fetch keepalive', async () => {
    vi.stubEnv('VITE_API_BASE_URL', '/api/v1');
    vi.resetModules();
    const { ActivityTrackerService } = await import('../services/activity-tracker');
    localStorage.setItem('integration_gateway_token', 'scenario-token');
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    const beaconMock = vi.fn().mockReturnValue(true);
    Object.defineProperty(navigator, 'sendBeacon', { configurable: true, value: beaconMock });
    const tracker = new ActivityTrackerService();

    try {
      tracker.track({ event: 'page_view', page: '/logs' } as never);
      await tracker.flush(true);
    } finally {
      tracker.disable();
    }

    expect(beaconMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, options] = fetchMock.mock.calls[0];
    expect(String(url)).toContain('/admin/audit/activities/batch');
    expect(options).toMatchObject({
      method: 'POST',
      keepalive: true,
      headers: {
        Authorization: 'Bearer scenario-token',
        'Content-Type': 'application/json',
      },
    });
  });
});
