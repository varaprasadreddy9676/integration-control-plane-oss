import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider, useAuth } from '../app/auth-context';
import { ThemeProvider } from '../app/theme-provider';
import { AppSidebar } from '../components/layout/AppSidebar';

const otherTabSaved = (key: string) => act(() => { window.dispatchEvent(new StorageEvent('storage', { key })); });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('integration_gateway_token', 't');
  localStorage.setItem('integration_gateway_user', JSON.stringify({ id: '1', role: 'ADMIN' }));
});

describe('a second open tab', () => {
  it('does not replace the signed-in user when it saves something unrelated', () => {
    const seen: unknown[] = [];
    const Probe = () => { seen.push(useAuth().user); return null; };
    render(<AuthProvider><Probe /></AuthProvider>);
    otherTabSaved('sidebar-collapsed-groups');
    otherTabSaved('theme-mode');
    expect(new Set(seen).size).toBe(1);
  });

  it('still signs this tab out when the other tab signs out', () => {
    let user: unknown = null;
    const Probe = () => { user = useAuth().user; return null; };
    render(<AuthProvider><Probe /></AuthProvider>);
    localStorage.clear();
    otherTabSaved('integration_gateway_user');
    expect(user).toBeNull();
  });
});

describe('the menu', () => {
  const groups = () => [
    { label: 'Home', items: [{ key: '/dashboard', label: 'Overview', icon: <span /> }] },
    { label: 'Deliveries', items: [{ key: '/logs', label: 'All deliveries', icon: <span /> }, { key: '/dlq', label: 'Dead letters', icon: <span /> }] },
  ];
  const sidebar = () => (
    <ThemeProvider>
      <AppSidebar collapsed={false} isMobile={false} navGroups={groups()} activeKey="/dashboard" onNavigate={vi.fn()} onToggle={vi.fn()} />
    </ThemeProvider>
  );

  it('keeps an opened section open when the screen redraws', () => {
    const { rerender } = render(sidebar());
    fireEvent.click(screen.getByRole('button', { name: 'Expand Deliveries' }));
    rerender(sidebar());
    expect(screen.getByRole('button', { name: 'Collapse Deliveries' })).toHaveAttribute('aria-expanded', 'true');
  });

  it('writes nothing to browser storage as it opens, so other tabs are not woken', () => {
    render(sidebar());
    const write = vi.spyOn(window.localStorage, 'setItem');
    fireEvent.click(screen.getByRole('button', { name: 'Expand Deliveries' }));
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
  });
});
