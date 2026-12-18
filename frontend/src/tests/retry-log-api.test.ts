import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { retryLog } from '../services/api';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('retryLog', () => {
  const fetchMock = vi.fn();
  beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
  afterEach(() => vi.unstubAllGlobals());

  const sentHeaders = () => new Headers((fetchMock.mock.calls.at(-1)?.[1] as RequestInit).headers);

  it('sends an Idempotency-Key, and a fresh one for each call', async () => {
    fetchMock.mockImplementation(async () => json(200, { operationId: 'op_1', state: 'completed' }));
    await retryLog('log-1');
    const first = sentHeaders().get('Idempotency-Key');
    await retryLog('log-1');
    const second = sentHeaders().get('Idempotency-Key');
    expect(first).toBeTruthy();
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
  });

  it('uses the key it is given', async () => {
    fetchMock.mockImplementation(async () => json(200, { operationId: 'op_1', state: 'completed' }));
    await retryLog('log-1', { operationKey: 'click-7' });
    expect(sentHeaders().get('Idempotency-Key')).toBe('click-7');
  });

  it('returns a refusal as an answer instead of throwing', async () => {
    fetchMock.mockImplementation(async () =>
      json(409, { operationId: 'op_2', state: 'refused', code: 'DESTINATION_CHANGED', reason: 'Destination changed since this delivery: review before sending', error: 'x' })
    );
    await expect(retryLog('log-1')).resolves.toMatchObject({ state: 'refused', operationId: 'op_2' });
  });

  it('still throws for a real error', async () => {
    fetchMock.mockImplementation(async () => json(404, { error: 'Log not found', code: 'NOT_FOUND' }));
    await expect(retryLog('log-1')).rejects.toThrow('Log not found');
  });
});
