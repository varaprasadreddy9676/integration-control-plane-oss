import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '../app/theme-provider';

const plugins = [
  {
    type: 'slack',
    name: 'Slack',
    description: 'Post alerts to a Slack channel.',
    fields: [
      {
        key: 'webhookUrl',
        label: 'Slack webhook URL',
        type: 'secret',
        required: true,
        pattern: '^https://hooks\\.slack\\.com/services/',
        patternMessage: 'Slack webhook URLs start with https://hooks.slack.com/services/',
      },
    ],
  },
  {
    type: 'email',
    name: 'Email',
    description: 'Email alerts.',
    fields: [{ key: 'recipients', label: 'Recipients', type: 'list', required: true }],
  },
];
plugins.push({
  type: 'inbound-integration',
  name: 'Inbound integration',
  description: 'Hand each alert to one of your inbound integrations.',
  fields: [{ key: 'integrationId', label: 'Inbound integration', type: 'integration', direction: 'INBOUND', required: true }],
} as any);

const events = [
  { type: 'INTEGRATION_DELIVERY_FAILING', label: 'An integration starts failing every delivery' },
  { type: 'INTEGRATION_DELIVERY_RECOVERED', label: 'A failing integration recovers' },
];

const mockApi = {
  getAlertChannelPlugins: vi.fn(),
  listAlertChannels: vi.fn(),
  createAlertChannel: vi.fn(),
  updateAlertChannel: vi.fn(),
  deleteAlertChannel: vi.fn(),
  testAlertChannel: vi.fn(),
  getInboundIntegrations: vi.fn(),
};
vi.mock('../services/api', () => mockApi);

async function renderCard() {
  const { AlertChannelsCard } = await import('../features/settings/components/AlertChannelsCard');
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <AlertChannelsCard />
      </ThemeProvider>
    </QueryClientProvider>
  );
}

describe('AlertChannelsCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.removeAttribute('open'); };
    mockApi.getAlertChannelPlugins.mockResolvedValue({ plugins, events });
    mockApi.listAlertChannels.mockResolvedValue([]);
  });

  it('invites adding a channel when there are none', async () => {
    await renderCard();
    expect(await screen.findByText(/No alert channels yet/)).toBeInTheDocument();
  });

  it('offers retry when channels cannot be loaded', async () => {
    mockApi.listAlertChannels.mockRejectedValueOnce(new Error('Network unavailable')).mockResolvedValueOnce([]);
    await renderCard();

    expect(await screen.findByText('Could not load alert channels')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(mockApi.listAlertChannels).toHaveBeenCalledTimes(2));
    expect(await screen.findByText('No alert channels yet')).toBeInTheDocument();
  });

  it('adds a channel with a form built from the plugin’s fields', async () => {
    mockApi.createAlertChannel.mockResolvedValue({ id: 'c1' });
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: /Add channel/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Slack/ }));
    fireEvent.change(screen.getByLabelText(/^Slack webhook URL/), { target: { value: 'https://hooks.slack.com/services/T/B/X' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save channel' }));

    await waitFor(() =>
      expect(mockApi.createAlertChannel).toHaveBeenCalledWith({
        type: 'slack',
        name: 'Slack',
        enabled: true,
        events: ['INTEGRATION_DELIVERY_FAILING', 'INTEGRATION_DELIVERY_RECOVERED'],
        config: { webhookUrl: 'https://hooks.slack.com/services/T/B/X' },
      })
    );
  });

  it('shows each channel’s last result and sends a test', async () => {
    mockApi.listAlertChannels.mockResolvedValue([
      {
        id: 'c1',
        type: 'email',
        name: 'On-call',
        enabled: true,
        events: ['INTEGRATION_DELIVERY_FAILING'],
        config: { recipients: ['ops@example.com'] },
        lastResult: { ok: false, at: '2026-10-21T10:00:00Z', error: 'Email service not configured' },
      },
    ]);
    mockApi.testAlertChannel.mockResolvedValue({ ok: true });
    await renderCard();

    expect(await screen.findByText('On-call')).toBeInTheDocument();
    expect(screen.getByText(/Email service not configured/)).toBeInTheDocument();
    expect(screen.getByText('1 of 2 alerts')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(document.querySelector('.ant-tag')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Send test to On-call' }));
    await waitFor(() => expect(mockApi.testAlertChannel).toHaveBeenCalledWith('c1'));
  });

  it('turns a channel off and on with its switch', async () => {
    mockApi.listAlertChannels.mockResolvedValue([
      { id: 'c1', type: 'slack', name: 'Ops', enabled: true, events: [], config: { webhookUrl: '********' }, lastResult: null },
    ]);
    mockApi.updateAlertChannel.mockResolvedValue({});
    await renderCard();
    fireEvent.click(await screen.findByRole('switch', { name: 'Ops enabled' }));
    await waitFor(() => expect(mockApi.updateAlertChannel).toHaveBeenCalledWith('c1', { enabled: false }));
  });

  it('routes alerts through an inbound integration picked from a list', async () => {
    mockApi.getInboundIntegrations.mockResolvedValue([
      { id: '507f1f77bcf86cd799439011', name: 'Alert forwarder', type: 'alert-forwarder' },
    ]);
    mockApi.createAlertChannel.mockResolvedValue({ id: 'c2' });
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: /Add channel/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Inbound integration/ }));

    fireEvent.click(await screen.findByRole('combobox', { name: /^Inbound integration/ }));
    fireEvent.click(await screen.findByText('Alert forwarder'));
    fireEvent.click(screen.getByRole('button', { name: 'Save channel' }));

    await waitFor(() =>
      expect(mockApi.createAlertChannel).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'inbound-integration',
          name: 'Alert forwarder',
          config: { integrationId: '507f1f77bcf86cd799439011' },
        })
      )
    );
  });

  it('says what is wrong before a channel is saved', async () => {
    mockApi.createAlertChannel.mockResolvedValue({ id: 'c3' });
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: /Add channel/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Slack/ }));
    fireEvent.change(screen.getByLabelText(/^Slack webhook URL/), { target: { value: 'http://nope.example.test' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save channel' }));
    expect(await screen.findByText('Slack webhook URLs start with https://hooks.slack.com/services/')).toBeInTheDocument();
    expect(mockApi.createAlertChannel).not.toHaveBeenCalled();
  });

  it('asks before removing a channel', async () => {
    mockApi.listAlertChannels.mockResolvedValue([{ id: 'c1', type: 'slack', name: 'Ops', enabled: true, events: [], config: {}, lastResult: null }]);
    mockApi.deleteAlertChannel.mockResolvedValue({});
    await renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Ops' }));
    expect(await screen.findByText('Alerts will no longer be sent here.')).toBeInTheDocument();
    expect(mockApi.deleteAlertChannel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(mockApi.deleteAlertChannel).toHaveBeenCalledWith('c1'));
  });

  it('validates by the rules the channel type declares', async () => {
    const { validateChannelForm, channelBody } = await import('../features/settings/components/AlertChannelsCard');
    const form = { name: '', enabled: true, events: [], config: {} };
    expect(validateChannelForm(plugins[1] as any, form)).toEqual({ recipients: 'Recipients is required', events: 'Pick at least one alert' });
    expect(channelBody(plugins[1] as any, { ...form, events: ['A'], config: { recipients: 'a@example.test', other: 'x' } })).toEqual({ name: 'Email', enabled: true, events: ['A'], config: { recipients: 'a@example.test' } });
  });
});
