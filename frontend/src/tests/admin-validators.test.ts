import { describe, expect, it } from 'vitest';
import { sortCollections } from '../features/admin/StorageStatsRoute';
import { dayBoundary } from '../features/settings/AdminAuditLogsRoute';
import { describePolicyChanges, describeReach, policyChanges, splitPolicyLines, validateLimit } from '../features/settings/AdminRateLimitsRoute';
import { assignableRoles, validateUser } from '../features/settings/UserManagementRoute';

describe('administration form rules', () => {
  it('requires an email, a password for new users and an org for non-admins', () => {
    const base = { email: '', password: '', role: 'ORG_ADMIN', orgId: null, isActive: true } as any;
    expect(validateUser(base, true)).toEqual({ email: 'Email is required', password: 'Password is required', orgId: 'Choose the organization this person works in' });
    expect(validateUser({ ...base, email: 'a@example.test', role: 'ADMIN' }, false)).toEqual({});
    expect(validateUser({ ...base, email: 'a@example.test', role: 'SUPER_ADMIN' }, false)).toEqual({});
  });

  it('offers only the roles the server accepts from this person', () => {
    expect(assignableRoles('SUPER_ADMIN')).toEqual(['ADMIN', 'ORG_ADMIN', 'INTEGRATION_EDITOR', 'VIEWER', 'ORG_USER']);
    expect(assignableRoles('ADMIN')).not.toContain('ADMIN');
    expect(assignableRoles('ADMIN', 'ADMIN')[0]).toBe('ADMIN');
    expect(assignableRoles('SUPER_ADMIN', 'SUPER_ADMIN')[0]).toBe('SUPER_ADMIN');
  });

  it('leaves blank access lists alone and removes them only on purpose', () => {
    const form = { ips: '', origins: '', clearIps: false, clearOrigins: false, setLimit: false, enabled: true, maxRequests: 100, windowSeconds: 60 };
    expect(policyChanges(form)).toEqual({});
    expect(policyChanges({ ...form, ips: '10.0.0.1' })).toEqual({ allowedIpCidrs: ['10.0.0.1'] });
    expect(policyChanges({ ...form, clearIps: true })).toEqual({ allowedIpCidrs: [] });
    expect(describePolicyChanges({ ...form, clearIps: true })).toMatch(/Calls from any IP address will be accepted.*Browser addresses: stays as it is/);
  });

  it('says how much a bulk action reaches', () => {
    expect(describeReach({ total: 1, organizations: 1 })).toBe('1 integration in 1 organization');
    expect(describeReach({ total: 1200, organizations: 3 })).toMatch(/^1.200 integrations in 3 organizations$/);
  });

  it('requires positive rate limit values', () => {
    expect(validateLimit({ maxRequests: 0, windowSeconds: null })).toEqual({ maxRequests: 'Enter how many requests are allowed', windowSeconds: 'Enter the number of seconds' });
    expect(validateLimit({ maxRequests: 10, windowSeconds: 60 })).toEqual({});
  });

  it('splits policy entries on lines and commas', () => {
    expect(splitPolicyLines('10.0.0.1, 10.0.0.2\n\n10.0.0.3 ')).toEqual(['10.0.0.1', '10.0.0.2', '10.0.0.3']);
    expect(splitPolicyLines(undefined)).toEqual([]);
  });

  it('turns a day into the start or end of that day, and ignores bad input', () => {
    expect(dayBoundary('2026-03-05', 'start')).toBeDefined();
    expect(new Date(dayBoundary('2026-03-05', 'end')!).getTime()).toBeGreaterThan(new Date(dayBoundary('2026-03-05', 'start')!).getTime());
    expect(dayBoundary('05/03/2026', 'start')).toBeUndefined();
    expect(dayBoundary('2026-13-45', 'end')).toBeUndefined();
  });

  it('sorts collections largest first by the chosen key', () => {
    const rows = [
      { name: 'a', count: 5, dataSize: 10, storageSize: 1 },
      { name: 'b', count: 1, dataSize: 99, storageSize: 2 },
    ] as any;
    expect(sortCollections(rows, 'count').map((r) => r.name)).toEqual(['a', 'b']);
    expect(sortCollections(rows, 'dataSize').map((r) => r.name)).toEqual(['b', 'a']);
  });
});
