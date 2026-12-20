import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({ searchRecords: vi.fn() }));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));

import { CommandPalette } from '../components/layout/CommandPalette';

const groups = [{ label: 'Deliveries', items: [{ key: '/dlq', icon: null, label: 'Dead letters', aliases: ['Dead Letter Queue'] }] }];

const renderPalette = () => {
  const navigate = vi.fn();
  const onClose = vi.fn();
  render(
    <ThemeProvider>
      <CommandPalette open navGroups={groups} onClose={onClose} onNavigate={navigate} />
    </ThemeProvider>
  );
  return { navigate, onClose };
};

describe('command palette record search', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it('does not search records until asked, even while typing', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(await screen.findByPlaceholderText('Search pages…'), 'northstar');
    expect(await screen.findByText('Search records')).toBeInTheDocument();
    expect(api.searchRecords).not.toHaveBeenCalled();
  });

  it('offers record search only from two characters', async () => {
    const user = userEvent.setup();
    renderPalette();
    await user.type(await screen.findByPlaceholderText('Search pages…'), 'n');
    expect(screen.queryByText('Search records')).toBeNull();
  });

  it('searches on Enter on the search row and opens a result by its record link', async () => {
    api.searchRecords.mockResolvedValue({
      results: [{ kind: 'delivery', id: 'abc12345', title: 'Delivery abc12345', subtitle: 'Sample partner · FAILED', link: '/logs/abc12345' }],
      searched: ['delivery'],
      limited: false,
    });
    const user = userEvent.setup();
    const { navigate, onClose } = renderPalette();
    await user.type(await screen.findByPlaceholderText('Search pages…'), 'abc12345');
    await user.keyboard('{Enter}');
    expect(api.searchRecords).toHaveBeenCalledWith('abc12345');
    const result = await screen.findByText('Delivery abc12345');
    expect(screen.getByText(/Delivery · Sample partner · FAILED/)).toBeInTheDocument();
    fireEvent.click(result);
    expect(navigate).toHaveBeenCalledWith('/logs/abc12345');
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the typed term out of the saved recent pages', async () => {
    api.searchRecords.mockResolvedValue({ results: [], searched: [], limited: false });
    const user = userEvent.setup();
    renderPalette();
    await user.type(await screen.findByPlaceholderText('Search pages…'), 'secretterm');
    await user.keyboard('{Enter}');
    await screen.findByText(/No records match/);
    expect(JSON.stringify({ ...localStorage })).not.toContain('secretterm');
  });

  it('shows the reason when the term is an address or number that cannot be searched', async () => {
    api.searchRecords.mockResolvedValue({
      results: [],
      searched: [],
      limited: false,
      restricted: { reason: 'IDENTIFIER_NOT_SEARCHABLE', message: 'Addresses and phone numbers cannot be searched here.' },
    });
    const user = userEvent.setup();
    renderPalette();
    await user.type(await screen.findByPlaceholderText('Search pages…'), 'someone@example.test');
    await user.keyboard('{Enter}');
    expect(await screen.findByText('Addresses and phone numbers cannot be searched here.')).toBeInTheDocument();
  });

  it('shows a plain error when the search fails', async () => {
    api.searchRecords.mockRejectedValue(new Error('You are searching too fast. Wait a moment and try again.'));
    const user = userEvent.setup();
    renderPalette();
    await user.type(await screen.findByPlaceholderText('Search pages…'), 'northstar');
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('You are searching too fast');
  });

  it('clears old results when the term changes', async () => {
    api.searchRecords.mockResolvedValue({
      results: [{ kind: 'integration', id: 'i1', title: 'Sample outbound', subtitle: 'Outbound', link: '/integrations/i1' }],
      searched: ['integration'],
      limited: false,
    });
    const user = userEvent.setup();
    renderPalette();
    const input = await screen.findByPlaceholderText('Search pages…');
    await user.type(input, 'sample');
    await user.keyboard('{Enter}');
    await screen.findByText('Sample outbound');
    await user.type(input, 'x');
    await waitFor(() => expect(screen.queryByText('Sample outbound')).toBeNull());
  });
});

describe('searchRecords request', () => {
  it('sends the term in the body of a POST, never in the URL', async () => {
    const actual = await vi.importActual<typeof import('../services/api')>('../services/api');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ results: [], searched: [], limited: false }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    await actual.searchRecords('northstar');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain('northstar');
    expect(url).not.toMatch(/[?&]q=/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ q: 'northstar' });
    vi.unstubAllGlobals();
  });
});
