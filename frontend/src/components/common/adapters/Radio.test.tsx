import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Form } from '../form';
import { LegacyRadio } from './Radio';

vi.mock('@astryxdesign/core/RadioList', () => ({
  RadioList: ({ children, value, onChange, isDisabled, status, ...props }: any) => (
    <fieldset data-testid="astryx-radio-list" data-status={status?.type} aria-label={props['aria-label']} aria-disabled={isDisabled}>
      {children}
      <input type="hidden" value={value} disabled={isDisabled} />
      <button type="button" onClick={() => onChange?.('two')}>Choose second</button>
    </fieldset>
  ),
  RadioListItem: ({ label, value, isDisabled }: any) => <span data-value={value} aria-disabled={isDisabled}>{label}</span>,
}));

const choices = (onChange = vi.fn(), value = 'one') => (
  <LegacyRadio.Group value={value} onChange={onChange} aria-label="Choice">
    <LegacyRadio value="one">One</LegacyRadio>
    <LegacyRadio value="two">Two</LegacyRadio>
  </LegacyRadio.Group>
);

describe('LegacyRadio', () => {
  it('renders simple groups with Astryx and preserves options', () => {
    render(choices());
    expect(screen.getByTestId('astryx-radio-list')).toBeInTheDocument();
    expect(screen.getByText('One')).toBeInTheDocument();
    expect(screen.getByText('Two')).toBeInTheDocument();
  });

  it('maps selection back to the Ant Design event contract', () => {
    const onChange = vi.fn();
    render(choices(onChange));
    fireEvent.click(screen.getByRole('button', { name: 'Choose second' }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ target: { value: 'two' } }));
  });

  it('submits the selected value from Form.Item', async () => {
    const onFinish = vi.fn();
    const user = userEvent.setup();
    render(<Form onFinish={onFinish}><Form.Item name="choice"><LegacyRadio.Group aria-label="Choice"><LegacyRadio value="one">One</LegacyRadio><LegacyRadio value="two">Two</LegacyRadio></LegacyRadio.Group></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('button', { name: 'Choose second' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onFinish).toHaveBeenCalledWith({ choice: 'two' });
  });

  it('shows Form.Item validation and error status', async () => {
    const user = userEvent.setup();
    render(<Form><Form.Item name="choice" rules={[{ required: true, message: 'Required' }]}><LegacyRadio.Group aria-label="Choice"><LegacyRadio value="one">One</LegacyRadio><LegacyRadio value="two">Two</LegacyRadio></LegacyRadio.Group></Form.Item><button type="submit">Save</button></Form>);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Required')).toBeInTheDocument();
    expect(screen.getByTestId('astryx-radio-list')).toHaveAttribute('data-status', 'error');
  });

  it('maps disabled state', () => {
    render(<LegacyRadio.Group value="one" onChange={vi.fn()} disabled aria-label="Choice"><LegacyRadio value="one">One</LegacyRadio><LegacyRadio value="two">Two</LegacyRadio></LegacyRadio.Group>);
    expect(screen.getByTestId('astryx-radio-list')).toHaveAttribute('aria-disabled', 'true');
  });

  it('uses Ant Design for button groups and retains static Button', () => {
    render(<LegacyRadio.Group value="one" onChange={vi.fn()} buttonStyle="solid"><LegacyRadio.Button value="one">One</LegacyRadio.Button><LegacyRadio.Button value="two">Two</LegacyRadio.Button></LegacyRadio.Group>);
    expect(document.querySelector('.ant-radio-group')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-radio-list')).not.toBeInTheDocument();
  });

  it('uses Ant Design for groups with custom child composition', () => {
    render(<LegacyRadio.Group value="one" onChange={vi.fn()}><span><LegacyRadio value="one">One</LegacyRadio></span></LegacyRadio.Group>);
    expect(document.querySelector('.ant-radio-group')).toBeInTheDocument();
    expect(screen.queryByTestId('astryx-radio-list')).not.toBeInTheDocument();
  });
});
