import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { landingPath } from '../app/landing';
import { portalHome, portalViews } from '../app/portal-views';
import { ErrorBoundary } from '../components/common/ErrorBoundary';
import { ChangePasswordDialog } from '../features/auth/ChangePasswordDialog';
import { canOpenPage } from '../utils/permissions';

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe('where people land', () => {
  it('sends a gateway admin without an organization to the list, unless they asked for a page', () => {
    const admin = { role: 'SUPER_ADMIN', orgId: null };
    expect(landingPath(admin, null)).toBe('/admin/orgs');
    expect(landingPath(admin, '/dashboard')).toBe('/admin/orgs');
    expect(landingPath(admin, '/logs?orgId=3')).toBe('/logs?orgId=3');
    expect(landingPath(admin, '//evil.example')).toBe('/admin/orgs');
    localStorage.setItem('integration_gateway_org_id', '3');
    expect(landingPath(admin, null)).toBe('/dashboard');
    expect(landingPath({ role: 'ORG_ADMIN', orgId: 1 }, null)).toBe('/dashboard');
  });

  it('never opens the dashboard for a portal visitor', () => {
    expect(portalViews([])).toEqual(['logs']);
    expect(portalHome(['dashboard', 'logs'])).toBe('/logs');
    expect(portalHome(['system_status'])).toBe('/status/system');
    expect(portalHome(['dashboard'])).toBeNull();
  });
});

it('offers pages and create actions by role', () => {
  expect(canOpenPage('INTEGRATION_EDITOR', '/integrations/new')).toBe(true);
  expect(canOpenPage('VIEWER', '/integrations/new')).toBe(false);
  expect(canOpenPage('VIEWER', '/lookups')).toBe(true);
  expect(canOpenPage('ORG_USER', '/scheduled-jobs')).toBe(false);
  expect(canOpenPage('ORG_USER', '/logs?status=FAILED')).toBe(true);
});

it('shows the next page after one page failed', () => {
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const Broken = () => { throw new Error('broken page'); };
  const { rerender } = render(<ErrorBoundary resetKey="/a"><Broken /></ErrorBoundary>);
  expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
  rerender(<ErrorBoundary resetKey="/b"><p>Next page</p></ErrorBoundary>);
  expect(screen.getByText('Next page')).toBeInTheDocument();
  quiet.mockRestore();
});

describe('change password', () => {
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(new RegExp(`^${label}$`)), { target: { value } });
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Change password' }));

  it('checks the repeat, shows the reason from the server, and closes only on success', async () => {
    const onClose = vi.fn();
    const answer = vi.fn();
    vi.stubGlobal('fetch', answer);
    render(<ChangePasswordDialog userId="u1" onClose={onClose} />);
    fill('Current password', 'Old-Password-1');
    fill('New password', 'New-Password-1');
    fill('New password again', 'other');
    submit();
    expect(await screen.findByText(/two new passwords are not the same/)).toBeInTheDocument();
    expect(answer).not.toHaveBeenCalled();

    const json = (body: object, status: number) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    answer.mockResolvedValueOnce(json({ error: 'Current password is incorrect' }, 400));
    fill('New password again', 'New-Password-1');
    submit();
    expect(await screen.findByText('Current password is incorrect')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    answer.mockResolvedValueOnce(json({ success: true }, 200));
    submit();
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(answer.mock.lastCall![0]).toMatch(/\/users\/u1\/password$/);
    vi.unstubAllGlobals();
  });
});
