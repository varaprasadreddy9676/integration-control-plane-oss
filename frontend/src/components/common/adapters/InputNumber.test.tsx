import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Form } from 'antd';
import { LegacyInputNumber } from './InputNumber';

describe('LegacyInputNumber', () => {
  it('renders through the Ant Design fallback', () => {
    render(<LegacyInputNumber aria-label="Retries" />);
    expect(document.querySelector('.ant-input-number')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Retries' })).toBeInTheDocument();
  });

  it('preserves numeric value and onChange contract', () => {
    const onChange = vi.fn();
    render(<LegacyInputNumber aria-label="Retries" value={3} onChange={onChange} />);
    expect(screen.getByRole('spinbutton', { name: 'Retries' })).toHaveValue('3');
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Retries' }), { target: { value: '4' } });
    expect(onChange).toHaveBeenCalledWith(4);
  });

  it('submits a number from Form.Item', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Form onFinish={onFinish}><Form.Item name="retries"><LegacyInputNumber /></Form.Item><button type="submit">Save</button></Form>);
    await user.type(screen.getByRole('spinbutton'), '4');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onFinish).toHaveBeenCalledWith({ retries: 4 });
  });

  it('shows Form.Item validation error styling', async () => {
    const user = userEvent.setup();
    render(<Form><Form.Item name="retries" rules={[{ required: true, message: 'Required' }]}><LegacyInputNumber /></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Required')).toBeInTheDocument();
    expect(document.querySelector('.ant-form-item-has-error .ant-input-number')).toBeInTheDocument();
  });

  it('maps disabled state', () => {
    render(<LegacyInputNumber aria-label="Retries" disabled />);
    expect(screen.getByRole('spinbutton', { name: 'Retries' })).toBeDisabled();
  });

  it('preserves numeric bounds, precision, steps, and addons through Ant Design', () => {
    render(<LegacyInputNumber aria-label="Timeout" min={1} max={10} step={0.5} precision={1} addonAfter="seconds" />);
    expect(document.querySelector('.ant-input-number')).toBeInTheDocument();
    expect(screen.getByText('seconds')).toBeInTheDocument();
  });
});
