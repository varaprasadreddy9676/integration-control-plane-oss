import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Form } from '../form';
import { LegacySelect } from './Select';

vi.mock('@astryxdesign/core/Selector', () => ({
  Selector: ({ label, options, value, onChange, isDisabled, isLoading, status, hasSearch, hasClear, emptyText, size, containerClassName, containerStyle }: any) => (
    <div data-testid="astryx-selector" data-status={status?.type} data-search={hasSearch} data-clear={hasClear} data-loading={isLoading} data-size={size} className={containerClassName} style={containerStyle}>
      <label>{label}<button type="button" role="combobox" aria-label={label} disabled={isDisabled}>{value ?? 'Select'}</button></label>
      <ul>{options.map((option: any) => <li key={option.value || option.type}>{option.label || option.title}</li>)}</ul>
      <span>{emptyText}</span>
      <button type="button" onClick={() => onChange?.(options[1]?.value ?? 'two')}>Choose second</button>
    </div>
  ),
}));

const options = [{ value: 'one', label: 'One' }, { value: 'two', label: 'Two' }];

describe('LegacySelect', () => {
  it('renders simple option lists with Astryx', () => {
    render(<LegacySelect aria-label="Choice" options={options} value="one" onChange={vi.fn()} />);
    expect(screen.getByTestId('astryx-selector')).toBeInTheDocument();
    expect(screen.getByText('One')).toBeInTheDocument();
    expect(screen.getByText('Two')).toBeInTheDocument();
  });

  it('maps numeric values through the string-based Astryx API', () => {
    const onChange = vi.fn();
    render(<LegacySelect aria-label="Choice" options={[{ value: 1, label: 'One' }, { value: 2, label: 'Two' }]} value={1} onChange={onChange} />);
    screen.getByRole('button', { name: 'Choose second' }).click();
    expect(onChange).toHaveBeenCalledWith(2);
  });

  it('submits the selected value from Form.Item', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Form onFinish={onFinish}><Form.Item name="choice"><LegacySelect aria-label="Choice" options={options} /></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('button', { name: 'Choose second' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onFinish).toHaveBeenCalledWith({ choice: 'two' });
  });

  it('shows Form.Item validation and error status', async () => {
    const user = userEvent.setup();
    render(<Form><Form.Item name="choice" rules={[{ required: true, message: 'Required' }]}><LegacySelect aria-label="Choice" options={options} /></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Required')).toBeInTheDocument();
    expect(screen.getByTestId('astryx-selector')).toHaveAttribute('data-status', 'error');
  });

  it('maps disabled, search, and clear props', () => {
    render(<LegacySelect aria-label="Choice" options={options} disabled showSearch allowClear />);
    expect(screen.getByRole('combobox', { name: 'Choice' })).toBeDisabled();
    expect(screen.getByTestId('astryx-selector')).toHaveAttribute('data-search', 'true');
    expect(screen.getByTestId('astryx-selector')).toHaveAttribute('data-clear', 'true');
  });

  it('maps loading state and size', () => {
    render(<LegacySelect aria-label="Choice" options={options} loading size="large" notFoundContent="Nothing found" />);
    expect(screen.getByTestId('astryx-selector')).toHaveAttribute('data-loading', 'true');
    expect(screen.getByTestId('astryx-selector')).toHaveAttribute('data-size', 'lg');
    expect(screen.getByText('Nothing found')).toBeInTheDocument();
  });

  it('maps className and style to the Astryx field container', () => {
    render(<LegacySelect aria-label="Choice" options={options} className="console-width-full" style={{ width: '100%' }} />);
    expect(screen.getByTestId('astryx-selector')).toHaveClass('console-width-full');
    expect(screen.getByTestId('astryx-selector')).toHaveStyle({ width: '100%' });
  });

  it('falls back for tags mode and token separators', () => {
    render(<LegacySelect mode="tags" tokenSeparators={[',']} options={options} />);
    expect(document.querySelector('.ant-select')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-selector')).not.toBeInTheDocument();
  });

  it('falls back for custom filtering props', () => {
    render(<LegacySelect options={options} showSearch optionFilterProp="label" filterOption={() => true} />);
    expect(document.querySelector('.ant-select')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-selector')).not.toBeInTheDocument();
  });

  it('falls back for controlled popup state', () => {
    render(<LegacySelect options={options} open onOpenChange={vi.fn()} />);
    expect(document.querySelector('.ant-select')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-selector')).not.toBeInTheDocument();
  });

  it.each([
    ['maximum tag count', { maxTagCount: 2 }],
    ['maximum count', { maxCount: 2 }],
    ['custom option label property', { optionLabelProp: 'label' }],
    ['custom suffix icon', { suffixIcon: <span>arrow</span> }],
  ])('falls back for %s', (_name, props) => {
    render(<LegacySelect options={options} {...props as any} />);
    expect(document.querySelector('.ant-select')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-selector')).not.toBeInTheDocument();
  });

  it('falls back when the change handler consumes the Ant Design option argument', () => {
    const onChange = vi.fn((_value: unknown, _option: unknown) => undefined);
    render(<LegacySelect options={options} onChange={onChange} />);
    expect(document.querySelector('.ant-select')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-selector')).not.toBeInTheDocument();
  });

  it('keeps a Form.Item label connected by falling back to Ant Design', () => {
    render(<Form><Form.Item name="choice" label="Choice"><LegacySelect options={options} /></Form.Item></Form>);
    expect(screen.getByRole('combobox', { name: 'Choice' })).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-selector')).not.toBeInTheDocument();
  });

  it('falls back for Select.Option children and preserves the static member', () => {
    render(<LegacySelect><LegacySelect.Option value="one">One</LegacySelect.Option></LegacySelect>);
    expect(document.querySelector('.ant-select')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-selector')).not.toBeInTheDocument();
  });

  it('falls back when an option label is a custom ReactNode', () => {
    render(<LegacySelect options={[{ value: 'one', label: <strong>One</strong> }]} />);
    expect(document.querySelector('.ant-select')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-selector')).not.toBeInTheDocument();
  });
});
