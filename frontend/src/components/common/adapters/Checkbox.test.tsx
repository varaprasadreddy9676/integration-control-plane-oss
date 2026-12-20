import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Form } from '../form';
import { LegacyCheckbox } from './Checkbox';

vi.mock('@astryxdesign/core/CheckboxInput', () => ({
  CheckboxInput: ({ label, value, onChange, isDisabled, status, id, ...props }: any) => (
    <label data-testid="astryx-checkbox" data-status={status?.type}>
      {label}<input {...props} id={id} type="checkbox" checked={value} disabled={isDisabled} onChange={(e) => onChange?.(e.target.checked, e)} />
    </label>
  ),
}));

describe('LegacyCheckbox', () => {
  it('renders with Astryx and preserves the checked state', () => {
    render(<LegacyCheckbox checked>Accept</LegacyCheckbox>);
    expect(screen.getByTestId('astryx-checkbox')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Accept' })).toBeChecked();
  });

  it('preserves the Ant Design event contract', () => {
    const onChange = vi.fn();
    render(<LegacyCheckbox checked={false} onChange={onChange}>Accept</LegacyCheckbox>);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Accept' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ target: expect.any(HTMLInputElement) }));
  });

  it('submits the checked value from Form.Item', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Form onFinish={onFinish}><Form.Item name="accepted" valuePropName="checked"><LegacyCheckbox>Accept</LegacyCheckbox></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('checkbox', { name: 'Accept' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onFinish).toHaveBeenCalledWith({ accepted: true });
  });

  it('shows Form.Item validation and applies an error status', async () => {
    const user = userEvent.setup();
    render(<Form><Form.Item name="accepted" valuePropName="checked" rules={[{ validator: (_, value) => value ? Promise.resolve() : Promise.reject(new Error('Required')) }]}><LegacyCheckbox>Accept</LegacyCheckbox></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Required')).toBeInTheDocument();
    expect(screen.getByTestId('astryx-checkbox')).toHaveAttribute('data-status', 'error');
  });

  it('keeps the Form.Item label connected to the underlying control id', () => {
    render(<Form><Form.Item name="accepted" valuePropName="checked" label="Accept"><LegacyCheckbox>Accept</LegacyCheckbox></Form.Item></Form>);
    const checkbox = screen.getByRole('checkbox');
    expect(checkbox).toHaveAttribute('id');
    expect(document.querySelector(`label[for="${checkbox.id}"]`)).toBeInTheDocument();
  });

  it('maps disabled state', () => {
    render(<LegacyCheckbox checked disabled>Accept</LegacyCheckbox>);
    expect(screen.getByRole('checkbox', { name: 'Accept' })).toBeDisabled();
  });

  it('uses Ant Design for grouped checkboxes and static Group API', () => {
    render(<LegacyCheckbox.Group options={[{ label: 'One', value: 'one' }]} value={[]} />);
    expect(document.querySelector('.ant-checkbox-group')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-checkbox')).not.toBeInTheDocument();
  });

  it('uses Ant Design for rich ReactNode labels', () => {
    render(<LegacyCheckbox checked><span><strong>Accept</strong> terms</span></LegacyCheckbox>);
    expect(document.querySelector('.ant-checkbox-wrapper')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-checkbox')).not.toBeInTheDocument();
  });

  it('uses Ant Design for uncontrolled checked state', () => {
    render(<LegacyCheckbox defaultChecked>Accept</LegacyCheckbox>);
    expect(document.querySelector('.ant-checkbox-checked')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-checkbox')).not.toBeInTheDocument();
  });
});
