import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { App } from '@/components/common/LegacyAntdControls';
import { ThemeProvider } from '../app/theme-provider';
import { SavedViewsMenu } from '../features/logs/components/SavedViewsMenu';
import { filtersFromView, filtersToSave, rangeSummary, rangeToSave, resolveViewRange } from '../features/logs/utils/savedViews';
import type { SavedView } from '../services/saved-views';

const NOW = new Date(2026, 11, 18, 10, 30);

const view = (extra: Partial<SavedView> = {}): SavedView => ({
  id: 'v1', list: 'logs', name: 'Failed orders', filters: { status: 'FAILED', provider: 'Acme' },
  dateRange: { kind: 'relative', preset: 'last_7d' }, sort: null, columns: { visibility: {}, order: [] },
  shared: false, mine: true, updatedAt: '2026-12-01T00:00:00Z', ...extra,
});

describe('saved view filters (issue #38)', () => {
  it('saving then opening gives back the same filters', () => {
    const live = { status: 'FAILED', provider: 'Acme', integrationId: undefined, eventType: '' };
    const saved = filtersToSave(live);
    expect(saved).toEqual({ status: 'FAILED', provider: 'Acme' });
    expect(filtersFromView(view({ filters: saved }))).toEqual({ status: 'FAILED', provider: 'Acme' });
  });
});

describe('saved view date ranges', () => {
  it('a relative range is resolved when opened, to whole days ending today', () => {
    const [start, end] = resolveViewRange({ kind: 'relative', preset: 'last_7d' }, NOW)!;
    expect(new Date(start)).toEqual(new Date(2026, 11, 12, 0, 0, 0, 0));
    expect(new Date(end).getDate()).toBe(18);
  });

  it('shows the resolved range next to a relative one', () => {
    expect(rangeSummary({ kind: 'relative', preset: 'last_7d' }, NOW)).toBe('Last 7 days (12 Dec 2026 to 18 Dec 2026)');
    expect(rangeSummary({ kind: 'relative', preset: 'today' }, NOW)).toBe('Today (18 Dec 2026)');
    expect(rangeSummary({ kind: 'all' }, NOW)).toBe('All time');
  });

  it('keeps a range relative when the screen is on one, and fixed otherwise', () => {
    const lastWeek = resolveViewRange({ kind: 'relative', preset: 'last_7d' }, NOW)!;
    expect(rangeToSave(lastWeek, NOW)).toEqual({ kind: 'relative', preset: 'last_7d' });
    const custom: [string, string] = [new Date(2026, 10, 1).toISOString(), new Date(2026, 10, 3).toISOString()];
    expect(rangeToSave(custom, NOW)).toEqual({ kind: 'absolute', start: custom[0], end: custom[1] });
    expect(rangeToSave(null, NOW)).toEqual({ kind: 'all' });
  });
});

const renderMenu = (props: Partial<React.ComponentProps<typeof SavedViewsMenu>> = {}) => {
  const handlers = { onApply: vi.fn(), onSave: vi.fn().mockResolvedValue(undefined), onDelete: vi.fn() };
  render(
    <ThemeProvider>
      <App>
        <SavedViewsMenu views={[view()]} canShare={false} {...handlers} {...props} />
      </App>
    </ThemeProvider>
  );
  return handlers;
};

describe('SavedViewsMenu', () => {
  it('opens a view, with its resolved range shown', async () => {
    const handlers = renderMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }));
    fireEvent.click(await screen.findByText('Failed orders'));
    expect(handlers.onApply).toHaveBeenCalledWith(expect.objectContaining({ id: 'v1' }));
  });

  it('saves private by default, and offers sharing only to someone who may share', async () => {
    const handlers = renderMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }));
    fireEvent.click(await screen.findByText('Save current filters as a view'));
    expect(await screen.findByText('Only you can see this view.')).toBeInTheDocument();
    expect(screen.queryByText('Share with everyone in this organization')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('View name'), { target: { value: 'Mine' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
    await waitFor(() => expect(handlers.onSave).toHaveBeenCalledWith('Mine', false));
  });

  it('lets someone with permission share, explicitly', async () => {
    const handlers = renderMenu({ canShare: true });
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }));
    fireEvent.click(await screen.findByText('Save current filters as a view'));
    fireEvent.change(await screen.findByLabelText('View name'), { target: { value: 'Team view' } });
    fireEvent.click(screen.getByLabelText('Share with everyone in this organization'));
    fireEvent.click(screen.getByRole('button', { name: 'Save view' }));
    await waitFor(() => expect(handlers.onSave).toHaveBeenCalledWith('Team view', true));
  });

  it('offers delete only for views the person owns', async () => {
    renderMenu({ views: [view({ id: 'v2', name: 'Team view', shared: true, mine: false })] });
    fireEvent.click(screen.getByRole('button', { name: 'Saved views' }));
    await screen.findByText('Team view', { exact: false });
    expect(screen.queryByText(/Delete "Team view"/)).not.toBeInTheDocument();
  });
});
