import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import dayjs, { type Dayjs } from 'dayjs';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DatePicker } from './DatePicker';
import { TimePicker } from './TimePicker';

const stamp = (value: Dayjs | null | undefined) => value?.format('YYYY-MM-DD HH:mm:ss');

describe('DatePicker', () => {
  it('takes and gives dayjs, keeping the time of day', async () => {
    const onChange = vi.fn();
    const Harness = () => {
      const [value, setValue] = useState<Dayjs | null>(dayjs('2026-03-04T09:30:15'));
      return <DatePicker value={value} onChange={(next) => { setValue(next); onChange(next); }} placeholder="Start date" />;
    };
    render(<Harness />);
    const input = screen.getByLabelText('Start date');
    fireEvent.change(input, { target: { value: '2026-03-20' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(dayjs.isDayjs(onChange.mock.lastCall?.[0])).toBe(true);
    expect(stamp(onChange.mock.lastCall?.[0])).toBe('2026-03-20 09:30:15');
    await userEvent.click(screen.getByRole('button', { name: /clear/i }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});

describe('RangePicker', () => {
  it('applies presets, reports opening and closing, and clears to null', async () => {
    const onChange = vi.fn();
    const onOpenChange = vi.fn();
    const day = dayjs('2026-05-10');
    render(
      <DatePicker.RangePicker
        value={[day, day.add(1, 'day')]}
        onChange={onChange}
        onOpenChange={onOpenChange}
        allowClear
        presets={[{ label: 'That week', value: () => [day.startOf('week'), day.endOf('week')] }]}
      />
    );
    await userEvent.click(document.querySelector('[aria-expanded]') as HTMLElement);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(true));
    await userEvent.click(screen.getByText('That week'));
    const [start, end] = onChange.mock.lastCall?.[0] as [Dayjs, Dayjs];
    expect([stamp(start), stamp(end)]).toEqual(['2026-05-10 00:00:00', '2026-05-16 00:00:00']);
    await act(async () => { await userEvent.keyboard('{Escape}'); });
    await waitFor(() => expect(onOpenChange).toHaveBeenLastCalledWith(false));
    await userEvent.click(screen.getByRole('button', { name: /clear/i }));
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});

describe('TimePicker', () => {
  it('sets hour and minute on the same day with zero seconds', async () => {
    const onChange = vi.fn();
    render(<TimePicker aria-label="Execution time" value={dayjs('2026-03-04T09:00:42')} onChange={onChange} format="HH:mm" />);
    const input = screen.getByLabelText('Execution time');
    expect(input).toHaveValue('09:00');
    fireEvent.change(input, { target: { value: '17:45' } });
    fireEvent.blur(input);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(stamp(onChange.mock.lastCall?.[0])).toBe('2026-03-04 17:45:00');
  });

  it('asks only for the minute with format mm', async () => {
    const onChange = vi.fn();
    render(<TimePicker aria-label="Minute" value={dayjs('2026-03-04T09:00:00')} onChange={onChange} format="mm" />);
    await userEvent.type(screen.getByRole('combobox', { name: 'Minute' }), '35{Enter}');
    expect(stamp(onChange.mock.lastCall?.[0])).toBe('2026-03-04 09:35:00');
  });
});
