import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { MessageOverview } from '../features/dashboard/MessageOverview';

const filters = {
  startDate: '2026-01-01T00:00:00.000Z',
  endDate: '2026-01-01T23:59:59.999Z',
  provider: 'Paper',
  direction: 'OUTBOUND',
};
const quiet = {
  summary: { total: 0, successful: 0, failed: 0, skipped: 0 },
  asOf: filters.endDate,
  timeline: [],
  contributors: [],
  comparison: { available: false, reason: 'no_data' as const, changes: {} },
};
const rows = ['Letters', 'Invoices', 'Packing', 'Dispatch'].map((name, i) => ({
  id: name,
  name,
  scheduled: i === 1,
  total: 10 + i,
  failed: 4 - i,
  lastFailure: filters.startDate,
  version: name,
}));
const show = (data: React.ComponentProps<typeof MessageOverview>['data']) => {
  const navigate = vi.fn();
  const acknowledge = vi.fn().mockResolvedValue({ actor: 'Reviewer', at: filters.endDate });
  const view = (value: typeof data) => (
    <ThemeProvider>
      <MessageOverview data={value} filters={filters} navigate={navigate} acknowledge={acknowledge} />
    </ThemeProvider>
  );
  const result = render(view(data));
  return { navigate, acknowledge, update: (value: typeof data) => result.rerender(view(value)) };
};

it('quiet shows message volume, layers, update and comparison without an incident banner', () => {
  show(quiet);
  for (const label of ['Messages', 'Partner accepted', 'Gateway skipped', 'No comparison: not enough history'])
    expect(screen.getByText(label)).toBeVisible();
  expect(screen.getByText(/Updated/)).toBeVisible();
  expect(screen.queryByText(/all clear|needs? attention/i)).toBeNull();
});

it('busy ranks contributors and opens the exact message, outcome and hour populations', () => {
  const { navigate } = show({
    ...quiet,
    summary: { total: 13, successful: 12, failed: 0, skipped: 1 },
    contributors: rows.map((r) => ({ ...r, failed: 0 })),
    timeline: [{ key: '09', total: 13, failed: 0 }],
  });
  const ranked = within(screen.getByRole('region', { name: 'Largest contributors' }));
  expect(ranked.getAllByRole('button')[0]).toHaveTextContent('Dispatch');
  for (const [name, extra] of [
    ['Messages 13', {}],
    ['Partner accepted 12', { status: 'SUCCESS' }],
    ['Gateway skipped 1', { status: 'SKIPPED' }],
    ['Dispatch 13', { integrationId: 'Dispatch' }],
    ['09:00 13 messages', { hour: '9' }],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name }));
    const url = new URL(navigate.mock.lastCall?.[0], 'https://example.invalid');
    expect(url.pathname).toBe('/logs');
    expect(Object.fromEntries(url.searchParams)).toEqual({ ...filters, ...extra });
  }
});

it('failing groups three incidents, expands all, records the viewer and reopens on changed evidence', async () => {
  const data = {
    ...quiet,
    contributors: rows,
    summary: { ...quiet.summary, total: 46, failed: 10 },
    timeline: [{ key: '09', total: 46, failed: 10 }],
  };
  const { navigate, acknowledge, update } = show(data);
  expect(screen.getByText('3 integrations and 1 job need attention')).toBeVisible();
  expect(screen.getAllByRole('button', { name: /Acknowledge/ })).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: 'All' }));
  expect(screen.getAllByRole('button', { name: /Acknowledge/ })).toHaveLength(4);
  fireEvent.click(screen.getByRole('button', { name: 'Letters 4 failed messages' }));
  expect(navigate.mock.lastCall?.[0]).toContain('integrationId=Letters');
  expect(navigate.mock.lastCall?.[0]).toContain('status=FAILED');
  fireEvent.click(screen.getByRole('button', { name: '09:00 10 failed messages' }));
  expect(navigate.mock.lastCall?.[0]).toContain('hour=9');
  expect(navigate.mock.lastCall?.[0]).toContain('status=FAILED');
  fireEvent.click(screen.getByRole('button', { name: 'Acknowledge Letters' }));
  expect(acknowledge).toHaveBeenCalledWith('Letters');
  expect(await screen.findByText(/Seen by Reviewer/)).toBeVisible();
  expect(screen.getByText(/need attention/)).toBeVisible();
  update({ ...data, contributors: [{ ...rows[0], version: 'new', failed: 5 }] });
  expect(screen.getByRole('button', { name: 'Acknowledge Letters' })).toBeVisible();
});

it('opens a daily failure marker from local midnight through the last millisecond and preserves scope', () => {
  const { navigate } = show({
    ...quiet,
    summary: { total: 2, successful: 1, failed: 1, skipped: 0 },
    comparison: { available: true, reason: null, changes: { total: { kind: 'percent', value: -50 } } },
    timeline: [{ key: '2026-01-01', total: 2, failed: 1 }],
  });
  expect(screen.getByRole('button', { name: /Message volume −50.0% vs previous period/ })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: /1 failed message$/ }));
  expect(Object.fromEntries(new URLSearchParams(navigate.mock.lastCall?.[0].split('?')[1]))).toEqual({
    ...filters,
    startDate: new Date(2026, 0, 1).toISOString(),
    endDate: new Date(2026, 0, 1, 23, 59, 59, 999).toISOString(),
    status: 'FAILED',
  });
});
