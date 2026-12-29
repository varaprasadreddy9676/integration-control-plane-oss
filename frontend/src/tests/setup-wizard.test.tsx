import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SetupWizard } from '../features/setup/SetupWizard';

describe('first-run wizard', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn().mockImplementation((input: string) => {
      const url = String(input);
      if (url.endsWith('/setup/status')) return Promise.resolve(new Response(JSON.stringify({ needsSetup: true, requiresSetupCode: false }), { status: 200 }));
      if (url.endsWith('/examples')) return Promise.resolve(new Response('', { status: 404 }));
      if (url.endsWith('/setup/admin')) return Promise.resolve(new Response(JSON.stringify({ accessToken: 'token', user: { id: '1', email: 'owner@example.com', role: 'SUPER_ADMIN', orgId: null, isActive: true } }), { status: 201 }));
      if (url.endsWith('/setup/organization')) return Promise.resolve(new Response(JSON.stringify({ org: { orgId: 42, name: 'Acme Health', code: 'acme-health' } }), { status: 201 }));
      if (url.includes('/api-keys')) return Promise.resolve(new Response(JSON.stringify({ key: 'public-test-one-time-key' }), { status: 201 }));
      return Promise.resolve(new Response(JSON.stringify({ success: true }), { status: 200 }));
    }));
  });

  it('shows account, organization, and starting point steps and stores the administrator session', async () => {
    render(<MemoryRouter initialEntries={['/setup']}><SetupWizard /></MemoryRouter>);
    expect(await screen.findByText('Create your administrator account')).toBeInTheDocument();
    const inputs = document.querySelectorAll('input');
    fireEvent.change(inputs[0], { target: { value: 'Owner' } });
    fireEvent.change(inputs[1], { target: { value: 'owner@example.com' } });
    fireEvent.change(inputs[2], { target: { value: 'StrongPassword1!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('Name your organization')).toBeInTheDocument();
    expect(localStorage.getItem('integration_gateway_token')).toBe('token');
    fireEvent.change(document.querySelector('input')!, { target: { value: 'Acme Health' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => expect(screen.getByText('Choose a starting point')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Connect an event source' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start blank' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Connect an event source' }));
    fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
    expect(await screen.findByText('Your workspace is ready')).toBeInTheDocument();
    expect(screen.getByText(/X-API-Key/)).toBeInTheDocument();
    expect(document.body.textContent).toMatch(/\/api\/v1\/events\/push\?orgId=42/);
    expect(localStorage.getItem('integration_gateway_org_id')).toBe('42');
  });

  it('continues after a partial failure without creating the organization twice', async () => {
    localStorage.setItem('integration_gateway_token', 'token');
    const working = vi.mocked(fetch).getMockImplementation()!;
    let keyWorks = false;
    vi.mocked(fetch).mockImplementation((input, init) => {
      const url = String(input);
      if (url.endsWith('/setup/status')) return Promise.resolve(new Response(JSON.stringify({ needsSetup: true, requiresSetupCode: false, adminExists: true })));
      if (url.includes('/api-keys') && !keyWorks) return Promise.resolve(new Response(JSON.stringify({ error: 'Key store is down' }), { status: 500 }));
      return working(input, init);
    });
    render(<MemoryRouter initialEntries={['/setup']}><SetupWizard /></MemoryRouter>);
    expect(await screen.findByText('Name your organization')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    fireEvent.change(document.querySelector('input')!, { target: { value: 'Acme Health' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Finish setup' }));
    expect(await screen.findByText('Key store is down')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Continue without it' })).toBeInTheDocument();
    keyWorks = true;
    fireEvent.click(screen.getByRole('button', { name: 'Finish setup' }));
    expect(await screen.findByText('Your workspace is ready')).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/setup/organization'))).toHaveLength(1);
  });

  it('offers another try when the server does not answer', async () => {
    const working = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'));
    render(<MemoryRouter initialEntries={['/setup']}><SetupWizard /></MemoryRouter>);
    expect(await screen.findByRole('alert')).toHaveTextContent('the server did not answer');
    vi.mocked(fetch).mockImplementation(working);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Create your administrator account')).toBeInTheDocument();
  });
});
