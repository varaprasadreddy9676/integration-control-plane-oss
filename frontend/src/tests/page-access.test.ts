import { describe, expect, it } from 'vitest';
import { canReadAddress } from '../utils/permissions';

describe('canReadAddress', () => {
  it('applies the rule of a list to the pages below it', () => {
    expect(canReadAddress('ORG_USER', '/templates/abc')).toBe(false);
    expect(canReadAddress('ORG_USER', '/lookups/stats')).toBe(false);
    expect(canReadAddress('ORG_USER', '/logs/abc')).toBe(true);
    expect(canReadAddress('VIEWER', '/templates/abc')).toBe(true);
    expect(canReadAddress('VIEWER', '/templates/new')).toBe(false);
  });

  it('keeps the audit and API key pages for administrators', () => {
    for (const page of ['/admin/audit-logs', '/admin/user-activity', '/admin/api-keys']) {
      expect(canReadAddress('INTEGRATION_EDITOR', page)).toBe(false);
      expect(canReadAddress('ORG_ADMIN', page)).toBe(true);
      expect(canReadAddress('SUPER_ADMIN', page)).toBe(true);
    }
  });

  it('leaves pages without a rule open', () => {
    expect(canReadAddress('ORG_USER', '/settings')).toBe(true);
    expect(canReadAddress('ORG_USER', '/dashboard')).toBe(true);
  });
});
