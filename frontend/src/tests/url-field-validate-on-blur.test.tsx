import React, { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { Form } from '../components/common/form';
import { HttpConfigFields } from '../shared/integration-forms/http/HttpConfigFields';

const colors = { primary: { 600: '#1677ff' } } as any;
const spacing = { 2: '8px', 3: '12px', 4: '16px' } as any;

function Harness({ timeout = 10000 }: { timeout?: number }) {
  const [form] = Form.useForm();
  const [stored, setStored] = useState(timeout);
  return (
    <Form form={form} initialValues={{ timeout }} onValuesChange={(changed) => {
      if (typeof changed.timeout === 'number') setStored(changed.timeout);
    }}>
      <HttpConfigFields form={form} uiConfig={{} as any} mode="inbound" spacing={spacing} colors={colors} />
      <output data-testid="timeout-ms">{String(stored)}</output>
    </Form>
  );
}

describe('Target URL validation timing', () => {
  it('does not flag a half-typed URL until the field loses focus', async () => {
    render(<Harness />);
    const input = screen.getByPlaceholderText('https://api.example.com/integration');

    fireEvent.change(input, { target: { value: 'https://' } });
    await new Promise((r) => setTimeout(r, 600));
    expect(screen.queryByText('Must be a valid HTTPS URL')).not.toBeInTheDocument();

    fireEvent.blur(input);
    await waitFor(() => expect(screen.getByText('Must be a valid HTTPS URL')).toBeInTheDocument());
  });

  it('shows seconds and keeps the stored timeout in milliseconds, including fractional seconds', async () => {
    const { container } = render(<Harness timeout={1250} />);
    const timeout = screen.getByPlaceholderText('10') as HTMLInputElement;
    expect(timeout.value).toBe('1.25');
    fireEvent.change(timeout, { target: { value: '2.5' } });
    await waitFor(() => expect(container.querySelector('[data-testid="timeout-ms"]')).toHaveTextContent('2500'));
    expect(timeout.value).toBe('2.5');
  });
});
