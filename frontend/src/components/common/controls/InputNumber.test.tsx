import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Form } from '../form';
import { InputNumber, type InputNumberProps } from './InputNumber';
import { formatNumber, parseNumber, roundTo } from './numberText';

const Harness = ({ initial = null, onChange, ...props }: Omit<InputNumberProps, 'value'> & { initial?: number | string | null }) => {
  const [value, setValue] = useState<number | string | null | undefined>(initial);
  return <InputNumber aria-label="Amount" {...props} value={value} onChange={(next) => { setValue(next); onChange?.(next); }} />;
};
const field = () => screen.getByRole('spinbutton');

describe('InputNumber', () => {
  it('gives numbers while typing and null when emptied', async () => {
    const onChange = vi.fn();
    render(<Harness initial={3} onChange={onChange} />);
    fireEvent.change(field(), { target: { value: '45' } });
    expect(onChange).toHaveBeenLastCalledWith(45);
    await userEvent.clear(field());
    expect(onChange).toHaveBeenLastCalledWith(null);
    expect(field()).toHaveValue('');
  });

  it('keeps 0 as 0', () => {
    const onChange = vi.fn();
    render(<Harness initial={5} onChange={onChange} />);
    fireEvent.change(field(), { target: { value: '0' } });
    fireEvent.blur(field());
    expect(onChange.mock.calls).toEqual([[0]]);
    expect(field()).toHaveValue('0');
  });

  it('holds back an out-of-range number until the field is left, then clamps it', async () => {
    const onChange = vi.fn();
    render(<Harness initial={1000} min={500} max={60000} onChange={onChange} />);
    await userEvent.clear(field());
    onChange.mockClear();
    await userEvent.type(field(), '20');
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.tab();
    expect(onChange.mock.calls).toEqual([[500]]);
  });

  it('never rewrites a saved value nobody edited', () => {
    const onChange = vi.fn();
    render(<Harness initial={0} min={1} onChange={onChange} />);
    fireEvent.focus(field());
    fireEvent.blur(field());
    expect(onChange).not.toHaveBeenCalled();
    expect(field()).toHaveValue('0');
  });

  it('ignores text that is not a number', async () => {
    const onChange = vi.fn();
    render(<Harness initial={7} onChange={onChange} />);
    fireEvent.change(field(), { target: { value: 'abc' } });
    fireEvent.blur(field());
    expect(onChange).not.toHaveBeenCalled();
    expect(field()).toHaveValue('7');
  });

  it('keeps a decimal being typed and steps without binary drift', async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} step={0.1} min={0.1} />);
    await userEvent.type(field(), '1.20');
    expect(field()).toHaveValue('1.20');
    expect(onChange).toHaveBeenLastCalledWith(1.2);
    await userEvent.keyboard('{ArrowUp}{ArrowUp}');
    expect(onChange).toHaveBeenLastCalledWith(1.4);
    await userEvent.keyboard('{Shift>}{ArrowDown}{/Shift}');
    expect(onChange).toHaveBeenLastCalledWith(0.4);
  });

  it('gives whole numbers with precision 0', () => {
    const onChange = vi.fn();
    render(<Harness precision={0} onChange={onChange} />);
    fireEvent.change(field(), { target: { value: '1.6' } });
    expect(onChange).toHaveBeenLastCalledWith(2);
  });

  it('shows a number saved as text and follows outside changes', () => {
    const { rerender } = render(<InputNumber value="30" />);
    expect(field()).toHaveValue('30');
    rerender(<InputNumber value={undefined} addonAfter="ms" disabled />);
    expect(field()).toHaveValue('');
    expect(field()).toBeDisabled();
    expect(screen.getByText('ms')).toBeInTheDocument();
  });

  it('submits a clamped number when Enter is pressed in a form', async () => {
    const onFinish = vi.fn();
    render(
      <Form onFinish={onFinish} initialValues={{ retries: 3 }}>
        <Form.Item name="retries" label="Retries"><InputNumber max={10} /></Form.Item>
        <button type="submit">Save</button>
      </Form>
    );
    const input = screen.getByLabelText('Retries');
    await userEvent.clear(input);
    await userEvent.type(input, '99{Enter}');
    expect(onFinish).toHaveBeenCalledWith({ retries: 10 });
  });
});

describe('number text', () => {
  it('reads only finite decimal numbers', () => {
    expect(['1,000', '-2.5', '1e3', '.5', '', '-', '0x10', 'Infinity', '1.2.3'].map(parseNumber)).toEqual([1000, -2.5, 1000, 0.5, null, null, null, null, null]);
  });
  it('rounds in decimal', () => {
    expect(roundTo(1.005, 2)).toBe(1.01);
    expect(Object.is(roundTo(-0.2, 0), 0)).toBe(true);
    expect(formatNumber(2, 1)).toBe('2.0');
  });
});
