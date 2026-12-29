import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../app/theme-provider';

const api = vi.hoisted(() => ({
  getEventSourceConfig: vi.fn(), upsertEventSourceConfig: vi.fn(), deleteEventSourceConfig: vi.fn(), testEventSourceConnection: vi.fn(),
  getEventSourceColumns: vi.fn(), getEventTypes: vi.fn(),
}));
vi.mock('../services/api', async (importOriginal) => ({ ...(await importOriginal<typeof import('../services/api')>()), ...api }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 33 }) }));
vi.mock('../hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => true }) }));
vi.mock('../components/common', async (importOriginal) => ({ ...(await importOriginal<any>()), PermissionGuard: ({ children }: any) => <>{children}</> }));

import { defaultsFor, fromFormValues, toFormValues, validateSource } from '../features/settings/EventSourceSettingsRoute';

async function renderRoute() {
  const { EventSourceSettingsRoute } = await import('../features/settings/EventSourceSettingsRoute');
  render(<ThemeProvider><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><EventSourceSettingsRoute /></MemoryRouter></QueryClientProvider></ThemeProvider>);
}

describe('event source form rules', () => {
  it('asks for what each source needs', () => {
    expect(validateSource({ type: 'mysql', useSharedPool: true })).toEqual({
      table: 'Table name is required',
      'columnMapping.id': 'Choose the column for Row ID',
      'columnMapping.orgId': 'Choose the column for Org ID',
      'columnMapping.eventType': 'Choose the column for Event type',
      'columnMapping.payload': 'Choose the column for Payload',
    });
    expect(validateSource({ type: 'mysql', useSharedPool: false, table: 't', columnMapping: { id: 'a', orgId: 'b', eventType: 'c', payload: 'd' } })).toEqual({ host: 'Host is required', user: 'Username is required', database: 'Database name is required' });
    expect(validateSource({ type: 'kafka', brokers: ' ' })).toEqual({ brokers: 'At least one broker is required', topic: 'Topic is required' });
    expect(validateSource({ type: 'hl7_mllp', host: '0.0.0.0', port: 2575, messageTypeMapping: '[1]' })).toEqual({ messageTypeMapping: 'Enter a valid JSON object' });
    expect(validateSource({ type: 'http_push' })).toEqual({});
    expect(validateSource({ type: 'none' })).toEqual({});
  });

  it('turns brokers into a list and drops dedicated credentials when the shared pool is used', () => {
    expect(fromFormValues({ type: 'kafka', brokers: 'a:9092, b:9092', topic: 'x' }).config).toEqual({ brokers: ['a:9092', 'b:9092'], topic: 'x' });
    expect(fromFormValues({ type: 'mysql', useSharedPool: true, host: 'old', password: 'old', table: 't' }).config).toEqual({ useSharedPool: true, table: 't' });
  });

  it('round-trips an HL7 source, keeping TLS defaults and the message mapping as JSON', () => {
    const saved = { host: '0.0.0.0', port: 2575, allowedSourceIps: ['10.0.0.1'], messageTypeMapping: { 'ORM^O01': 'ORDER' }, tls: { enabled: true } };
    const form = toFormValues('hl7_mllp', saved);
    expect(form.allowedSourceIps).toBe('10.0.0.1');
    expect(JSON.parse(form.messageTypeMapping)).toEqual({ 'ORM^O01': 'ORDER' });
    const back = fromFormValues(form).config;
    expect(back.allowedSourceIps).toEqual(['10.0.0.1']);
    expect(back.messageTypeMapping).toEqual({ 'ORM^O01': 'ORDER' });
    expect(back.tls).toMatchObject({ enabled: true, rejectUnauthorized: true });
    expect(defaultsFor('hl7_mllp')).toMatchObject({ host: '0.0.0.0', idleTimeoutMs: 30000 });
  });
});

describe('Event source settings (Astryx)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute('open'); };
    api.getEventTypes.mockResolvedValue(['ORDER_CREATED']);
    api.getEventSourceColumns.mockResolvedValue({ success: false });
  });

  it('starts with no source and says events are not ingested', async () => {
    api.getEventSourceConfig.mockRejectedValue({ statusCode: 404 });
    await renderRoute();
    expect(await screen.findByText(/No event source configured/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
  });

  it('offers Try again, not an empty form, when the saved source cannot be loaded', async () => {
    api.getEventSourceConfig.mockRejectedValueOnce(new Error('boom'));
    await renderRoute();
    expect(await screen.findByText('Could not load the event source')).toBeInTheDocument();
    expect(screen.queryByText('Not configured')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/^Source type/)).not.toBeInTheDocument();
    api.getEventSourceConfig.mockResolvedValue({ type: 'http_push', isActive: true, config: {} });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Active')).toBeInTheDocument();
  });

  it('does not save a changed running source whose test fails, unless the person insists', async () => {
    api.getEventSourceConfig.mockResolvedValue({ type: 'kafka', isActive: true, config: { brokers: ['k1.example.test:9092'], topic: 'events.test' } });
    api.testEventSourceConnection.mockResolvedValue({ success: false, error: 'Broker unreachable' });
    api.upsertEventSourceConfig.mockResolvedValue({});
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Not saved, because the test failed')).toBeInTheDocument();
    expect(screen.getByText(/Kafka consumer keeps running with its old settings/)).toBeInTheDocument();
    expect(api.upsertEventSourceConfig).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save anyway' }));
    const dialog = await screen.findByRole('alertdialog', { name: /Save although the test failed/ });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(api.upsertEventSourceConfig).toHaveBeenCalledTimes(1));
  });

  it('warns before typed values are lost, and says that None does not stop the running source', async () => {
    api.getEventSourceConfig.mockResolvedValue({ type: 'kafka', isActive: true, config: { brokers: ['k1.example.test:9092'], topic: 'events.test' } });
    await renderRoute();
    const pick = async (name: string) => {
      await userEvent.click(await screen.findByRole('combobox', { name: /Source type/ }));
      await userEvent.click(await screen.findByRole('option', { name }));
    };
    await userEvent.type(await screen.findByLabelText(/^Topic/), '.changed');
    await pick('None (no event source)');
    const dialog = await screen.findByRole('alertdialog', { name: /Discard what you typed/ });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Keep as is' }));
    expect(screen.getByLabelText(/^Topic/)).toHaveValue('events.test.changed');
    await pick('None (no event source)');
    await userEvent.click(within(await screen.findByRole('alertdialog', { name: /Discard what you typed/ })).getByRole('button', { name: 'Discard and switch' }));
    expect(await screen.findByText('Kafka consumer is still set up and running')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove configuration' })).toBeInTheDocument();
    expect(screen.queryByText(/No event source configured/)).not.toBeInTheDocument();
  });

  it('shows the saved source and saves a Kafka source after checking required fields', async () => {
    api.getEventSourceConfig.mockResolvedValue({ type: 'kafka', isActive: true, config: { brokers: ['k1.example.test:9092'], topic: 'events.test' }, updatedAt: '2026-12-01T10:00:00Z' });
    api.testEventSourceConnection.mockResolvedValue({ success: true, message: 'ok' });
    api.upsertEventSourceConfig.mockResolvedValue({});
    await renderRoute();
    expect((await screen.findAllByText('Kafka consumer')).length).toBeGreaterThan(0);
    const topic = await screen.findByLabelText(/^Topic/);
    await userEvent.clear(topic);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Topic is required')).toBeInTheDocument();
    expect(api.upsertEventSourceConfig).not.toHaveBeenCalled();
    await userEvent.type(topic, 'events.next');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.upsertEventSourceConfig).toHaveBeenCalledWith(33, { type: 'kafka', config: { brokers: ['k1.example.test:9092'], topic: 'events.next' } }));
    expect((await screen.findAllByText('Event source configuration saved')).length).toBeGreaterThan(0);
  });

  it('tests without saving, and shows a failure with its hint', async () => {
    api.getEventSourceConfig.mockResolvedValue({ type: 'kafka', isActive: true, config: { brokers: ['k1.example.test:9092'], topic: 'events.test' } });
    api.testEventSourceConnection.mockResolvedValue({ success: false, error: 'Broker unreachable', code: 'ECONNREFUSED', hint: 'Check the broker address.' });
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('Connection failed')).toBeInTheDocument();
    expect(screen.getByText('Check the broker address.')).toBeInTheDocument();
    expect(api.upsertEventSourceConfig).not.toHaveBeenCalled();
  });

  it('asks before removing the configuration', async () => {
    api.getEventSourceConfig.mockResolvedValue({ type: 'http_push', isActive: true, config: {} });
    api.deleteEventSourceConfig.mockResolvedValue({});
    await renderRoute();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove configuration' }));
    expect(await screen.findByText(/stops now and no new events arrive for this organization/)).toBeInTheDocument();
    expect(api.deleteEventSourceConfig).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(api.deleteEventSourceConfig).toHaveBeenCalledWith(33));
  });
});

describe('MySQL read delay', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getEventTypes.mockResolvedValue([]);
    api.getEventSourceColumns.mockResolvedValue({ success: false });
  });

  it('shows the saved delay and saves a changed one', async () => {
    api.getEventSourceConfig.mockResolvedValue({
      type: 'mysql', isActive: true, updatedAt: '2026-12-01T10:00:00Z',
      config: { useSharedPool: true, table: 'queue', sourceReadLagMs: 30000, columnMapping: { id: 'id', orgId: 'org', eventType: 'type', payload: 'message', timestamp: 'created_at' } },
    });
    api.testEventSourceConnection.mockResolvedValue({ success: true, message: 'ok' });
    api.upsertEventSourceConfig.mockResolvedValue({});
    await renderRoute();
    const delay = await screen.findByLabelText(/^Read delay/);
    expect(delay).toHaveValue('30000');
    await userEvent.clear(delay);
    await userEvent.type(delay, '10000');
    await userEvent.tab();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.upsertEventSourceConfig).toHaveBeenCalled());
    expect(JSON.stringify(api.upsertEventSourceConfig.mock.calls[0])).toContain('"sourceReadLagMs":10000');
  });
});
