import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Form } from '../form';
import { LegacySwitch } from './Switch';

vi.mock('@astryxdesign/core/Switch', () => ({
  Switch: ({ label, value, onChange, isDisabled, status, id, ...props }: any) => (
    <label data-testid="astryx-switch" data-status={status?.type}>
      {label}<input {...props} id={id} type="checkbox" checked={value} disabled={isDisabled} onChange={(e) => onChange?.(e.target.checked, e)} />
    </label>
  ),
}));

describe('LegacySwitch', () => {
  it('renders with Astryx and keeps the accessible label', () => {
    render(<LegacySwitch aria-label="Enable feature" checked />);
    expect(screen.getByTestId('astryx-switch')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Enable feature' })).toBeChecked();
  });

  it('passes Ant Design change arguments', () => {
    const onChange = vi.fn();
    render(<LegacySwitch aria-label="Enable feature" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable feature' }));
    expect(onChange).toHaveBeenCalledWith(true, expect.objectContaining({ target: expect.any(HTMLInputElement) }));
  });

  it('submits the checked value from Form.Item', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Form onFinish={onFinish}><Form.Item name="enabled" valuePropName="checked"><LegacySwitch aria-label="Enabled" /></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('checkbox', { name: 'Enabled' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onFinish).toHaveBeenCalledWith({ enabled: true });
  });

  it('shows Form.Item validation and supplies an error status', async () => {
    const user = userEvent.setup();
    render(<Form><Form.Item name="enabled" valuePropName="checked" rules={[{ validator: (_, value) => value ? Promise.resolve() : Promise.reject(new Error('Required')) }]}><LegacySwitch aria-label="Enabled" /></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Required')).toBeInTheDocument();
    expect(screen.getByTestId('astryx-switch')).toHaveAttribute('data-status', 'error');
  });

  it('keeps the Form.Item label connected to the underlying control id', () => {
    render(<Form><Form.Item name="enabled" valuePropName="checked" label="Enabled"><LegacySwitch /></Form.Item></Form>);
    const checkbox = screen.getByRole('checkbox', { name: 'Enabled' });
    expect(checkbox).toHaveAttribute('id');
    expect(document.querySelector(`label[for="${checkbox.id}"]`)).toBeInTheDocument();
  });

  it('maps disabled state', () => {
    render(<LegacySwitch aria-label="Disabled" disabled />);
    expect(screen.getByRole('checkbox', { name: 'Disabled' })).toBeDisabled();
  });

  it('uses Ant Design for unsupported track labels', () => {
    render(<LegacySwitch checkedChildren="On" unCheckedChildren="Off" />);
    expect(document.querySelector('.ant-switch')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-switch')).not.toBeInTheDocument();
  });

  it('uses Ant Design for uncontrolled defaultChecked', () => {
    render(<LegacySwitch defaultChecked />);
    expect(document.querySelector('.ant-switch-checked')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-switch')).not.toBeInTheDocument();
  });

  it('uses Ant Design when the change handler consumes the Ant Design event object', () => {
    const onChange = vi.fn((_checked: boolean, _event: unknown) => undefined);
    render(<LegacySwitch onChange={onChange} />);
    expect(document.querySelector('.ant-switch')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-switch')).not.toBeInTheDocument();
  });
});
