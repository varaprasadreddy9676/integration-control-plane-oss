import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Segmented, type SegmentedValue } from './Segmented';

describe('Segmented', () => {
  it('is a named radio group that gives back numbers as numbers', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Segmented
        aria-label="Destination"
        value={0}
        onChange={onChange}
        options={[{ value: 0, label: 'Billing' }, { value: 1, label: 'Ward' }]}
      />
    );
    expect(screen.getByRole('radiogroup', { name: 'Destination' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Billing' })).toBeChecked();
    await user.click(screen.getByRole('radio', { name: 'Ward' }));
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it('moves the choice with the arrow keys', async () => {
    const user = userEvent.setup();
    const Controlled = () => {
      const [value, setValue] = useState<SegmentedValue>('list');
      return (
        <Segmented
          aria-label="View"
          value={value}
          onChange={setValue}
          options={[{ value: 'list', label: 'List' }, { value: 'diagram', label: 'Diagram' }]}
        />
      );
    };
    render(<Controlled />);
    await user.tab();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('radio', { name: 'Diagram' })).toBeChecked();
  });

  it('names an option that shows only an icon', () => {
    render(
      <Segmented
        aria-label="Direction"
        size="small"
        value="v"
        onChange={() => undefined}
        options={[{ value: 'v', label: 'Vertical bars', icon: <svg data-testid="bars" /> }]}
      />
    );
    expect(screen.getByRole('radio', { name: 'Vertical bars' })).toContainElement(screen.getByTestId('bars'));
    expect(screen.queryByText('Vertical bars')).toBeNull();
  });
});
