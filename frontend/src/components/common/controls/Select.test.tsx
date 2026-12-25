import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { type ComponentProps, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Form } from '../form';
import { AutoComplete } from './AutoComplete';
import { Select } from './Select';

const fruit = [{ value: 'a', label: 'Apple' }, { value: 'b', label: 'Banana' }, { value: 'c', label: 'Cherry', disabled: true }];
type Props = ComponentProps<typeof Select>;

const Harness = ({ initial, onChange, ...props }: Props & { initial?: unknown }) => {
  const [value, setValue] = useState<unknown>(initial);
  return <Select aria-label="Pick" {...props} value={value} onChange={(next, option) => { setValue(next); onChange?.(next, option); }} />;
};
const box = () => screen.getByRole('combobox');
const labels = () => screen.queryAllByRole('option').map((option) => option.textContent);

describe('Select, one value', () => {
  it.each([
    ['numbers', 2, [{ value: 1, label: 'One' }, { value: 2, label: 'Two' }]],
    ['zero', 0, [{ value: 1, label: 'One' }, { value: 0, label: 'None' }]],
    ['false', false, [{ value: true, label: 'Yes' }, { value: false, label: 'No' }]],
    ['numeric text', '4', [{ value: '4', label: 'Four' }]],
  ])('keeps the type of %s', async (_name, expected, options) => {
    const onChange = vi.fn();
    render(<Harness options={options} onChange={onChange} />);
    await userEvent.click(box());
    const wanted = options.find((option) => option.value === expected)!;
    await userEvent.click(screen.getByRole('option', { name: wanted.label }));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe(expected);
    expect(onChange.mock.calls[0][1]).toBe(wanted);
    expect(box()).toHaveValue(wanted.label);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('does not take the text "1" for the number 1', () => {
    render(<Select value="1" options={[{ value: 1, label: 'One' }]} />);
    expect(box()).toHaveValue('1');
  });

  it('gives undefined when cleared', async () => {
    const onChange = vi.fn();
    render(<Harness initial="a" allowClear options={fruit} onChange={onChange} placeholder="Choose" />);
    await userEvent.click(screen.getByRole('button', { name: 'Clear Pick' }));
    expect(onChange).toHaveBeenCalledWith(undefined, undefined);
    expect(screen.getByText('Choose')).toBeInTheDocument();
    expect(box()).toHaveFocus();
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });

  it('opens on a bare click or a bare mousedown', () => {
    render(<Harness options={fruit} />);
    fireEvent.click(box());
    expect(labels()).toEqual(['Apple', 'Banana', 'Cherry']);
    fireEvent.mouseDown(document.body);
    expect(labels()).toEqual([]);
    fireEvent.mouseDown(box());
    expect(labels()).toHaveLength(3);
  });

  it('is fully usable from the keyboard and skips disabled options', async () => {
    const onChange = vi.fn();
    const outer = vi.fn();
    render(<div onKeyDown={(e) => e.key === 'Escape' && outer()}><Harness initial="a" options={fruit} onChange={onChange} /></div>);
    await userEvent.tab();
    await userEvent.keyboard('{ArrowDown}');
    expect(box()).toHaveAttribute('aria-expanded', 'true');
    expect(box().getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'Apple' }).id);
    await userEvent.keyboard('{Escape}');
    expect(box()).toHaveAttribute('aria-expanded', 'false');
    expect(outer).not.toHaveBeenCalled();
    await userEvent.keyboard('b{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('b', fruit[1]);
    await userEvent.keyboard('{Enter}{ArrowDown}{Enter}');
    expect(onChange).toHaveBeenLastCalledWith('a', fruit[0]);
  });

  it('does not report choosing the same value again', async () => {
    const onChange = vi.fn();
    render(<Harness initial="a" options={fruit} onChange={onChange} />);
    await userEvent.click(box());
    await userEvent.click(screen.getByRole('option', { name: 'Apple' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('searches by label or with the caller\'s own filter', async () => {
    const { rerender } = render(<Harness showSearch optionFilterProp="label" options={fruit} notFoundContent="Nothing" />);
    await userEvent.type(box(), 'BAN');
    expect(labels()).toEqual(['Banana']);
    await userEvent.type(box(), 'x');
    expect(screen.getByText('Nothing')).toBeInTheDocument();
    rerender(<Harness showSearch options={fruit} filterOption={(input, option) => option.value === input} />);
    await userEvent.clear(box());
    await userEvent.type(box(), 'a');
    expect(labels()).toEqual(['Apple']);
  });

  it('says it is loading until options arrive', () => {
    const { rerender } = render(<Harness loading options={[]} />);
    fireEvent.click(box());
    expect(screen.getByText('Loading…')).toBeInTheDocument();
    rerender(<Harness options={fruit} />);
    expect(labels()).toHaveLength(3);
  });

  it('reads Select.Option children and shows optionLabelProp in the closed field', async () => {
    const onChange = vi.fn();
    render(
      <Harness optionLabelProp="label" onChange={onChange}>
        {[1].map((n) => <Select.Option key={n} value={n} label="Short"><b>Long</b> description</Select.Option>)}
        <Select.OptGroup label="More"><Select.Option value="x">Plain</Select.Option></Select.OptGroup>
      </Harness>
    );
    await userEvent.click(box());
    expect(screen.getByText('More')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('option', { name: 'Long description' }));
    expect(onChange.mock.calls[0][0]).toBe(1);
    expect(box()).toHaveValue('Short');
  });

  it('follows a controlled open state', async () => {
    const onOpenChange = vi.fn();
    render(<Harness open={false} onOpenChange={onOpenChange} options={fruit} />);
    await userEvent.click(box());
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(labels()).toEqual([]);
  });

  it('works in a form: label, submit, error', async () => {
    const onFinish = vi.fn();
    render(
      <Form onFinish={onFinish}>
        <Form.Item name="fruit" label="Fruit" rules={[{ required: true, message: 'Required' }]}><Select options={fruit} /></Form.Item>
        <button type="submit">Save</button>
      </Form>
    );
    await userEvent.click(screen.getByText('Save'));
    expect(await screen.findByText('Required')).toBeInTheDocument();
    const input = screen.getByRole('combobox', { name: /^Fruit/ });
    expect(input).toHaveAttribute('aria-invalid', 'true');
    await userEvent.click(input);
    await userEvent.click(screen.getByTitle('Banana'));
    await userEvent.click(screen.getByText('Save'));
    expect(onFinish).toHaveBeenCalledWith({ fruit: 'b' });
  });

  it('cannot be opened while disabled', () => {
    render(<Harness disabled options={fruit} initial="a" allowClear />);
    fireEvent.click(box());
    expect(box()).toBeDisabled();
    expect(labels()).toEqual([]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Select, several values', () => {
  it('adds, removes and keeps numbers as numbers', async () => {
    const onChange = vi.fn();
    render(<Harness mode="multiple" options={[{ value: 1, label: 'One' }, { value: 2, label: 'Two' }]} onChange={onChange} allowClear />);
    await userEvent.click(box());
    await userEvent.click(screen.getByRole('option', { name: 'Two' }));
    await userEvent.click(screen.getByRole('option', { name: 'One' }));
    expect(onChange.mock.lastCall?.[0]).toEqual([2, 1]);
    await userEvent.click(screen.getByRole('button', { name: 'Remove Two' }));
    expect(onChange.mock.lastCall?.[0]).toEqual([1]);
    await userEvent.click(screen.getByRole('button', { name: 'Clear Pick' }));
    expect(onChange.mock.lastCall?.[0]).toEqual([]);
  });

  it('stops at maxCount and counts hidden tags', async () => {
    const onChange = vi.fn();
    render(<Harness mode="multiple" initial={['a', 'b']} maxCount={2} maxTagCount={1} options={[...fruit.slice(0, 2), { value: 'd', label: 'Date' }]} onChange={onChange} />);
    expect(screen.getByText('+ 1')).toBeInTheDocument();
    await userEvent.click(box());
    await userEvent.click(screen.getByRole('option', { name: 'Date' }));
    expect(onChange).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('option', { name: 'Apple' }));
    expect(onChange.mock.lastCall?.[0]).toEqual(['b']);
  });

  it('creates tags on Enter, on a separator, on paste and on leaving', async () => {
    const onChange = vi.fn();
    render(<Harness mode="tags" tokenSeparators={[',', ' ']} onChange={onChange} />);
    fireEvent.change(box(), { target: { value: 'not_found' } });
    fireEvent.keyDown(box(), { key: 'Enter' });
    expect(onChange.mock.lastCall?.[0]).toEqual(['not_found']);
    await userEvent.type(box(), '404,');
    expect(onChange.mock.lastCall?.[0]).toEqual(['not_found', '404']);
    await userEvent.click(box());
    await userEvent.paste('a, b,a');
    expect(onChange.mock.lastCall?.[0]).toEqual(['not_found', '404', 'a', 'b']);
    await userEvent.type(box(), 'last');
    await userEvent.tab();
    expect(onChange.mock.lastCall?.[0]).toEqual(['not_found', '404', 'a', 'b', 'last']);
    await userEvent.click(box());
    await userEvent.keyboard('{Backspace}');
    expect(onChange.mock.lastCall?.[0]).toEqual(['not_found', '404', 'a', 'b']);
  });

  it('uses the option\'s own value when a typed tag names one', async () => {
    const onChange = vi.fn();
    render(<Harness mode="tags" options={[{ value: 5, label: 'Five' }]} tokenSeparators={[',']} onChange={onChange} />);
    fireEvent.change(box(), { target: { value: '5,' } });
    expect(onChange.mock.lastCall?.[0]).toEqual([5]);
  });
});

describe('AutoComplete', () => {
  it('accepts any text, suggests, and clears to undefined', async () => {
    const onChange = vi.fn();
    render(
      <Form onValuesChange={(changed) => onChange(changed.provider)}>
        <Form.Item name="provider" label="Provider"><AutoComplete allowClear options={[{ value: 'Slack' }, { value: 'Twilio' }]} /></Form.Item>
      </Form>
    );
    const input = screen.getByRole('combobox', { name: 'Provider' });
    await userEvent.type(input, 'sl');
    expect(onChange).toHaveBeenLastCalledWith('sl');
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(1);
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(input).toHaveValue('Slack');
    await userEvent.click(screen.getByRole('button', { name: /^Clear/ }));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
    expect(input).toHaveValue('');
  });
});
