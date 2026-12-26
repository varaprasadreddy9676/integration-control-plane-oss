import { LoadingState } from '@/components/common/ConsoleStates';
import { useState } from 'react';
import type { CSSProperties } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxList, CheckboxListItem } from '@astryxdesign/core/CheckboxList';
import { Dialog } from '@astryxdesign/core/Dialog';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs from 'dayjs';
import {
  createAlertChannel,
  deleteAlertChannel,
  getAlertChannelPlugins,
  getInboundIntegrations,
  listAlertChannels,
  testAlertChannel,
  updateAlertChannel,
  type AlertChannel,
  type AlertChannelField,
  type AlertChannelPlugin,
} from '../../../services/api';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { StatePanel } from '../../../components/common/StatePanel';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { useNotify } from '../../../hooks/useNotify';
import { RelativeTime } from '../../../components/common/RelativeTime';

const CHANNELS_KEY = ['alert-channels'];

export interface ChannelForm {
  name: string;
  enabled: boolean;
  events: string[];
  config: Record<string, string>;
}

/** What is wrong with each field, by the rules the channel type declares. Empty when the form can be saved. */
export function validateChannelForm(plugin: Pick<AlertChannelPlugin, 'fields'>, form: ChannelForm): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of plugin.fields) {
    const value = (form.config[field.key] ?? '').trim();
    if (field.required && !value) errors[field.key] = `${field.label} is required`;
    else if (value && field.pattern && !new RegExp(field.pattern).test(value)) errors[field.key] = field.patternMessage || 'Not valid';
  }
  if (form.events.length === 0) errors.events = 'Pick at least one alert';
  return errors;
}

/** The values to send for a channel: blank fields are left out, the name falls back to the channel type's. */
export function channelBody(plugin: Pick<AlertChannelPlugin, 'fields' | 'name'>, form: ChannelForm) {
  const config: Record<string, string> = {};
  for (const field of plugin.fields) {
    const value = form.config[field.key];
    if (value !== undefined && value !== '') config[field.key] = value;
  }
  return { name: form.name.trim() || plugin.name, enabled: form.enabled, events: form.events, config };
}

/** Picks one of the organization's integrations; tells the form its name. */
const IntegrationSelect = ({ field, value, error, onPicked }: { field: AlertChannelField; value: string; error?: string; onPicked: (id: string, name: string) => void }) => {
  const { data = [], isLoading } = useQuery({
    queryKey: ['inbound-integrations-for-alerts'],
    queryFn: () => getInboundIntegrations(),
  });
  const options = data.map((integration: any) => ({
    value: String(integration.id || integration._id),
    label: integration.name ? `${integration.name}` : integration.type,
  }));
  if (isLoading) return <LoadingState />;
  return (
    <Selector
      label={field.label}
      isRequired={field.required}
      description={field.help}
      placeholder={options.length ? 'Choose an inbound integration' : 'No inbound integrations yet'}
      hasClear
      value={value || null}
      options={options}
      status={error ? { type: 'error', message: error } : undefined}
      onChange={(picked) => onPicked(picked ?? '', options.find((option: any) => option.value === picked)?.label || '')}
    />
  );
};

const LastResult = ({ result }: { result: AlertChannel['lastResult'] }) => {
  if (!result) return <Text color="secondary">Nothing sent yet</Text>;
  const when = <RelativeTime value={result.at} />;
  return result.ok ? (
    <Stack direction="horizontal" gap={2} align="center">
      <StatusBadge status="SUCCESS" size="small" />
      <Text color="secondary">{when}</Text>
    </Stack>
  ) : (
    <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
      <StatusBadge status="FAILED" size="small" />
      <Text color="secondary">
        {when}
        {result.error ? `: ${result.error}` : ''}
      </Text>
    </Stack>
  );
};

interface Editing {
  channel?: AlertChannel;
  plugin?: AlertChannelPlugin;
}

const emptyForm = (): ChannelForm => ({ name: '', enabled: true, events: [], config: {} });

/**
 * Where this organization's alerts go. Each channel type is a server-side
 * plugin; the form is built from the fields the plugin declares.
 */
export const AlertChannelsCard = ({ style }: { style?: CSSProperties }) => {
  const notify = useNotify();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [form, setForm] = useState<ChannelForm>(emptyForm());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [testingId, setTestingId] = useState<string | null>(null);
  const [removing, setRemoving] = useState<AlertChannel | null>(null);

  const pluginsQuery = useQuery({ queryKey: ['alert-channel-plugins'], queryFn: getAlertChannelPlugins });
  const channelsQuery = useQuery({ queryKey: CHANNELS_KEY, queryFn: listAlertChannels });
  const plugins = pluginsQuery.data?.plugins || [];
  const events = pluginsQuery.data?.events || [];
  const pluginFor = (type: string) => plugins.find((plugin) => plugin.type === type);
  const refresh = () => queryClient.invalidateQueries({ queryKey: CHANNELS_KEY });

  const save = useMutation({
    mutationFn: (values: ChannelForm) => {
      const plugin = editing?.plugin as AlertChannelPlugin;
      const body = channelBody(plugin, values);
      return editing?.channel ? updateAlertChannel(editing.channel.id, body) : createAlertChannel({ type: plugin.type, ...body });
    },
    onSuccess: () => {
      notify.success(editing?.channel ? 'Alert channel saved' : 'Alert channel added');
      setEditing(null);
      refresh();
    },
    onError: (error: Error) => notify.error(error.message || 'Could not save the alert channel'),
  });

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => updateAlertChannel(id, { enabled }),
    onSuccess: refresh,
    onError: (error: Error) => notify.error(error.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => deleteAlertChannel(id),
    onSuccess: () => {
      notify.success('Alert channel removed');
      refresh();
    },
    onError: (error: Error) => notify.error(error.message),
  });

  const sendTest = async (channel: AlertChannel) => {
    setTestingId(channel.id);
    try {
      const result = await testAlertChannel(channel.id);
      if (result.ok) notify.success(`Test alert sent to ${channel.name}`);
      else notify.error(`${channel.name}: ${result.error || 'test failed'}`);
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Test failed');
    } finally {
      setTestingId(null);
      refresh();
    }
  };

  const startEdit = (channel?: AlertChannel) => {
    setErrors({});
    const plugin = channel ? pluginFor(channel.type) : undefined;
    setForm(
      channel
        ? {
            name: channel.name,
            enabled: channel.enabled,
            events: channel.events,
            config: Object.fromEntries(Object.entries(channel.config).map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : String(value ?? '')])),
          }
        : emptyForm()
    );
    setEditing({ channel, plugin });
  };

  const choosePlugin = (plugin: AlertChannelPlugin) => {
    setEditing({ plugin });
    setErrors({});
    setForm({ name: plugin.name, enabled: true, events: events.map((event) => event.type), config: {} });
  };

  const submit = () => {
    if (!editing?.plugin) return;
    const found = validateChannelForm(editing.plugin, form);
    setErrors(found);
    if (Object.keys(found).length === 0) save.mutate(form);
  };

  const setConfig = (key: string, value: string) => {
    setForm((prev) => ({ ...prev, config: { ...prev.config, [key]: value } }));
    setErrors((prev) => ({ ...prev, [key]: '' }));
  };
  const status = (key: string) => (errors[key] ? { type: 'error' as const, message: errors[key] } : undefined);

  const channels = channelsQuery.data || [];
  const isLoading = channelsQuery.isLoading || pluginsQuery.isLoading;

  return (
    <Card padding={4} style={style}>
      <Stack gap={3}>
        <Stack direction="horizontal" gap={2} align="center" justify="between" wrap="wrap">
          <Text weight="semibold">Alert channels</Text>
          <Button label="Add channel" variant="secondary" isDisabled={!plugins.length} onClick={() => startEdit()} />
        </Stack>
        <Text color="secondary" as="p">
          Where alerts go when something needs attention — an integration or scheduled job failing, the event source stopping, failed deliveries piling up — and when it is fixed.
        </Text>
        {isLoading && <StatePanel glyph="connecting" tone="busy" title="Loading alert channels" size="compact" />}
        {(channelsQuery.isError || pluginsQuery.isError) && (
          <StatePanel
            glyph="disrupted"
            tone="critical"
            size="compact"
            title="Could not load alert channels"
            description="Check your connection and try again."
            actions={<Button label="Retry" variant="secondary" onClick={() => { void channelsQuery.refetch(); void pluginsQuery.refetch(); }} />}
          />
        )}
        {!isLoading && channelsQuery.isSuccess && channels.length === 0 && (
          <StatePanel size="compact" glyph="searching" title="No alert channels yet" description={plugins.length ? `${plugins.length} channel types available.` : undefined} />
        )}
        {channels.map((channel) => (
          <Card key={channel.id} padding={3}>
            <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap">
              <Stack gap={1}>
                <Stack direction="horizontal" gap={2} align="center" wrap="wrap">
                  <Switch label={`${channel.name} enabled`} isLabelHidden value={channel.enabled} onChange={(enabled) => toggle.mutate({ id: channel.id, enabled })} />
                  <Text weight="semibold">{channel.name}</Text>
                  <Text color="secondary">{pluginFor(channel.type)?.name || channel.type}</Text>
                  {channel.events.length < events.length && (
                    <Tooltip content={events.filter((event) => channel.events.includes(event.type)).map((event) => event.label).join(' · ')}>
                      <Text color="secondary">{channel.events.length} of {events.length} alerts</Text>
                    </Tooltip>
                  )}
                </Stack>
                <LastResult result={channel.lastResult} />
              </Stack>
              <Stack direction="horizontal" gap={1}>
                <Button label="Send test" variant="secondary" size="sm" isLoading={testingId === channel.id} aria-label={`Send test to ${channel.name}`} onClick={() => void sendTest(channel)} />
                <Button label="Edit" variant="secondary" size="sm" aria-label={`Edit ${channel.name}`} onClick={() => startEdit(channel)} />
                <Button label="Remove" variant="destructive" size="sm" aria-label={`Remove ${channel.name}`} onClick={() => setRemoving(channel)} />
              </Stack>
            </Stack>
          </Card>
        ))}
      </Stack>

      <ConfirmDialog
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? ''}?`}
        description="Alerts will no longer be sent here."
        actionLabel="Remove"
        destructive
        onConfirm={() => {
          const id = removing?.id;
          setRemoving(null);
          if (id) remove.mutate(id);
        }}
      />

      <Dialog isOpen={Boolean(editing)} onOpenChange={(open) => { if (!open) setEditing(null); }} aria-label={editing?.channel ? `Edit ${editing.channel.name}` : 'Add alert channel'} purpose="form" width={560}>
        {editing && (
          <Stack gap={3} padding={4}>
            <Text type="large">{editing.channel ? `Edit ${editing.channel.name}` : 'Add alert channel'}</Text>
            {!editing.channel && (
              <RadioList label="Channel type" value={editing.plugin?.type ?? ''} onChange={(type) => choosePlugin(pluginFor(type) as AlertChannelPlugin)}>
                {plugins.map((plugin) => (
                  <RadioListItem key={plugin.type} value={plugin.type} label={plugin.name} description={plugin.description} />
                ))}
              </RadioList>
            )}
            {editing.plugin && (
              <>
                <TextInput label="Name" isOptional placeholder={editing.plugin.name} value={form.name} onChange={(value) => setForm((prev) => ({ ...prev, name: value }))} />
                {editing.plugin.fields.map((field) => {
                  const help = field.type === 'list' ? [field.help, 'Separate several with commas.'].filter(Boolean).join(' ') : field.help;
                  return field.type === 'integration' ? (
                    <IntegrationSelect
                      key={field.key}
                      field={field}
                      value={form.config[field.key] ?? ''}
                      error={errors[field.key]}
                      onPicked={(id, name) => {
                        setConfig(field.key, id);
                        // Name the channel after the integration unless the user named it.
                        if (name && (!form.name || form.name === editing.plugin?.name)) setForm((prev) => ({ ...prev, name }));
                      }}
                    />
                  ) : (
                    <TextInput
                      key={field.key}
                      label={field.label}
                      isRequired={field.required}
                      description={help}
                      type={field.type === 'secret' ? 'password' : 'text'}
                      placeholder={field.placeholder}
                      autoComplete="off"
                      value={form.config[field.key] ?? ''}
                      status={status(field.key)}
                      onChange={(value) => setConfig(field.key, value)}
                    />
                  );
                })}
                {editing.channel && editing.plugin.fields.some((field) => field.type === 'secret') && (
                  <Text color="secondary" as="p" size="sm">Hidden values stay as they are unless you replace them.</Text>
                )}
                <CheckboxList label="Send" isRequired value={form.events} status={status('events')} onChange={(value) => { setForm((prev) => ({ ...prev, events: value })); setErrors((prev) => ({ ...prev, events: '' })); }}>
                  {events.map((event) => (
                    <CheckboxListItem key={event.type} value={event.type} label={event.label} />
                  ))}
                </CheckboxList>
                <Switch label="Channel on" description="Turn off to pause this channel without removing it." value={form.enabled} onChange={(enabled) => setForm((prev) => ({ ...prev, enabled }))} />
              </>
            )}
            <Stack direction="horizontal" gap={2} justify="end">
              <Button label="Cancel" variant="secondary" onClick={() => setEditing(null)} />
              <Button label="Save channel" variant="primary" isDisabled={!editing.plugin} isLoading={save.isPending} onClick={submit} />
            </Stack>
          </Stack>
        )}
      </Dialog>
    </Card>
  );
};
