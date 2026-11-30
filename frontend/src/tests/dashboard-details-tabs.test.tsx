import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';
import { DashboardDetailsTabs } from '../features/dashboard/components/DashboardDetailsTabs';

describe('DashboardDetailsTabs', () => {
  it('uses accessible Astryx tabs and reports selection changes', () => {
    const onChange = vi.fn();

    render(
      <ThemeProvider>
        <DashboardDetailsTabs
          activeKey="overview"
          onChange={onChange}
          items={[
            { key: 'overview', label: 'Overview' },
            { key: 'errors', label: 'Errors' },
          ]}
        />
      </ThemeProvider>
    );

    const tabList = screen.getByRole('tablist', { name: 'Dashboard details' });
    const overviewTab = screen.getByRole('tab', { name: 'Overview' });
    const errorsTab = screen.getByRole('tab', { name: 'Errors' });

    expect(tabList).toBeInTheDocument();
    expect(overviewTab).toHaveAttribute('aria-selected', 'true');
    expect(overviewTab).toHaveAttribute('aria-controls', 'dashboard-panel-overview');

    fireEvent.click(errorsTab);
    expect(onChange).toHaveBeenCalledWith('errors');
  });
});

describe('DashboardDetailsTabs legend', () => {
  const renderTabs = (props: Record<string, unknown> = {}) =>
    render(
      <ThemeProvider>
        <DashboardDetailsTabs
          activeKey="overview"
          onChange={() => {}}
          items={[{ key: 'overview', label: 'Overview' }]}
          {...props}
        />
      </ThemeProvider>
    );

  it('is one legend for the page, and it toggles a series', () => {
    const onLegendClick = vi.fn();
    renderTabs({ onLegendClick });

    const failed = screen.getByRole('button', { name: 'Failed' });
    expect(failed).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(failed);
    expect(onLegendClick).toHaveBeenCalledWith('Failed');
  });

  it('shows a series that is switched off as pressed=false', () => {
    renderTabs({ onLegendClick: () => {}, hiddenLegends: new Set(['Failed']) });

    expect(screen.getByRole('button', { name: 'Failed' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Successful' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('stays inert when the page does not own the series state', () => {
    renderTabs();

    expect(screen.getByRole('button', { name: 'Failed' })).toBeDisabled();
  });
});
