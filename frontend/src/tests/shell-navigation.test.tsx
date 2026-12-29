import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { CommandPalette } from '../components/layout/CommandPalette';
import { AppSidebar } from '../components/layout/AppSidebar';
import { getActiveNavigationKey, isGlobalPage } from '../app/navigation-state';
import { shellNavigation } from '../app/shell-navigation';

const access = { role: 'SUPER_ADMIN', hasOrg: true, portal: false, views: [], flows: true };
const groups = shellNavigation(access);

it('groups destinations and keeps the old command names in their permitted menus', () => {
  expect(groups.map(g => g.label)).toEqual(['Overview', 'Integrations', 'Deliveries', 'Scheduled jobs', 'Settings', 'People and access', 'System', 'Lookup guide']);
  const items = groups.flatMap(g => g.items);
  for (const command of ['All Integrations', 'Flow Builder', 'Delivery Logs', 'Dead Letter Queue', 'User Management']) {
    expect(items.some(item => item.aliases.includes(command))).toBe(true);
  }
  expect(shellNavigation({ ...access, hasOrg: false }).map(g => g.label)).toEqual(['Settings', 'People and access', 'System', 'Lookup guide']);
  expect(shellNavigation({ ...access, portal: true, views: ['logs'] }).flatMap(g => g.items.map(i => i.key)))
    .toEqual(['/integrations', '/logs']);
  const viewer = shellNavigation({ ...access, role: 'VIEWER', flows: false }).flatMap(g => g.items.map(i => i.key));
  expect(viewer).not.toContain('/flow-builder');
  expect(viewer).not.toContain('/system-logs');
  expect(viewer.some(path => path.startsWith('/admin/'))).toBe(false);
});

it('gives every settings page its own entry, for the people who may open it', () => {
  const superPages = ['/settings/sending', '/settings/health-check', '/settings/updates', '/settings/backups'];
  const keysFor = (role: string, hasOrg = true) =>
    shellNavigation({ ...access, role, hasOrg }).flatMap(g => g.items.map(i => i.key));
  for (const path of [...superPages, '/settings/mysql-pool']) {
    expect(getActiveNavigationKey(path, groups)).toBe(path);
  }
  // Whole-gateway pages open without an organization.
  expect(keysFor('SUPER_ADMIN', false)).toEqual(expect.arrayContaining(superPages));
  expect(superPages.every(isGlobalPage)).toBe(true);
  expect(keysFor('SUPER_ADMIN', false)).toContain('/settings/mysql-pool');
  expect(isGlobalPage('/settings/mysql-pool')).toBe(true);
  expect(keysFor('ADMIN')).toContain('/settings/mysql-pool');
  for (const role of ['ADMIN', 'ORG_ADMIN', 'VIEWER']) {
    expect(keysFor(role).filter(key => superPages.includes(key))).toEqual([]);
  }
  expect(keysFor('ORG_ADMIN')).toContain('/admin/system-status');
  expect(keysFor('ORG_ADMIN')).not.toContain('/settings/mysql-pool');
});

it('names and orders the settings, people and system pages, and offers a role only what it can use', () => {
  const menu = (role: string, label: string) => shellNavigation({ ...access, role }).find(g => g.label === label)?.items.map(i => i.label) ?? [];
  expect(menu('SUPER_ADMIN', 'Settings')).toEqual(['Organization and alerts', 'Event source', 'Email senders', 'Integration providers', 'API keys', 'Appearance']);
  expect(menu('SUPER_ADMIN', 'People and access')).toEqual(['Users', 'Organizations', 'Roles', 'Rate limits', 'Audit log', 'User activity']);
  expect(menu('SUPER_ADMIN', 'System')).toEqual(['System status', 'Health check', 'Pause sending', 'System logs', 'Updates and restart', 'Backups', 'Storage and usage', 'Server settings', 'Shared MySQL connection', 'Services']);
  expect(menu('ADMIN', 'System')).toEqual(['System status', 'System logs', 'Storage and usage', 'Shared MySQL connection']);
  expect(menu('ORG_ADMIN', 'People and access')).toEqual(['Audit log', 'User activity']);
  expect(menu('ORG_ADMIN', 'System')).toEqual(['System status', 'Storage and usage']);
  expect(menu('VIEWER', 'Settings')).toEqual(['Organization and alerts', 'Email senders', 'Integration providers', 'Appearance']);
  expect(menu('ORG_USER', 'Settings')).toEqual(['Organization and alerts', 'Integration providers', 'Appearance']);
  for (const role of ['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN', 'VIEWER']) {
    const labels = shellNavigation({ ...access, role }).flatMap(g => g.items.map(i => i.label));
    expect(labels).toContain('Lookup guide');
    expect(labels).not.toContain('My permissions'); // it is in the account menu
  }
});

it('opens a one-page destination directly', async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  for (const mode of ['desktop', 'mobile', 'rail']) {
    navigate.mockClear();
    const view = render(<ThemeProvider><AppSidebar collapsed={mode === 'rail'} isMobile={mode === 'mobile'} navGroups={groups}
      activeKey="/logs" onNavigate={navigate} onToggle={vi.fn()} /></ThemeProvider>);
    expect(screen.queryByRole('button', { name: /Overview$/ })).toBeNull();
    await user.click(screen.getByRole('link', { name: 'Overview' }));
    expect(navigate).toHaveBeenCalledWith('/dashboard');
    view.unmount();
  }
});

it('selects inbound details, resources and scheduled log filters from deep links', () => {
  expect(getActiveNavigationKey('/inbound-integrations/sample', groups)).toBe('/integrations?tab=inbound');
  expect(getActiveNavigationKey('/events/catalog', groups)).toBe('/events/catalog');
  expect(getActiveNavigationKey('/logs', groups, '?status=FAILED&triggerType=SCHEDULED')).toBe('/logs?triggerType=SCHEDULED&status=FAILED');
  expect(getActiveNavigationKey('/logs', groups, '?triggerType=SCHEDULED')).toBe('/logs?triggerType=SCHEDULED');
});

it.each(['desktop', 'mobile', 'rail'])('opens local links by keyboard and announces the current page on %s', async mode => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  render(<ThemeProvider><AppSidebar collapsed={mode === 'rail'} isMobile={mode === 'mobile'} navGroups={groups}
    activeKey="/dashboard" onNavigate={navigate} onToggle={vi.fn()} /></ThemeProvider>);
  expect(screen.getByRole('navigation', { name: 'Workspace navigation' })).toBeInTheDocument();
  if (mode !== 'rail') {
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('link', { name: 'Outbound' })).toBeNull();
  }
  const trigger = screen.getByRole('button', { name: /Integrations$/ });
  trigger.focus();
  await user.keyboard('{Enter}');
  expect(trigger).toHaveAttribute('aria-expanded', 'true');
  const outbound = await screen.findByRole('link', { name: 'Outbound' });
  if (document.activeElement !== outbound) await user.tab();
  expect(outbound).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(navigate).toHaveBeenCalledWith('/integrations?tab=outbound');
});

it('opens a renamed page from its old command with Enter', async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  render(<ThemeProvider><CommandPalette open navGroups={groups} onClose={vi.fn()} onNavigate={navigate} /></ThemeProvider>);
  await user.type(await screen.findByPlaceholderText('Search pages…'), 'Dead Letter Queue{Enter}');
  expect(navigate).toHaveBeenCalledWith('/dlq');
});
