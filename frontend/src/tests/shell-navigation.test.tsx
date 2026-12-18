import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { CommandPalette } from '../components/layout/CommandPalette';
import { AppSidebar } from '../components/layout/AppSidebar';
import { getActiveNavigationKey } from '../app/navigation-state';
import { shellNavigation } from '../app/shell-navigation';

const access = { role: 'SUPER_ADMIN', hasOrg: true, portal: false, views: [], flows: true };
const groups = shellNavigation(access);

it('keeps five destinations and the old command names in their permitted menus', () => {
  expect(groups.map(g => g.label)).toEqual(['Overview', 'Integrations', 'Deliveries', 'Scheduled jobs', 'Settings']);
  const items = groups.flatMap(g => g.items);
  for (const command of ['All Integrations', 'Flow Builder', 'Delivery Logs', 'Dead Letter Queue', 'User Management']) {
    expect(items.some(item => item.aliases.includes(command))).toBe(true);
  }
  expect(shellNavigation({ ...access, hasOrg: false }).map(g => g.label)).toEqual(['Settings']);
  expect(shellNavigation({ ...access, portal: true, views: ['logs'] }).flatMap(g => g.items.map(i => i.key)))
    .toEqual(['/integrations', '/logs']);
  const viewer = shellNavigation({ ...access, role: 'VIEWER', flows: false }).flatMap(g => g.items.map(i => i.key));
  expect(viewer).not.toContain('/flow-builder');
  expect(viewer).not.toContain('/system-logs');
  expect(viewer.some(path => path.startsWith('/admin/'))).toBe(false);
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
    expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('aria-current', 'page');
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
