import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import {
  LoadingState,
  EmptyState,
  FilteredEmptyState,
  PartialState,
  StaleState,
  RestrictedState,
  ConflictState,
  OfflineState,
  UnknownOutcomeState,
} from '../components/common/ConsoleStates';
import {
  AdministrationRow,
  ConfigurationRow,
  MonitoringRow,
  problemsFirst,
  newestFirst,
} from '../components/common/ConsoleRows';

afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
});

it.each([
  'studio light',
  'studio dark',
  'contrast light',
  'contrast dark',
])('renders all states and rows in %s', (theme) => {
  const [pack, mode] = theme.split(' ');
  localStorage.setItem('uiPack', pack);
  localStorage.setItem('themeMode', mode);
  vi.useFakeTimers();
  const create = vi.fn();
  const clear = vi.fn();
  const compare = vi.fn();
  const retry = vi.fn();
  const check = vi.fn();
  render(
    <ThemeProvider>
      <LoadingState />
      <LoadingState>
        <span>Previous results</span>
      </LoadingState>
      <EmptyState sentence="No jobs have been created." action="Create job" onAction={create} />
      <FilteredEmptyState filter="Failed jobs" total={14} onClear={clear} />
      <PartialState detail="Job counts are unavailable." />
      <StaleState asOf="2 min ago" />
      <RestrictedState contact="your workspace owner" />
      <ConflictState onCompare={compare} />
      <OfflineState lastConfirmed="10:15" onRetry={retry} />
      <UnknownOutcomeState onCheckStatus={check} />
      <ConfigurationRow
        name="Stock updates"
        description="Sends stock changes"
        state="Paused"
        tone="warning"
        volume={{ count: 12, unit: 'events', window: 'last hour' }}
        lastChange="Yesterday"
      />
      <MonitoringRow
        time="10:14"
        subject="Stock change"
        destination="Warehouse"
        layer="Partner"
        state="Accepted"
        tone="success"
        attempts={2}
        elapsedMs={140}
      />
      <AdministrationRow identity="Operator" scope="All teams" state="Active" lastActivity="Today" owner="Operations" />
    </ThemeProvider>
  );
  expect(document.documentElement.dataset.themePack).toBe(pack);
  expect(screen.getByText('Previous results').closest('[data-astryx-theme]')).toHaveAttribute('data-theme', mode);
  act(() => vi.advanceTimersByTime(199));
  expect(screen.queryByLabelText('Loading')).toBeNull();
  act(() => vi.advanceTimersByTime(1));
  expect(screen.getByLabelText('Loading').firstElementChild).toHaveStyle({ animation: 'none' });
  expect(screen.getByText('Previous results')).toBeVisible();
  for (const copy of [
    'No jobs have been created.',
    /Failed jobs/,
    /0 of 14/,
    /Job counts are unavailable/,
    /as of 2 min ago/i,
    /workspace owner/,
    /changed/i,
    /last confirmed.*10:15/i,
    /check.*before.*retry/i,
  ]) {
    expect(screen.getByText(copy)).toBeVisible();
  }
  for (const [name, handler] of [
    ['Create job', create],
    ['Clear', clear],
    ['Compare', compare],
    ['Retry', retry],
    ['Check status', check],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name }));
    expect(handler).toHaveBeenCalledOnce();
  }
  for (const [index, fields] of [
    ['Stock updates', 'Sends stock changes', 'Paused', '12 events · last hour', 'Yesterday'],
    ['10:14', 'Stock change', 'Warehouse', 'Partner', 'Accepted', '2 attempts', '140 ms'],
    ['Operator', 'All teams', 'Active', 'Today', 'Operations'],
  ].entries()) {
    const row = screen.getAllByRole('article')[index];
    for (const field of fields) expect(within(row).getByText(field)).toBeVisible();
    expect(row.querySelector('.status-badge__dot')).toBeTruthy();
  }
});

it('keeps previously rendered content mounted while refreshing', () => {
  const view = (pending: boolean) => (
    <LoadingState pending={pending}>
      <input defaultValue="Draft" />
    </LoadingState>
  );
  const { rerender } = render(view(false));
  const input = screen.getByRole('textbox');
  rerender(view(true));
  expect(screen.getByRole('textbox')).toBe(input);
  expect(input.closest('[aria-busy="true"]')).toBeTruthy();
  rerender(view(false));
  expect(input.closest('[aria-busy="true"]')).toBeNull();
});

it('orders configuration problems first and monitoring entries newest first', () => {
  expect(
    (['neutral', 'success', 'warning', 'error'] as const)
      .map((tone) => ({ tone }))
      .sort(problemsFirst)
      .map((row) => row.tone)
  ).toEqual(['error', 'warning', 'neutral', 'success']);
  expect(
    [1, 3, 2]
      .map((timestamp) => ({ timestamp }))
      .sort(newestFirst)
      .map((row) => row.timestamp)
  ).toEqual([3, 2, 1]);
});

it('puts the HTTP code on its own line in a compact row so the result reads in full', () => {
  render(
    <ThemeProvider>
      <MonitoringRow
        compact
        time="12:00:00"
        subject="Payment recovery"
        destination="Default destination"
        layer="Partner"
        attempts={2}
        elapsedMs={15}
        state="Rejected by partner (HTTP 503)"
        tone="error"
      />
    </ThemeProvider>,
  );
  expect(screen.getByText('Rejected by partner')).toBeTruthy();
  expect(screen.getByText('HTTP 503')).toBeTruthy();
});
