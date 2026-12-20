import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Form } from '../form';
import { LegacyInput } from './Input';

vi.mock('@astryxdesign/core/TextInput', () => ({
  TextInput: ({ label, value, onChange, isDisabled, status, id, ...props }: any) => (
    <label data-testid="astryx-input" data-status={status?.type}>
      {label}<input {...props} id={id} value={value} disabled={isDisabled} onChange={(e) => onChange?.(e.target.value, e)} />
    </label>
  ),
}));
vi.mock('@astryxdesign/core/TextArea', () => ({
  TextArea: ({ label, value, onChange, isDisabled, status, id, ...props }: any) => (
    <label data-testid="astryx-textarea" data-status={status?.type}>
      {label}<textarea {...props} id={id} value={value} disabled={isDisabled} onChange={(e) => onChange?.(e.target.value, e)} />
    </label>
  ),
}));

describe('LegacyInput', () => {
  it('renders standard text fields with Astryx', () => {
    render(<LegacyInput aria-label="Name" placeholder="Name" value="" onChange={vi.fn()} />);
    expect(screen.getByTestId('astryx-input')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveAttribute('placeholder', 'Name');
  });

  it('preserves the event-shaped onChange contract', () => {
    const onChange = vi.fn();
    render(<LegacyInput aria-label="Name" value="Ada" onChange={onChange} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), { target: { value: 'Grace' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ target: expect.any(HTMLInputElement) }));
  });

  it('submits a value from Form.Item', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Form onFinish={onFinish}><Form.Item name="name" label="Name"><LegacyInput /></Form.Item><button type="submit">Save</button></Form>);
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onFinish).toHaveBeenCalledWith({ name: 'Ada' });
  });

  it('shows Form.Item error and Astryx error status', async () => {
    const user = userEvent.setup();
    render(<Form><Form.Item name="name" rules={[{ required: true, message: 'Required' }]}><LegacyInput aria-label="Name" /></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Required')).toBeInTheDocument();
    expect(screen.getByTestId('astryx-input')).toHaveAttribute('data-status', 'error');
  });

  it('maps disabled state', () => {
    render(<LegacyInput aria-label="Name" disabled />);
    expect(screen.getByRole('textbox', { name: 'Name' })).toBeDisabled();
  });

  it('renders TextArea through Astryx and preserves its event contract', () => {
    const onChange = vi.fn();
    render(<LegacyInput.TextArea aria-label="Notes" rows={4} value="text" onChange={onChange} />);
    expect(screen.getByTestId('astryx-textarea')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Notes' })).toHaveAttribute('rows', '4');
    fireEvent.change(screen.getByRole('textbox', { name: 'Notes' }), { target: { value: 'updated' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ target: expect.any(HTMLTextAreaElement) }));
  });

  it('uses Ant Design for TextArea autoSize behavior', () => {
    render(<LegacyInput.TextArea autoSize={{ minRows: 2, maxRows: 4 }} />);
    expect(document.querySelector('.ant-input')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-textarea')).not.toBeInTheDocument();
  });

  it('uses Ant Design for custom input addons', () => {
    render(<LegacyInput addonAfter="ms" aria-label="Delay" />);
    expect(document.querySelector('.ant-input-group-addon')).toHaveTextContent('ms');
    expect(screen.queryByTestId('astryx-input')).not.toBeInTheDocument();
  });

  it('uses Ant Design for native className and style semantics', () => {
    render(<LegacyInput className="native-input-style" style={{ color: 'red' }} />);
    expect(document.querySelector('.ant-input.native-input-style')).toHaveStyle({ color: 'rgb(255, 0, 0)' });
    expect(screen.queryByTestId('astryx-input')).not.toBeInTheDocument();
  });

  it.each([
    ['numeric type', { type: 'number' }],
    ['native maxLength', { maxLength: 12 }],
    ['prefix render tree', { prefix: <span>prefix</span> }],
    ['suffix render tree', { suffix: <span>suffix</span> }],
    ['addonBefore', { addonBefore: 'https://' }],
  ])('uses Ant Design for unsupported %s props', (_name, props) => {
    render(<LegacyInput {...props as any} />);
    expect(document.querySelector('.ant-input')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-input')).not.toBeInTheDocument();
  });

  it('uses Ant Design for Password visibility behavior', () => {
    render(<LegacyInput.Password aria-label="Password" />);
    expect(document.querySelector('.ant-input-password')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-input')).not.toBeInTheDocument();
  });

  it('uses Ant Design for Search onSearch callbacks', () => {
    render(<LegacyInput.Search aria-label="Search" onSearch={vi.fn()} />);
    expect(document.querySelector('.ant-input-search')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-input')).not.toBeInTheDocument();
  });

  it('maps TextArea showCount with maxLength', () => {
    render(<LegacyInput.TextArea maxLength={50} showCount value="" onChange={vi.fn()} />);
    expect(screen.getByTestId('astryx-textarea')).toBeInTheDocument();
  });
});
