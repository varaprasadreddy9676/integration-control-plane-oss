import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ThemeProvider } from '../app/theme-provider';
import { ColumnPreferencesButton } from '../components/common/ColumnPreferencesButton';

describe('ColumnPreferencesButton', () => {
  const columns = [
    { key: 'createdAt', label: 'Time' },
    { key: 'integrationName', label: 'Integration' },
    { key: 'eventType', label: 'Event' },
    { key: 'status', label: 'Status' },
  ];

  it('toggles column visibility, reorders columns, and resets to defaults', () => {
    const onToggleVisibility = vi.fn();
    const onChangeOrder = vi.fn();
    const onReset = vi.fn();

    render(
      <ThemeProvider>
        <ColumnPreferencesButton
          columns={columns}
          preferences={{
            visibility: { eventType: false },
            order: ['createdAt', 'integrationName', 'eventType', 'status'],
            widths: {},
          }}
          pinnedKeys={['createdAt', 'integrationName']}
          onToggleVisibility={onToggleVisibility}
          onChangeOrder={onChangeOrder}
          onReset={onReset}
        />
      </ThemeProvider>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Columns' }));

    const timeCheckbox = screen.getByRole('checkbox', { name: 'Time' });
    expect(timeCheckbox).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(timeCheckbox);
    expect(onToggleVisibility).not.toHaveBeenCalled();

    const eventCheckbox = screen.getByRole('checkbox', { name: 'Event' });
    expect(eventCheckbox).not.toBeChecked();
    fireEvent.click(eventCheckbox);
    expect(onToggleVisibility).toHaveBeenCalledWith('eventType', true);

    fireEvent.click(screen.getByRole('button', { name: 'Move Event up' }));
    expect(onChangeOrder).toHaveBeenCalledWith(['createdAt', 'eventType', 'integrationName', 'status']);

    fireEvent.click(screen.getByRole('button', { name: 'Reset columns' }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
