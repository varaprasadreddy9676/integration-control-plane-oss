import { describe, expect, it } from 'vitest';
import { isRetryable } from '../services/api';

describe('request retry policy', () => {
  it('repeats reads after a server error', () => {
    expect(isRetryable(new Error('x'), 500, 'GET')).toBe(true);
    expect(isRetryable(new Error('x'), 503)).toBe(true);
  });

  it('never repeats a create, save, test or delete after a server error: it may already have happened', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post']) {
      expect(isRetryable(new Error('x'), 500, method)).toBe(false);
      expect(isRetryable(new Error('x'), 502, method)).toBe(false);
    }
  });

  it('repeats any request the server refused as rate limited', () => {
    expect(isRetryable(new Error('x'), 429, 'POST')).toBe(true);
  });

  it('does not repeat a client error', () => {
    expect(isRetryable(new Error('x'), 400, 'GET')).toBe(false);
  });
});
