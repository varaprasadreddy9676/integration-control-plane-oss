import { describe, expect, it } from 'vitest';
import { normalizeBasePath, withBasePath } from '../utils/base-path';

describe('base-path-helper', () => {
  it('uses the site root by default', () => {
    expect(normalizeBasePath(undefined)).toBe('/');
    expect(withBasePath('/setup', '/')).toBe('/setup');
  });

  it('normalizes a sub-path with leading and trailing slashes', () => {
    expect(normalizeBasePath('integration-gateway')).toBe('/integration-gateway/');
    expect(normalizeBasePath('/integration-gateway')).toBe('/integration-gateway/');
    expect(withBasePath('/setup', '/integration-gateway')).toBe('/integration-gateway/setup');
  });
});
