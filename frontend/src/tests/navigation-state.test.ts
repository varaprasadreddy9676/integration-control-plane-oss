import { describe, expect, it } from 'vitest';
import { getActiveNavigationKey } from '../app/navigation-state';

const groups = [
  { items: [{ key: '/dashboard' }, { key: '/logs' }, { key: '/scheduled' }, { key: '/scheduled-jobs' }] },
  { items: [{ key: '/admin/orgs' }, { key: '/admin/users' }] },
];

describe('getActiveNavigationKey', () => {
  it('keeps the integrations navigation selected while configuring inbound rules', () => {
    const integrationGroups = [{ items: [{ key: '/integrations' }] }];
    expect(getActiveNavigationKey('/inbound-integrations/42', integrationGroups)).toBe('/integrations');
    expect(getActiveNavigationKey('/inbound-integrations-archive', integrationGroups)).toBeUndefined();
  });
  it('matches nested routes using the most specific navigation key', () => {
    expect(getActiveNavigationKey('/admin/users/42', groups)).toBe('/admin/users');
    expect(getActiveNavigationKey('/scheduled-jobs/42', groups)).toBe('/scheduled-jobs');
  });

  it('does not select a route that only shares a string prefix', () => {
    expect(getActiveNavigationKey('/logs-archive', groups)).toBeUndefined();
  });
});

it('distinguishes the scheduled failures menu from ordinary delivery logs', () => {
  const failures = '/logs?triggerType=SCHEDULED&status=FAILED';
  const menus = [{ items: [{ key: '/logs' }, { key: failures }] }];
  expect(getActiveNavigationKey('/logs', menus, '?status=FAILED&triggerType=SCHEDULED')).toBe(failures);
});
