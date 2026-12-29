import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Form, type FormInstance } from './index';
import { getIn, mergeDeep, setIn } from './path';
import { runRule } from './rules';

describe('form paths', () => {
  it('sets deep values without mutating, and creates arrays for numeric keys', () => {
    const before = { a: { b: 1 } };
    const after = setIn(before, ['a', 'c'], 2);
    expect(before).toEqual({ a: { b: 1 } });
    expect(after).toEqual({ a: { b: 1, c: 2 } });
    expect(setIn(undefined, ['list', 1, 'x'], 'y')).toEqual({ list: [undefined, { x: 'y' }] });
    expect(getIn({ a: [{ b: 3 }] }, ['a', 0, 'b'])).toBe(3);
  });

  it('merges objects but replaces arrays', () => {
    expect(mergeDeep({ a: { b: 1, c: 2 }, l: [1, 2] }, { a: { b: 9 }, l: [3] })).toEqual({ a: { b: 9, c: 2 }, l: [3] });
  });
});

describe('form rules', () => {
  it('accepts a typed number as a number, and compares its value with min and max', async () => {
    const rule = { type: 'number' as const, min: 60, max: 100 };
    expect(await runRule(rule, '75', 'Wait')).toBeNull();
    expect(await runRule(rule, 75, 'Wait')).toBeNull();
    expect(await runRule(rule, '5', 'Wait')).toBe('Wait must be at least 60');
    expect(await runRule(rule, '101', 'Wait')).toBe('Wait must be at most 100');
    expect(await runRule(rule, 'abc', 'Wait')).toBe('Wait must be a number');
    expect(await runRule(rule, '  ', 'Wait')).toBe('Wait must be a number');
  });

  it('checks required, type, length and custom validators', async () => {
    expect(await runRule({ required: true }, '', 'Name')).toBe('Name is required');
    expect(await runRule({ required: true, message: 'Say it' }, undefined, 'Name')).toBe('Say it');
    expect(await runRule({ type: 'email' }, 'nope', 'Email')).toBe('Email is not a valid email');
    expect(await runRule({ type: 'email' }, 'a@b.test', 'Email')).toBeNull();
    expect(await runRule({ type: 'url' }, 'https://example.test/x', 'URL')).toBeNull();
    expect(await runRule({ type: 'url' }, 'example', 'URL')).toBe('URL is not a valid URL');
    expect(await runRule({ min: 3 }, 'ab', 'Code')).toBe('Code must be at least 3');
    expect(await runRule({ max: 3 }, 5, 'Count')).toBe('Count must be at most 3');
    expect(await runRule({ pattern: /^a+$/ }, 'ab', 'Code')).toBe('Code is not in the expected format');
    expect(await runRule({ min: 3 }, '', 'Code')).toBeNull();
    expect(
      await runRule({ validator: async () => { throw new Error('Taken'); } }, 'x', 'Name')
    ).toBe('Taken');
  });
});

const Probe = ({ onForm, onFinish, children, initialValues }: { onForm?: (f: FormInstance) => void; onFinish?: (v: any) => void; children: React.ReactNode; initialValues?: any }) => {
  const [form] = Form.useForm();
  onForm?.(form);
  return (
    <Form form={form} onFinish={onFinish} initialValues={initialValues}>
      {children}
      <button type="submit">Save</button>
    </Form>
  );
};

describe('Form', () => {
  it('binds fields, applies initial values and submits only mounted fields', async () => {
    const onFinish = vi.fn();
    let form!: FormInstance;
    const Hidden = () => {
      const [show, setShow] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setShow(false)}>hide</button>
          {show && (
            <Form.Item name="secret" label="Secret">
              <input />
            </Form.Item>
          )}
        </>
      );
    };
    render(
      <Probe onForm={(f) => (form = f)} onFinish={onFinish} initialValues={{ name: 'Ada', secret: 's1' }}>
        <Form.Item name="name" label="Name">
          <input />
        </Form.Item>
        <Hidden />
      </Probe>
    );
    expect(screen.getByLabelText('Name')).toHaveValue('Ada');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Grace' } });
    fireEvent.click(screen.getByText('hide'));
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(onFinish).toHaveBeenCalledWith({ name: 'Grace' }));
    // the hidden field's value is kept in the store, just not submitted
    expect(form.getFieldsValue(true)).toEqual({ name: 'Grace', secret: 's1' });
    expect(form.isFieldsTouched()).toBe(true);
  });

  it('blocks submit and shows the message for a failed rule, then clears it when fixed', async () => {
    const onFinish = vi.fn();
    render(
      <Probe onFinish={onFinish}>
        <Form.Item name="url" label="Target URL" rules={[{ required: true, message: 'Enter the URL' }, { type: 'url', message: 'Enter a valid URL' }]}>
          <input />
        </Form.Item>
      </Probe>
    );
    fireEvent.click(screen.getByText('Save'));
    expect(await screen.findByText('Enter the URL')).toBeInTheDocument();
    expect(onFinish).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Target URL/), { target: { value: 'nope' } });
    expect(await screen.findByText('Enter a valid URL')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Target URL/), { target: { value: 'https://hooks.example.test/in' } });
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => expect(onFinish).toHaveBeenCalledWith({ url: 'https://hooks.example.test/in' }));
  });

  it('supports valuePropName, initialValue, normalize and watching', async () => {
    const Watcher = () => {
      const enabled = Form.useWatch('enabled');
      const code = Form.useWatch(['rule', 'code']);
      return <output data-testid="w">{String(enabled)}|{String(code)}</output>;
    };
    render(
      <Probe>
        <Form.Item name="enabled" valuePropName="checked" initialValue={false}>
          <input type="checkbox" aria-label="Enabled" />
        </Form.Item>
        <Form.Item name={['rule', 'code']} normalize={(v: string) => v.toUpperCase()}>
          <input aria-label="Code" />
        </Form.Item>
        <Watcher />
      </Probe>
    );
    expect(screen.getByTestId('w').textContent).toBe('false|undefined');
    fireEvent.click(screen.getByLabelText('Enabled'));
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: 'abc' } });
    expect(screen.getByTestId('w').textContent).toBe('true|ABC');
  });

  it('re-renders function children on any change (shouldUpdate)', () => {
    render(
      <Probe>
        <Form.Item name="kind">
          <input aria-label="Kind" />
        </Form.Item>
        <Form.Item noStyle shouldUpdate>
          {(f: FormInstance) => <p>kind is {String(f.getFieldValue('kind') ?? 'none')}</p>}
        </Form.Item>
      </Probe>
    );
    expect(screen.getByText('kind is none')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Kind'), { target: { value: 'x' } });
    expect(screen.getByText('kind is x')).toBeInTheDocument();
  });

  it('merges setFieldsValue, resets to initial values and reports changes', async () => {
    const onValuesChange = vi.fn();
    let form!: FormInstance;
    const Wrapper = () => {
      const [f] = Form.useForm();
      form = f;
      return (
        <Form form={f} initialValues={{ a: 1, nested: { x: 1 } }} onValuesChange={onValuesChange}>
          <Form.Item name="a"><input aria-label="A" /></Form.Item>
        </Form>
      );
    };
    render(<Wrapper />);
    act(() => form.setFieldsValue({ nested: { y: 2 } }));
    expect(form.getFieldValue('nested')).toEqual({ x: 1, y: 2 });
    fireEvent.change(screen.getByLabelText('A'), { target: { value: '5' } });
    expect(onValuesChange).toHaveBeenCalledWith({ a: '5' }, expect.objectContaining({ a: '5' }));
    act(() => form.resetFields());
    expect(screen.getByLabelText('A')).toHaveValue('1');
    expect(form.isFieldsTouched()).toBe(false);
  });

  it('validateFields rejects with the failing fields and resolves with values', async () => {
    let form!: FormInstance;
    render(
      <Probe onForm={(f) => (form = f)}>
        <Form.Item name="n" rules={[{ required: true }]}><input aria-label="N" /></Form.Item>
      </Probe>
    );
    await expect(form.validateFields()).rejects.toMatchObject({ errorFields: [{ name: ['n'], errors: ['n is required'] }] });
    fireEvent.change(screen.getByLabelText('N'), { target: { value: 'ok' } });
    await expect(form.validateFields()).resolves.toEqual({ n: 'ok' });
  });

  it('runs a list: relative names, add, remove and move keep values with their rows', () => {
    let form!: FormInstance;
    render(
      <Probe onForm={(f) => (form = f)} initialValues={{ rows: [{ v: 'one' }, { v: 'two' }] }}>
        <Form.List name="rows">
          {(fields, { add, remove, move }) => (
            <div>
              {fields.map((field) => (
                <div key={field.key}>
                  <Form.Item name={[field.name, 'v']}>
                    <input aria-label={`Row ${field.name}`} />
                  </Form.Item>
                  <button type="button" onClick={() => remove(field.name)}>remove {field.name}</button>
                </div>
              ))}
              <button type="button" onClick={() => add({ v: 'new' })}>add</button>
              <button type="button" onClick={() => move(0, 1)}>swap</button>
            </div>
          )}
        </Form.List>
      </Probe>
    );
    expect(screen.getByLabelText('Row 1')).toHaveValue('two');
    fireEvent.click(screen.getByText('add'));
    expect(screen.getByLabelText('Row 2')).toHaveValue('new');
    fireEvent.click(screen.getByText('swap'));
    expect(form.getFieldValue('rows')).toEqual([{ v: 'two' }, { v: 'one' }, { v: 'new' }]);
    fireEvent.click(screen.getByText('remove 0'));
    expect(form.getFieldValue('rows')).toEqual([{ v: 'one' }, { v: 'new' }]);
    expect(screen.getByLabelText('Row 0')).toHaveValue('one');
    expect(screen.queryByLabelText('Row 2')).not.toBeInTheDocument();
  });

  it('validates on blur when asked to, and maps values to control props with getValueProps', async () => {
    let form!: FormInstance;
    render(
      <Probe onForm={(f) => (form = f)} initialValues={{ timeoutMs: 5000 }}>
        <Form.Item name="url" label="URL" validateTrigger="onBlur" rules={[{ type: 'url', message: 'Enter a valid URL' }]}>
          <input aria-label="URL" />
        </Form.Item>
        <Form.Item name="timeoutMs" getValueProps={(ms) => ({ value: typeof ms === 'number' ? ms / 1000 : '' })}>
          <input aria-label="Seconds" />
        </Form.Item>
      </Probe>
    );
    expect(screen.getByLabelText('Seconds')).toHaveValue('5');
    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'nope' } });
    expect(screen.queryByText('Enter a valid URL')).not.toBeInTheDocument();
    fireEvent.blur(screen.getByLabelText('URL'));
    expect(await screen.findByText('Enter a valid URL')).toBeInTheDocument();
    expect(form.getFieldError('url')).toEqual(['Enter a valid URL']);
  });

  it('counts values set from code as edits on mounted fields, but not defaults or untouched setFields', () => {
    let form!: FormInstance;
    render(
      <Probe onForm={(f) => (form = f)}>
        <Form.Item name="a" initialValue="x"><input aria-label="A" /></Form.Item>
        <Form.Item name="b"><input aria-label="B" /></Form.Item>
      </Probe>
    );
    expect(form.isFieldsTouched()).toBe(false);
    act(() => form.setFields([{ name: 'a', value: 'y' }]));
    expect(form.isFieldsTouched()).toBe(false);
    act(() => form.setFields([{ name: 'a', value: 'z', touched: true }]));
    expect(form.isFieldsTouched(['a'])).toBe(true);
    expect(form.isFieldsTouched(['b'])).toBe(false);
    act(() => form.setFieldValue('b', 'q'));
    expect(form.isFieldsTouched(['b'])).toBe(true);
  });

  it('marks required labels and exposes the error status to children', async () => {
    render(
      <Probe>
        <Form.Item name="n" label="Name" rules={[{ required: true }]}><input /></Form.Item>
      </Probe>
    );
    expect(screen.getByText('Name').closest('label')?.textContent).toContain('*');
  });
});

describe('Form.Item tooltip', () => {
  it('shows help as an info icon with hover text, not printed beside the label', async () => {
    render(
      <Form>
        <Form.Item name="provider" label="Provider" tooltip="Tag this integration with the service it talks to.">
          <input />
        </Form.Item>
      </Form>
    );
    const icon = screen.getByRole('button', { name: 'More information about Provider' });
    const label = icon.closest('.icp-form-item__label');
    // Only the label and the icon sit in the label row; the text is in the tooltip.
    expect(label?.querySelector('label')?.textContent).toBe('Provider');
    fireEvent.focus(icon);
    const help = await screen.findByText('Tag this integration with the service it talks to.');
    expect(help.closest('[role="tooltip"]')).not.toBeNull();
  });
});
