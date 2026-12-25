import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Form } from '../form';
import { Checkbox } from './Checkbox';
import { Radio } from './Radio';
import { Switch } from './Switch';

describe('Switch', () => {
  it('gives a boolean first and shows the words for its state', async () => {
    const onChange = vi.fn();
    const Harness = () => {
      const [on, setOn] = useState(false);
      return <Switch checked={on} onChange={(next) => { setOn(next); onChange(next); }} checkedChildren="ON" unCheckedChildren="OFF" />;
    };
    render(<Harness />);
    expect(screen.getByText('OFF')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('switch', { name: 'OFF' }));
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByText('ON', { selector: '.ui-switch__text' })).toBeInTheDocument();
  });

  it('round-trips booleans in a form and takes its label', async () => {
    const onFinish = vi.fn();
    render(
      <Form onFinish={onFinish} initialValues={{ on: true }}>
        <Form.Item name="on" label="Active" valuePropName="checked"><Switch /></Form.Item>
        <button type="submit">Save</button>
      </Form>
    );
    const control = screen.getByRole('switch', { name: 'Active' });
    expect(control).toBeChecked();
    await userEvent.click(control);
    await userEvent.click(screen.getByText('Save'));
    expect(onFinish).toHaveBeenCalledWith({ on: false });
  });
});

describe('Checkbox', () => {
  it('reports e.target.checked and is named by its content', async () => {
    const onChange = vi.fn();
    render(<Checkbox checked={false} onChange={(e) => onChange(e.target.checked)}><b>I agree</b></Checkbox>);
    await userEvent.click(screen.getByRole('checkbox', { name: 'I agree' }));
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('does nothing while disabled', async () => {
    const onChange = vi.fn();
    render(<Checkbox checked disabled onChange={onChange}>Fixed</Checkbox>);
    await userEvent.click(screen.getByRole('checkbox'));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Radio', () => {
  it.each([['numbers', 1, 2], ['booleans', true, false], ['text', 'x', 'y']])('keeps %s as they are', async (_name, first, second) => {
    const onChange = vi.fn();
    render(
      <Radio.Group aria-label="Mode" value={first} onChange={(e) => onChange(e.target.value)}>
        <div><Radio value={first}>First</Radio><Radio value={second}>Second</Radio></div>
      </Radio.Group>
    );
    expect(screen.getByRole('radio', { name: 'First' })).toBeChecked();
    await userEvent.click(screen.getByRole('radio', { name: 'Second' }));
    expect(onChange.mock.calls[0][0]).toBe(second);
  });

  it('draws buttons, honours disabled, and submits from a form', async () => {
    const onFinish = vi.fn();
    render(
      <Form onFinish={onFinish}>
        <Form.Item name="kind"><Radio.Group buttonStyle="solid"><Radio.Button value="a">A</Radio.Button><Radio.Button value="b" disabled>B</Radio.Button></Radio.Group></Form.Item>
        <button type="submit">Save</button>
      </Form>
    );
    expect(screen.getByRole('radio', { name: 'B' })).toBeDisabled();
    await userEvent.click(screen.getByText('A'));
    await userEvent.click(screen.getByText('Save'));
    expect(onFinish).toHaveBeenCalledWith({ kind: 'a' });
  });
});
