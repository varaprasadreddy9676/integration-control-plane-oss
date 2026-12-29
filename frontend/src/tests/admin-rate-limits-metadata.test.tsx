import { describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';
import type { AdminRateLimitItem } from '../services/api';

const api = vi.hoisted(() => ({ listAdminRateLimits: vi.fn(), listAdminOrgSummaries: vi.fn(async () => []), bulkApplyAdminRateLimits: vi.fn() }));
vi.mock('../services/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/api')>()),
  ...api,
}));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'SUPER_ADMIN' } }) }));

const record = {
  id: 'integration-1',
  name: 'Outbound claims',
  type: 'HTTP',
  direction: 'OUTBOUND',
  isActive: false,
} as AdminRateLimitItem;

describe('Admin rate limit metadata', () => {
  it('uses readable metadata and a sentence-case status without AntD chips', async () => {
    const { RateLimitIntegrationMetadata } = await import('../features/settings/AdminRateLimitsRoute');
    const { container } = render(
      <ThemeProvider>
        <RateLimitIntegrationMetadata record={record} />
      </ThemeProvider>
    );

    expect(screen.getByText('Outbound claims')).toBeInTheDocument();
    expect(screen.getByText('HTTP')).toBeInTheDocument();
    expect(screen.getByText('Outbound')).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
  });

  it('counts what a bulk action reaches and changes nothing before it is confirmed', async () => {
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
    api.listAdminRateLimits.mockResolvedValue({ items: [record], total: 12, organizations: 3, page: 1, limit: 10 });
    api.bulkApplyAdminRateLimits.mockResolvedValue({ matched: 12, modified: 12 });
    const { AdminRateLimitsRoute } = await import('../features/settings/AdminRateLimitsRoute');
    render(
      <ThemeProvider>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <MemoryRouter><AdminRateLimitsRoute /></MemoryRouter>
        </QueryClientProvider>
      </ThemeProvider>
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Turn off limits' }));
    expect(await screen.findByText(/12 integrations in 3 organizations\. No organization is chosen, so this covers every organization\. Only integrations whose limit is on now\./)).toBeInTheDocument();
    expect(api.bulkApplyAdminRateLimits).not.toHaveBeenCalled();
    await userEvent.click(screen.getAllByRole('button', { name: 'Turn off limits' }).at(-1)!);
    await waitFor(() => expect(api.bulkApplyAdminRateLimits).toHaveBeenCalledWith(expect.objectContaining({ confirmAll: true, rateLimits: { enabled: false }, mode: 'merge' })));
  });

  it('keeps a retry action in the stale-data warning', async () => {
    const { RateLimitRefreshNotice } = await import('../features/settings/AdminRateLimitsRoute');
    const onRetry = vi.fn();
    render(
      <ThemeProvider>
        <RateLimitRefreshNotice onRetry={onRetry} />
      </ThemeProvider>
    );

    expect(screen.getByText('Showing the most recently loaded values.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
