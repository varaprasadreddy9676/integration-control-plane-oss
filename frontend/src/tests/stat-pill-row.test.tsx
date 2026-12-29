import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider } from '../app/theme-provider';
import { StatPillRow } from '../components/common/StatPillRow';

describe('StatPillRow', () => {
  it('uses accessible buttons and applies the selected filter', () => {
    const onFilterChange = vi.fn();
    render(
      <ThemeProvider>
        <StatPillRow
          items={[
            { title: 'Total', value: 12, icon: <span>all</span>, tone: 'var(--color-text-secondary)', filterValue: null },
            { title: 'Failed', value: 2, icon: <span>error</span>, tone: 'var(--color-error-text)', filterValue: 'FAILED' },
          ]}
          activeFilter={undefined}
          onFilterChange={onFilterChange}
        />
      </ThemeProvider>
    );

    const failed = screen.getByRole('button', { name: /^Failed/ });
    expect(failed).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(failed);
    expect(onFilterChange).toHaveBeenCalledWith('FAILED');
  });

  it('renders a decorative sparkline only when a real trend is supplied', () => {
    const { container, rerender } = render(
      <ThemeProvider>
        <StatPillRow
          items={[{ title: 'Delivered', value: 4, tone: 'var(--color-text-success)', filterValue: 'DELIVERED', trend: [1, 2, 4] }]}
          activeFilter={undefined}
          onFilterChange={vi.fn()}
        />
      </ThemeProvider>
    );

    expect(container.querySelector('svg.stat-filters__sparkline')).toHaveAttribute('aria-hidden', 'true');
    expect(container.querySelectorAll('.stat-filters__sparkline-line')).toHaveLength(1);

    rerender(
      <ThemeProvider>
        <StatPillRow
          items={[{ title: 'Delivered', value: 4, tone: 'var(--color-text-success)', filterValue: 'DELIVERED' }]}
          activeFilter={undefined}
          onFilterChange={vi.fn()}
        />
      </ThemeProvider>
    );

    expect(container.querySelector('svg.stat-filters__sparkline')).toBeNull();
  });
});
