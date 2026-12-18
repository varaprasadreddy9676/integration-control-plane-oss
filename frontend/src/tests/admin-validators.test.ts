import { describe, expect, it } from 'vitest';
import { validateRole } from '../features/admin/RoleManagementRoute';
import { sortCollections } from '../features/admin/StorageStatsRoute';
import { dayBoundary } from '../features/settings/AdminAuditLogsRoute';
import { splitPolicyLines, validateLimit } from '../features/settings/AdminRateLimitsRoute';
import { validateUser } from '../features/settings/UserManagementRoute';

describe('administration form rules', () => {
  it('requires an email, a password for new users and an org for non-admins', () => {
    const base = { email: '', password: '', role: 'ORG_ADMIN', orgId: null, isActive: true } as any;
    expect(validateUser(base, true)).toEqual({ email: 'Email is required', password: 'Password is required', orgId: 'Org ID is required for non-admin users' });
    expect(validateUser({ ...base, email: 'a@example.test', role: 'ADMIN' }, false)).toEqual({});
  });

  it('requires a role name, description and scope', () => {
    expect(validateRole({ name: ' ', description: '', scope: '' })).toEqual({ name: 'Please enter a role name', description: 'Please enter a description', scope: 'Please select a scope' });
    expect(validateRole({ name: 'Support', description: 'Reads logs', scope: 'global' })).toEqual({});
  });

  it('requires positive rate limit values', () => {
    expect(validateLimit({ maxRequests: 0, windowSeconds: null })).toEqual({ maxRequests: 'Max requests required', windowSeconds: 'Window duration required' });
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
