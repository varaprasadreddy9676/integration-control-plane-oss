import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Form } from '../form';
import { Input } from './Input';

describe('Input', () => {
  it('hands callers the native change event', () => {
    const onChange = vi.fn();
    render(<Input aria-label="Name" value="Ada" onChange={(e) => onChange(e.target.value)} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Grace' } });
    expect(onChange).toHaveBeenCalledWith('Grace');
  });

  it('shows an undefined value as empty, not as the last text', () => {
    const { rerender } = render(<Input aria-label="Name" value="Ada" onChange={vi.fn()} />);
    rerender(<Input aria-label="Name" value={undefined} onChange={vi.fn()} />);
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('clears through onChange and returns focus', async () => {
    const Harness = () => {
      const [value, setValue] = useState<string | undefined>('abc');
      return <Input aria-label="Client" allowClear value={value} onChange={(e) => setValue(e.target.value || undefined)} />;
    };
    render(<Harness />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear Client' }));
    expect(screen.getByRole('textbox')).toHaveValue('');
    expect(screen.getByRole('textbox')).toHaveFocus();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('works uncontrolled and exposes the input through ref', async () => {
    const ref = createRef<HTMLInputElement>();
    render(<Input ref={ref} aria-label="Name" defaultValue="a" />);
    ref.current?.focus();
    await userEvent.keyboard('b');
    expect(ref.current).toHaveValue('ab');
  });

  it('draws prefix, suffix and addons, and passes native attributes on', () => {
    render(<Input aria-label="Size" prefix="P" suffix="MB" addonBefore="max" addonAfter="total" type="number" min={0} maxLength={6} className="mine" />);
    for (const text of ['P', 'MB', 'max', 'total']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.getByRole('spinbutton')).toHaveAttribute('min', '0');
    expect(screen.getByRole('spinbutton')).toHaveAttribute('maxlength', '6');
    expect(document.querySelectorAll('.mine')).toHaveLength(1);
  });

  it('submits from a form and marks a failed field invalid', async () => {
    const onFinish = vi.fn();
    render(
      <Form onFinish={onFinish}>
        <Form.Item name="name" label="Name" rules={[{ required: true, message: 'Required' }]}><Input /></Form.Item>
        <button type="submit">Save</button>
      </Form>
    );
    await userEvent.click(screen.getByText('Save'));
    expect(await screen.findByText('Required')).toBeInTheDocument();
    const input = screen.getByLabelText(/^Name/);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await userEvent.type(input, 'Ada{Enter}');
    expect(onFinish).toHaveBeenCalledWith({ name: 'Ada' });
  });
});

describe('Input.Password', () => {
  it('shows and hides the text', async () => {
    render(<Input.Password aria-label="Secret" value="x" onChange={vi.fn()} />);
    expect(screen.getByLabelText('Secret')).toHaveAttribute('type', 'password');
    await userEvent.click(screen.getByRole('button', { name: 'Show characters' }));
    expect(screen.getByLabelText('Secret')).toHaveAttribute('type', 'text');
  });

  it('lets the caller decide whether to reveal', async () => {
    const onVisibleChange = vi.fn();
    render(
      <Input.Password aria-label="Secret" visibilityToggle={{ visible: false, onVisibleChange }} iconRender={(visible) => <i>{visible ? 'open' : 'shut'}</i>} />
    );
    await userEvent.click(screen.getByText('shut'));
    expect(onVisibleChange).toHaveBeenCalledWith(true);
    expect(screen.getByLabelText('Secret')).toHaveAttribute('type', 'password');
  });
});

describe('Input.TextArea', () => {
  it('keeps text and native limits, with or without autoSize', () => {
    const onChange = vi.fn();
    const { rerender } = render(<Input.TextArea aria-label="Notes" rows={4} maxLength={300} value="a" onChange={(e) => onChange(e.target.value)} />);
    const area = screen.getByRole('textbox', { name: 'Notes' });
    expect(area).toHaveAttribute('rows', '4');
    expect(area).toHaveAttribute('maxlength', '300');
    fireEvent.change(area, { target: { value: 'a\nb' } });
    expect(onChange).toHaveBeenCalledWith('a\nb');
    rerender(<Input.TextArea aria-label="Notes" autoSize={{ minRows: 2, maxRows: 4 }} value={undefined} />);
    expect(area).toHaveAttribute('rows', '2');
    expect(area).toHaveValue('');
  });
});
