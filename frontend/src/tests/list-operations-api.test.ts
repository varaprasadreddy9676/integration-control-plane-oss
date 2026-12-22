import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { listOperations } from '../services/api';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// The shell reads the running count on every page; a partial answer must never crash the console.
describe('listOperations', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('always returns both lists, even when the answer has neither', async () => {
    fetchMock.mockImplementation(async () => json(200, {}));
    const result = await listOperations();
    expect(result.running).toEqual([]);
    expect(result.recent).toEqual([]);
  });

  it('keeps the lists the server sent', async () => {
    const running = [{ id: 'op_1', kind: 'export', state: 'running' }];
    fetchMock.mockImplementation(async () => json(200, { running, recent: [], asOf: '2026-12-22T10:00:00.000Z' }));
    const result = await listOperations();
    expect(result.running).toEqual(running);
    expect(result.asOf).toBe('2026-12-22T10:00:00.000Z');
  });
});
