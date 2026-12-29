/**
 * Event Source Settings Route
 * /settings/event-source
 *
 * Lets org admins configure how events are ingested:
 *   - MySQL polling (with per-org column mapping)
 *   - Kafka consumer
 *   - HTTP Push (inbound webhook)
 *   - HL7 MLLP listener
 *
 * Features:
 *   - Live column discovery from the real DB table
 *   - Test connection validates credentials and mapping before saving
 *   - Full audit trail via backend audit-logger
 *   - Org-scoped: ORG_ADMIN only sees/edits their own org's config
 */

import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Divider } from '@astryxdesign/core/Divider';
import { Grid } from '@astryxdesign/core/Grid';
import { MultiSelector } from '@astryxdesign/core/MultiSelector';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useState } from 'react';
import { useTenant } from '../../app/tenant-context';
import { PermissionGuard } from '../../components/common';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { InlineHint } from '../../components/common/InlineHint';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { Panel } from '../../design-system/primitives';
import { useNotify } from '../../hooks/useNotify';
import { usePermissions } from '../../hooks/usePermissions';
import activityTracker, { ACTIVITY_EVENTS } from '../../services/activity-tracker';
import {
  type ColumnMeta,
  deleteEventSourceConfig,
  type EventSourceTestResult,
  getEventSourceColumns,
  getEventSourceConfig,
  getEventTypes,
  testEventSourceConnection,
  upsertEventSourceConfig,
} from '../../services/api';
import { confirmAction } from '../../utils/confirm-action';
import { formatDateTime } from '../../utils/format';

const TEST_CONNECTION_HINTS: Record<string, string> = {
  mysql: 'Checks the login, the table and the columns you chose. Nothing is saved.',
  kafka: 'Checks that the brokers answer and the topic can be read. Nothing is saved.',
  http_push: 'Checks these settings. Nothing is saved.',
  hl7_mllp: 'Checks the listener, encryption and message settings. Nothing is saved.',
};

const SOURCE_LABEL: Record<string, string> = {
  mysql: 'MySQL polling',
  kafka: 'Kafka consumer',
  http_push: 'HTTP push',
  hl7_mllp: 'HL7 MLLP listener',
};

type Values = Record<string, any>;

// ---------------------------------------------------------------------------
// Value helpers (pure, tested)
// ---------------------------------------------------------------------------

const getIn = (obj: Values, path: string) => path.split('.').reduce<any>((o, key) => (o == null ? undefined : o[key]), obj);

const setIn = (obj: Values, path: string, value: unknown): Values => {
  const [head, ...rest] = path.split('.');
  if (!rest.length) return { ...obj, [head]: value };
  return { ...obj, [head]: setIn(obj[head] && typeof obj[head] === 'object' ? obj[head] : {}, rest.join('.'), value) };
};

function normalizeMessageTypeMapping(value: unknown) {
  if (!value) return {};
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? JSON.parse(trimmed) : {};
  }
  if (typeof value === 'object' && !Array.isArray(value)) return value;
  return {};
}

function normalizeDelimitedList(value: unknown) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  return String(value)
    .split(/[\n,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function normalizeEventSourceConfig(type: string, cfg: Values) {
  if (type !== 'hl7_mllp') return cfg;
  const tls = cfg.tls || {};
  return {
    ...cfg,
    host: String(cfg.host || '0.0.0.0').trim(),
    port: cfg.port ? Number(cfg.port) : cfg.port,
    idleTimeoutMs: cfg.idleTimeoutMs ? Number(cfg.idleTimeoutMs) : undefined,
    maxMessageBytes: cfg.maxMessageBytes ? Number(cfg.maxMessageBytes) : undefined,
    duplicateWindowMs: cfg.duplicateWindowMs ? Number(cfg.duplicateWindowMs) : undefined,
    listenerLockEnabled: Boolean(cfg.listenerLockEnabled),
    listenerLockTtlMs: cfg.listenerLockTtlMs ? Number(cfg.listenerLockTtlMs) : undefined,
    allowedSourceIps: normalizeDelimitedList(cfg.allowedSourceIps),
    messageTypeMapping: normalizeMessageTypeMapping(cfg.messageTypeMapping),
    tls: { ...tls, enabled: Boolean(tls.enabled), requestCert: Boolean(tls.requestCert), rejectUnauthorized: tls.rejectUnauthorized !== false },
  };
}

/** What a new source of this type starts with. */
export function defaultsFor(type: string): Values {
  switch (type) {
    case 'mysql':
      return { type, useSharedPool: true };
    case 'hl7_mllp':
      return {
        type, host: '0.0.0.0', ackSendingApp: 'INTEGRATION_GATEWAY', idleTimeoutMs: 30000, maxMessageBytes: 5242880,
        duplicateWindowMs: 21600000, listenerLockTtlMs: 30000, tls: { rejectUnauthorized: true },
      };
    default:
      return { type };
  }
}

/** Saved settings, shaped for the form (lists and objects become text). */
export function toFormValues(type: string, config: Values): Values {
  const values: Values = { ...defaultsFor(type), ...config, type };
  if (Array.isArray(values.brokers)) values.brokers = values.brokers.join(', ');
  if (Array.isArray(values.allowedSourceIps)) values.allowedSourceIps = values.allowedSourceIps.join('\n');
  if (values.messageTypeMapping && typeof values.messageTypeMapping === 'object') values.messageTypeMapping = JSON.stringify(values.messageTypeMapping, null, 2);
  if (typeof values.eventTypeFilter === 'string') values.eventTypeFilter = normalizeDelimitedList(values.eventTypeFilter);
  return values;
}

const dropEmpty = (obj: Values): Values =>
  Object.fromEntries(
    Object.entries(obj)
      .filter(([, v]) => v !== null && v !== undefined && v !== '')
      .map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? dropEmpty(v) : v])
  );

/** The form's values, shaped for the API. Only what applies to the chosen source. */
export function fromFormValues(values: Values): { type: string; config: Values } {
  const { type, ...rest } = values;
  const cfg: Values = { ...rest };
  if (type === 'mysql' && cfg.useSharedPool !== false) {
    for (const key of ['host', 'port', 'user', 'password', 'database']) delete cfg[key];
  }
  if (typeof cfg.brokers === 'string') cfg.brokers = normalizeDelimitedList(cfg.brokers);
  return { type, config: normalizeEventSourceConfig(type, dropEmpty(cfg)) };
}

export type SourceErrors = Record<string, string>;

/** What must be filled in before this source can be saved. */
export function validateSource(values: Values): SourceErrors {
  const errors: SourceErrors = {};
  const need = (path: string, message: string) => {
    const v = getIn(values, path);
    if (v === undefined || v === null || String(v).trim() === '') errors[path] = message;
  };
  switch (values.type) {
    case 'mysql':
      if (values.useSharedPool === false) {
        need('host', 'Host is required');
        need('user', 'Username is required');
        need('database', 'Database name is required');
      }
      need('table', 'Table name is required');
      for (const field of MAPPING_FIELDS) if (field.required) need(`columnMapping.${field.key}`, `Choose the column for ${field.label}`);
      break;
    case 'kafka':
      if (!normalizeDelimitedList(values.brokers).length) errors.brokers = 'At least one broker is required';
      need('topic', 'Topic is required');
      break;
    case 'hl7_mllp': {
      need('host', 'Listen host is required');
      need('port', 'Listen port is required');
      const raw = values.messageTypeMapping;
      if (typeof raw === 'string' && raw.trim()) {
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('shape');
        } catch {
          errors.messageTypeMapping = 'Enter a valid JSON object';
        }
      }
      break;
    }
    default:
      break;
  }
  return errors;
}

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

const MAPPING_FIELDS = [
  { key: 'id', label: 'Row ID', required: true, description: 'The number that goes up with every new row. The gateway uses it to remember how far it has read.', example: 'id' },
  { key: 'orgId', label: 'Org ID', required: true, description: 'The column that says which organization a row belongs to.', example: 'org_id' },
  { key: 'eventType', label: 'Event type', required: true, description: 'The column that says what happened, for example OP_VISIT_CREATED.', example: 'transaction_type' },
  { key: 'payload', label: 'Payload', required: true, description: 'The column that holds the event itself, as JSON.', example: 'message' },
  { key: 'orgUnitId', label: 'Org unit ID', required: false, description: 'The branch or department the row belongs to.', example: 'orgUnitId' },
  { key: 'timestamp', label: 'Timestamp', required: false, description: 'When the row was created.', example: 'timestamp' },
];

interface FormApi {
  values: Values;
  errors: SourceErrors;
  set: (path: string, value: unknown) => void;
}

const statusFor = (form: FormApi, path: string) => (form.errors[path] ? { type: 'error' as const, message: form.errors[path] } : undefined);

function TextField({ form, path, label, placeholder, description, type, optional, required }: { form: FormApi; path: string; label: string; placeholder?: string; description?: string; type?: 'password'; optional?: boolean; required?: boolean }) {
  return (
    <TextInput
      label={label}
      value={String(getIn(form.values, path) ?? '')}
      placeholder={placeholder}
      description={description}
      type={type}
      isOptional={optional}
      isRequired={required}
      status={statusFor(form, path)}
      onChange={(value) => form.set(path, value)}
    />
  );
}

function NumberField({ form, path, label, placeholder, description, min, max, step }: { form: FormApi; path: string; label: string; placeholder?: string; description?: string; min?: number; max?: number; step?: number }) {
  return (
    <NumberInput
      label={label}
      value={getIn(form.values, path) ?? null}
      placeholder={placeholder}
      description={description}
      min={min}
      max={max}
      step={step}
      isOptional
      status={statusFor(form, path)}
      onChange={(value) => form.set(path, value)}
    />
  );
}

function SwitchField({ form, path, label, description }: { form: FormApi; path: string; label: string; description?: string }) {
  return <Switch label={label} description={description} value={Boolean(getIn(form.values, path))} onChange={(value) => form.set(path, value)} />;
}

function ColumnField({ form, path, label, description, placeholder, columns, required }: { form: FormApi; path: string; label: string; description: string; placeholder: string; columns: ColumnMeta[]; required: boolean }) {
  if (!columns.length) return <TextField form={form} path={path} label={label} description={description} placeholder={placeholder} required={required} />;
  return (
    <Selector
      label={label}
      description={description}
      placeholder={placeholder}
      hasClear
      isRequired={required}
      status={statusFor(form, path)}
      value={getIn(form.values, path) ?? null}
      options={columns.map((c) => ({ value: c.name, label: `${c.name} · ${c.type}${c.nullable ? ' (nullable)' : ''}${c.key ? ` [${c.key}]` : ''}` }))}
      onChange={(value) => form.set(path, value)}
    />
  );
}

function MysqlFields({ form, discoveredColumns, discovering, onDiscover, orgId, eventTypeOptions }: {
  form: FormApi; discoveredColumns: ColumnMeta[]; discovering: boolean; onDiscover: () => void; orgId: number | string | null; eventTypeOptions: string[];
}) {
  const useSharedPool = form.values.useSharedPool !== false;
  return (
    <Stack gap={4}>
      <SwitchField form={form} path="useSharedPool" label="Use shared database pool" description="On uses the server's built-in MySQL connection. Off lets you give this organization its own credentials." />
      {!useSharedPool && (
        <>
          <Grid columns={{ minWidth: 240, max: 2 }} gap={4} width="100%">
            <TextField form={form} path="host" label="Host" placeholder="mysql.example.com" />
            <NumberField form={form} path="port" label="Port" placeholder="3306" min={1} max={65535} />
            <TextField form={form} path="user" label="Username" placeholder="db_user" />
            <TextField form={form} path="password" label="Password" type="password" placeholder="••••••••" optional />
          </Grid>
          <TextField form={form} path="database" label="Database" placeholder="my_database" />
        </>
      )}

      <Stack direction="horizontal" gap={3} align="end" wrap="wrap">
        <TextField form={form} path="table" label="Table" placeholder="notification_queue" description="The table to poll for new events." />
        <Button label="Discover columns" variant="secondary" isLoading={discovering} onClick={onDiscover} />
      </Stack>

      {discoveredColumns.length > 0 && (
        <Banner status="success" title={`${discoveredColumns.length} columns discovered from table`} description="Pick them from the lists below." />
      )}

      <Divider label="Column mapping" />
      <Text type="supporting" color="secondary">Say which column of your table holds what. The first four are required. Press Discover columns to pick from a list.</Text>
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        {MAPPING_FIELDS.map((field) => (
          <ColumnField
            key={field.key}
            form={form}
            path={`columnMapping.${field.key}`}
            label={field.required ? field.label : `${field.label} (optional)`}
            description={field.key === 'orgId'
              ? `Column that holds the organization identifier. Rows are filtered to where it equals your org ID${orgId ? ` (${orgId})` : ''}.`
              : field.description}
            placeholder={`e.g. ${field.example}`}
            columns={discoveredColumns}
            required={field.required}
          />
        ))}
      </Grid>

      <Section title="Optional row filters">
      <Text type="supporting" color="secondary">Leave these empty to read every row of your organization.</Text>
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <TextField form={form} path="orgUnitIdFilter" label="Org unit ID filter" placeholder="e.g. 101, 205, 310" optional
          description="Only rows whose org unit ID is one of these. Comma-separated." />
        <MultiSelector
          label="Event type filter"
          description="Only rows with one of these event types. Leave empty for all."
          placeholder="All event types"
          value={Array.isArray(form.values.eventTypeFilter) ? form.values.eventTypeFilter : []}
          options={eventTypeOptions.map((t) => ({ value: t, label: t }))}
          onChange={(value: string[]) => form.set('eventTypeFilter', value)}
        />
      </Grid>
      </Section>

      <Section title="Polling speed and amount">
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <NumberField form={form} path="pollIntervalMs" label="Poll interval (ms)" min={500} max={300000} placeholder="5000" description="How often to look for new rows, in thousandths of a second. Default 5000 (5 seconds)." />
        <NumberField form={form} path="batchSize" label="Batch size" min={1} max={500} placeholder="10" description="The most rows to read each time. Default 10." />
        <NumberField form={form} path="sourceReadLagMs" label="Read delay (ms)" min={0} max={120000} step={1000} placeholder="0" description="Wait this long before reading a new row, so one still being written is not skipped. Needs the Timestamp column. Default 0." />
      </Grid>
      </Section>
    </Stack>
  );
}

function KafkaFields({ form }: { form: FormApi }) {
  return (
    <Stack gap={4}>
      <TextField form={form} path="brokers" label="Brokers" placeholder="kafka1.example.com:9092, kafka2.example.com:9092" description="Comma-separated broker addresses (host:port)." />
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <TextField form={form} path="topic" label="Topic" placeholder="events.outbound" />
      </Grid>
      <Section title="Advanced Kafka settings">
      <Text type="supporting" color="secondary">These options control how Kafka tracks this connection and how it starts reading messages.</Text>
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <TextField form={form} path="groupId" label="Consumer group ID" placeholder="ig-org-145" description="Kafka uses this name to remember how far the gateway has read. Leave empty to use ig-org- and your organization number." optional />
        <TextField form={form} path="clientId" label="Client ID" placeholder="integration-gateway" description="The name the gateway shows in the Kafka logs." optional />
        <SwitchField form={form} path="fromBeginning" label="Consume from beginning" description="Read every message from the start of the topic. Only on first connect." />
        <NumberField form={form} path="sessionTimeout" label="Session timeout (ms)" min={1000} placeholder="30000" description="How long Kafka waits for a sign of life before it treats the gateway as gone." />
        <NumberField form={form} path="heartbeatInterval" label="Heartbeat interval (ms)" min={100} placeholder="3000" description="How often the gateway tells Kafka it is alive. Keep it well below the session timeout." />
      </Grid>
      </Section>
    </Stack>
  );
}

function HttpPushFields({ form }: { form: FormApi }) {
  return (
    <Stack gap={4}>
      <InlineHint>
        External systems send events with <Text as="span" type="code">POST /api/v1/events/push</Text> and your organization's API key. Accepted events are queued durably and retried automatically when processing fails.
      </InlineHint>
      <Section title="Advanced HTTP push settings">
      <Text type="supporting" color="secondary">These settings control how queued events are picked up and retried.</Text>
        <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
          <NumberField form={form} path="pollIntervalMs" label="Poll interval (ms)" min={100} step={100} placeholder="1000" description="How often the gateway checks for queued events." />
          <NumberField form={form} path="batchSize" label="Batch size" min={1} max={100} placeholder="10" description="The most events to process at a time." />
          <NumberField form={form} path="maxAttempts" label="Maximum attempts" min={1} max={100} placeholder="5" description="An event is marked failed after this many attempts." />
          <NumberField form={form} path="staleAfterMs" label="Stale claim timeout (ms)" min={1000} step={1000} placeholder="300000" description="An event that was being processed for longer than this, for example during a restart, is tried again." />
        </Grid>
      </Section>
    </Stack>
  );
}

function Hl7MllpFields({ form }: { form: FormApi }) {
  return (
    <Stack gap={4}>
      <InlineHint>
        Other systems send HL7 v2 messages to the address and port below. The gateway answers each one with accepted (ACK) or refused (NACK) and handles it like any other event.
      </InlineHint>
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <TextField form={form} path="host" label="Listen host" placeholder="0.0.0.0" description="The network address of this server to listen on. 0.0.0.0 means all of them." />
        <NumberField form={form} path="port" label="Listen port" min={1} max={65535} placeholder="2575" description="The port the other system connects to." />
        <TextArea
          label="Allowed source IPs / CIDRs"
          description="Which systems may send. One address or range per line. Leave empty to accept any system that can reach this port."
          placeholder={'10.10.20.50\n10.10.0.0/16'}
          isOptional
          value={String(form.values.allowedSourceIps ?? '')}
          onChange={(value) => form.set('allowedSourceIps', value)}
        />
      </Grid>

      <Section title="Advanced HL7 settings">
      <Text type="supporting" color="secondary">These options change message handling, duplicate checks and which sender certificates are accepted.</Text>
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <TextField form={form} path="ackSendingApp" label="ACK sending app" placeholder="INTEGRATION_GATEWAY" description="The application name written in the answers." optional />
        <TextField form={form} path="ackSendingFacility" label="ACK sending facility" placeholder="Optional facility name" description="The facility name written in the answers." optional />
        <NumberField form={form} path="idleTimeoutMs" label="Socket idle timeout (ms)" min={1000} max={300000} placeholder="30000" description="A connection without messages for this long is closed." />
        <NumberField form={form} path="maxMessageBytes" label="Max message size (bytes)" min={1024} max={10485760} placeholder="5242880" description="Larger messages are refused." />
        <NumberField form={form} path="duplicateWindowMs" label="Duplicate window (ms)" min={1000} max={86400000} placeholder="21600000"
          description="A message with the same control ID (MSH-10) within this time is accepted but not handled twice." />
        <SwitchField form={form} path="listenerLockEnabled" label="Primary listener lock" description="Turn on when more than one gateway may run this source. Only one of them listens at a time." />
        <NumberField form={form} path="listenerLockTtlMs" label="Listener lock TTL (ms)" min={5000} max={300000} placeholder="30000" description="How long until another gateway takes over when the listening one stops." />
      </Grid>
      </Section>

      <Section title="Encrypted connection (TLS)">
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <SwitchField form={form} path="tls.enabled" label="Enable TLS" description="Encrypts the messages on the way. Needs a certificate and key file on this server." />
        <SwitchField form={form} path="tls.requestCert" label="Request client certificate" description="The sending system must then identify itself with its own certificate." />
        <TextField form={form} path="tls.keyPath" label="TLS key path" placeholder="/etc/integration-control-plane/hl7.key" optional />
        <TextField form={form} path="tls.certPath" label="TLS certificate path" placeholder="/etc/integration-control-plane/hl7.crt" optional />
        <TextField form={form} path="tls.caPath" label="Client CA path" placeholder="/etc/integration-control-plane/client-ca.crt" optional />
        <SwitchField form={form} path="tls.rejectUnauthorized" label="Reject unauthorized clients" description="Refuses senders whose certificate is not trusted." />
      </Grid>
      </Section>

      <Section title="Event names for message types" forceOpen={Boolean(form.errors.messageTypeMapping)}>
      <TextArea
        label="Message type mapping"
        description={'Which event each HL7 message type becomes, as JSON, for example {"ORM^O01":"RIS_ORDER_CREATED"}. Without an entry the event is named like HL7_ORM_O01.'}
        placeholder={'{\n  "ORM^O01": "RIS_ORDER_CREATED",\n  "ORU^R01": "RIS_REPORT_READY"\n}'}
        isOptional
        value={String(form.values.messageTypeMapping ?? '')}
        status={statusFor(form, 'messageTypeMapping')}
        onChange={(value) => form.set('messageTypeMapping', value)}
      />
      </Section>
    </Stack>
  );
}

function Section({ title, children, forceOpen = false }: { title: string; children: ReactNode; forceOpen?: boolean }) {
  const [isOpen, setIsOpen] = useState(false);
  return (
    <Collapsible isOpen={isOpen || forceOpen} onOpenChange={setIsOpen} trigger={<Text weight="semibold">{title}</Text>}>
      <Stack gap={2} paddingBlockStart={3}>{children}</Stack>
    </Collapsible>
  );
}

function TestResultPanel({ result }: { result: EventSourceTestResult }) {
  if (!result.success) {
    return (
      <Banner
        status="error"
        title={
          <Stack direction="horizontal" gap={2} align="center">
            <Text weight="semibold">Connection failed</Text>
            {result.code && <Text type="code">{result.code}</Text>}
          </Stack>
        }
        description={
          <Stack gap={1}>
            <Text>{result.error}</Text>
            {result.hint && <Text color="secondary">{result.hint}</Text>}
          </Stack>
        }
      />
    );
  }

  const mappingRows = result.validatedMapping
    ? Object.entries(result.validatedMapping).map(([field, info]) => ({ field, column: info.column, found: info.found, type: info.type }))
    : [];

  return (
    <Stack gap={3}>
      <Banner status="success" title={<Text weight="semibold">Connection successful</Text>} description={result.message} />
      {mappingRows.length > 0 && (
        <Section title={`Column mapping validation (${mappingRows.filter((r) => r.found).length}/${mappingRows.length} found)`}>
          <RowTable<{ field: string; column: string; found: boolean; type?: string | null }>
            label="Column mapping validation"
            rows={mappingRows}
            rowKey={(row) => row.field}
            columns={[
              { key: 'field', header: 'Field', render: (row) => <Text type="code" maxLines={1} hasTruncateTooltip>{row.field}</Text> },
              { key: 'column', header: 'Column', render: (row) => <Text type="code" maxLines={1} hasTruncateTooltip>{row.column}</Text> },
              { key: 'status', header: 'Status', width: '7rem', render: (row) => <StatusBadge label={row.found ? 'Found' : 'Missing'} variant={row.found ? 'success' : 'error'} size="small" /> },
              { key: 'type', header: 'Type', render: (row) => <Text color="secondary">{row.type || '—'}</Text> },
            ]}
          />
        </Section>
      )}
      {result.tableColumns && result.tableColumns.length > 0 && (
        <Section title={`All table columns (${result.tableColumns.length})`}>
          <Stack direction="horizontal" gap={2} wrap="wrap">
            {result.tableColumns.map((col) => <Text key={col} type="code">{col}</Text>)}
          </Stack>
        </Section>
      )}
      {result.sampleEvent && (
        <Section title="Sample event (normalized)">
          <CodeBlock code={JSON.stringify(result.sampleEvent, null, 2)} language="json" isWrapped width="100%" />
        </Section>
      )}
    </Stack>
  );
}

// ---------------------------------------------------------------------------
// Main route
// ---------------------------------------------------------------------------

export const EventSourceSettingsRoute = () => {
  const { orgId } = useTenant();
  const canReadEventSource = usePermissions().can('event_source', 'read');
  const notify = useNotify();
  const queryClient = useQueryClient();

  const { data: eventTypeOptions = [] } = useQuery({
    queryKey: ['outboundEventTypes', orgId],
    queryFn: getEventTypes,
    enabled: canReadEventSource,
    staleTime: 300_000,
  });

  const [values, setValues] = useState<Values>({ type: 'none' });
  const [errors, setErrors] = useState<SourceErrors>({});
  const [discoveredColumns, setDiscoveredColumns] = useState<ColumnMeta[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [testResult, setTestResult] = useState<EventSourceTestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  /** A change to the running source that was not saved because its test failed. */
  const [notSaved, setNotSaved] = useState(false);

  const sourceType: string = values.type ?? 'none';
  const form: FormApi = {
    values,
    errors,
    set: (path, value) => {
      setNotSaved(false);
      setValues((prev) => setIn(prev, path, value));
      setErrors((prev) => {
        if (!prev[path]) return prev;
        const next = { ...prev };
        delete next[path];
        return next;
      });
    },
  };

  useEffect(() => {
    activityTracker.track({ event: ACTIVITY_EVENTS.SETTINGS_VIEWED, action: 'event-source-settings-viewed', metadata: { orgId } });
  }, [orgId]);

  // Load existing config. A 404 means "not configured yet", which is not an error.
  const { data: currentConfig, isLoading, isFetching, error: loadError, refetch } = useQuery({
    queryKey: ['eventSourceConfig', orgId],
    queryFn: async () => {
      try {
        return await getEventSourceConfig(orgId);
      } catch (e: any) {
        if (e?.statusCode === 404) return null;
        throw e;
      }
    },
    enabled: !!orgId && canReadEventSource,
    retry: false,
    staleTime: 30_000,
  });

  const { data: savedColumnsResult } = useQuery({
    queryKey: ['eventSourceColumns', orgId, currentConfig?.updatedAt, currentConfig?.config?.table],
    queryFn: () => getEventSourceColumns(orgId),
    enabled: !!orgId && !!currentConfig && currentConfig.type === 'mysql',
    retry: false,
    staleTime: 30_000,
  });

  useEffect(() => {
    if (currentConfig) {
      setValues(toFormValues(currentConfig.type, currentConfig.config || {}));
      setErrors({});
      setTestResult(null);
      setNotSaved(false);
      setDiscoveredColumns([]);
    } else if (currentConfig === null) {
      setValues({ type: 'none' });
    }
  }, [currentConfig]);

  useEffect(() => {
    if (savedColumnsResult?.success && Array.isArray(savedColumnsResult.columns)) setDiscoveredColumns(savedColumnsResult.columns);
  }, [savedColumnsResult]);

  const saveMutation = useMutation({
    mutationFn: async (payload: { type: string; config: Values }) => upsertEventSourceConfig(orgId, payload),
    onSuccess: (_, variables) => {
      notify.success('Event source configuration saved');
      void queryClient.invalidateQueries({ queryKey: ['eventSourceConfig', orgId] });
      activityTracker.track({ event: ACTIVITY_EVENTS.SETTINGS_UPDATED, action: 'event-source-config-saved', metadata: { type: variables.type, orgId } });
    },
    onError: (err: any) => notify.error(err?.message || 'Failed to save configuration'),
  });

  /** What the form shows for a type before anyone types: the saved settings, or an empty source. */
  const startValues = (type: string) => (currentConfig?.type === type ? toFormValues(type, currentConfig.config || {}) : defaultsFor(type));

  const handleTypeChange = async (type: string) => {
    if (type === sourceType) return;
    const typed = JSON.stringify(dropEmpty(values)) !== JSON.stringify(dropEmpty(startValues(sourceType)));
    if (typed && !(await confirmAction({
      title: 'Discard what you typed?',
      content: `What you changed for ${SOURCE_LABEL[sourceType] ?? 'this source'} is not saved and will be lost.`,
      okText: 'Discard and switch',
      isDanger: true,
    }))) return;
    setValues(startValues(type));
    setErrors({});
    setTestResult(null);
    setNotSaved(false);
    setDiscoveredColumns([]);
  };

  const isComplete = () => {
    const found = validateSource(values);
    setErrors(found);
    if (Object.keys(found).length) notify.error('Fill in the marked fields first.');
    return Object.keys(found).length === 0;
  };

  const handleSave = async () => {
    setNotSaved(false);
    if (!isComplete()) return;
    if (currentConfig) {
      if (currentConfig.type !== values.type && !(await confirmAction({
        title: `Switch to ${SOURCE_LABEL[sourceType]}?`,
        content: `${SOURCE_LABEL[currentConfig.type] ?? 'The current source'} stops, and new events come from ${SOURCE_LABEL[sourceType]} only. The new settings are tested first.`,
        okText: 'Test and switch',
      }))) return;
      // Saving replaces the running source at once, so it is tested first.
      if (!(await runTest())) { setNotSaved(true); return; }
    }
    saveMutation.mutate(fromFormValues(values));
  };

  const saveAnyway = async () => {
    if (!isComplete()) return;
    if (!(await confirmAction({
      title: 'Save although the test failed?',
      content: 'The running source is replaced with settings that did not pass the test. New events may stop arriving until this is fixed.',
      okText: 'Save anyway',
      isDanger: true,
    }))) return;
    setNotSaved(false);
    saveMutation.mutate(fromFormValues(values));
  };

  const handleTest = async () => {
    setNotSaved(false);
    if (isComplete()) await runTest();
  };

  const runTest = async (): Promise<boolean> => {
    setTesting(true);
    setTestResult(null);
    activityTracker.track({ event: ACTIVITY_EVENTS.BUTTON_CLICKED, action: 'event-source-test-clicked', metadata: { orgId } });
    try {
      const { type, config } = fromFormValues(values);
      const result = await testEventSourceConnection(type, config);
      setTestResult(result);
      if (result.success && result.columnMeta && result.columnMeta.length > 0) setDiscoveredColumns(result.columnMeta);
      return result.success;
    } catch (err: any) {
      setTestResult({ success: false, error: err?.message ?? 'The test could not be run.' });
      return false;
    } finally {
      setTesting(false);
    }
  };

  // Runs the test without the column mapping, to get the table's columns only.
  const handleDiscoverColumns = async () => {
    setDiscovering(true);
    activityTracker.track({ event: ACTIVITY_EVENTS.BUTTON_CLICKED, action: 'event-source-discover-columns', metadata: { orgId } });
    try {
      const { config } = fromFormValues(values);
      const { columnMapping: _omit, ...cfg } = config;
      const result = await testEventSourceConnection('mysql', cfg);
      if (result.success && result.columnMeta) {
        setDiscoveredColumns(result.columnMeta);
        notify.success(`Discovered ${result.columnMeta.length} columns from "${cfg.table}"`);
      } else {
        notify.error(result.hint ?? result.error ?? 'Could not connect to discover columns');
      }
    } catch {
      notify.error('Failed to reach the database');
    } finally {
      setDiscovering(false);
    }
  };

  const handleRemove = async () => {
    setRemoving(true);
    try {
      await deleteEventSourceConfig(orgId);
      notify.success('Event source configuration removed');
      void queryClient.invalidateQueries({ queryKey: ['eventSourceConfig', orgId] });
      setValues({ type: 'none' });
      setTestResult(null);
      setDiscoveredColumns([]);
      activityTracker.track({ event: ACTIVITY_EVENTS.SETTINGS_UPDATED, action: 'event-source-config-deleted', metadata: { orgId } });
    } catch (err: any) {
      notify.error(err?.message || 'Failed to remove configuration');
    } finally {
      setRemoving(false);
      setConfirmRemove(false);
    }
  };

  if (isLoading) {
    return (
      <PageTemplate title="Event source" compact>
        <StatePanel glyph="connecting" tone="busy" size="compact" title="Loading event source settings" />
      </PageTemplate>
    );
  }

  // Not knowing the saved source is not the same as having none, so there is no form to fill in.
  if (loadError && currentConfig === undefined) {
    return (
      <PageTemplate title="Event source" compact>
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Could not load the event source"
          description="A source may be set up and running. Nothing was changed."
          actions={<Button label="Try again" variant="secondary" isLoading={isFetching} onClick={() => void refetch()} />}
        />
      </PageTemplate>
    );
  }

  const savedLabel = currentConfig ? SOURCE_LABEL[currentConfig.type] ?? currentConfig.type : '';
  const statusBadge = currentConfig
    ? <StatusBadge label={currentConfig.isActive ? 'Active' : 'Set up, not active'} variant={currentConfig.isActive ? 'success' : 'warning'} size="small" />
    : <StatusBadge label="Not configured" variant="neutral" size="small" />;

  return (
    <PermissionGuard
      feature="event_source"
      operation="read"
      fallback={
        <PageTemplate title="Event source" description="Configure how this organization's events are ingested." compact>
          <StatePanel
            glyph="searching"
            tone="neutral"
            title="Event source settings are restricted"
            description="Your role does not have permission to view event source settings. Ask an organization administrator to update your role."
          />
        </PageTemplate>
      }
    >
      <PageTemplate
        className="event-source-settings-template"
        contentClassName="event-source-settings-template__content"
        title="Event source"
        description="Choose how this organization's events reach the gateway."
        compact
        actions={statusBadge}
      >
        <Stack gap={4}>
          {currentConfig && (
            <Card padding={3}>
              <Stack direction="horizontal" gap={5} wrap="wrap">
                <Stack direction="horizontal" gap={1}>
                  <Text color="secondary">Type:</Text>
                  <Text weight="semibold">{SOURCE_LABEL[currentConfig.type] ?? currentConfig.type}</Text>
                </Stack>
                {currentConfig.config?.table && (
                  <Stack direction="horizontal" gap={1}>
                    <Text color="secondary">Table:</Text>
                    <Text type="code">{currentConfig.config.table}</Text>
                  </Stack>
                )}
                {currentConfig.updatedAt && (
                  <Stack direction="horizontal" gap={1}>
                    <Text color="secondary">Last updated:</Text>
                    <Text>{formatDateTime(currentConfig.updatedAt)}</Text>
                  </Stack>
                )}
              </Stack>
            </Card>
          )}

          {loadError && <Banner status="warning" title="Could not refresh the event source" description="What you see below may be out of date." endContent={<Button label="Try again" variant="secondary" size="sm" isLoading={isFetching} onClick={() => void refetch()} />} />}

          <Panel title="Configure event source">
            <Stack gap={4}>
              <Selector
                label="Source type"
                value={sourceType}
                options={[
                  { value: 'none', label: 'None (no event source)' },
                  { value: 'mysql', label: 'MySQL polling' },
                  { value: 'kafka', label: 'Kafka consumer' },
                  { value: 'http_push', label: 'HTTP push (inbound webhook)' },
                  { value: 'hl7_mllp', label: 'HL7 MLLP listener' },
                ]}
                onChange={(type) => void handleTypeChange(type)}
              />

              {sourceType === 'mysql' && (
                <MysqlFields form={form} discoveredColumns={discoveredColumns} discovering={discovering} onDiscover={() => void handleDiscoverColumns()} orgId={orgId} eventTypeOptions={eventTypeOptions} />
              )}
              {sourceType === 'kafka' && <KafkaFields form={form} />}
              {sourceType === 'http_push' && <HttpPushFields form={form} />}
              {sourceType === 'hl7_mllp' && <Hl7MllpFields form={form} />}
              {sourceType === 'none' && currentConfig && (
                <Banner
                  status="warning"
                  title={`${savedLabel} is still set up${currentConfig.isActive ? ' and running' : ''}`}
                  description="Choosing None here does not stop it. To stop it, use Remove configuration below."
                />
              )}
              {sourceType === 'none' && !currentConfig && (
                <InlineHint>No event source configured. Events are not ingested automatically. Choose a source type above to set one up.</InlineHint>
              )}

              <Divider />

              <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
                {sourceType !== 'none' && (
                  <PermissionGuard feature="event_source" operation="write">
                    <Button label="Save" variant="primary" isLoading={saveMutation.isPending} isDisabled={testing} onClick={() => void handleSave()} />
                  </PermissionGuard>
                )}
                {sourceType !== 'none' && (
                  <Button label="Test connection" variant="secondary" isLoading={testing} isDisabled={saveMutation.isPending} onClick={() => void handleTest()} />
                )}
                <Button label="Reload" variant="ghost" onClick={() => void queryClient.invalidateQueries({ queryKey: ['eventSourceConfig', orgId] })} />
              </Stack>
              {sourceType !== 'none' && <Text type="supporting" color="secondary">{TEST_CONNECTION_HINTS[sourceType]}{currentConfig ? ' Save runs this test first, because a saved change replaces the running source at once.' : ''}</Text>}

              {notSaved && (
                <Banner
                  status="warning"
                  title="Not saved, because the test failed"
                  description={`${savedLabel} keeps running with its old settings. Fix the problem below and save again.`}
                  endContent={<Button label="Save anyway" variant="secondary" size="sm" onClick={() => void saveAnyway()} />}
                />
              )}

              {testResult && <TestResultPanel result={testResult} />}
            </Stack>
          </Panel>

          {currentConfig && (
            <PermissionGuard feature="event_source" operation="delete">
              <Panel title="Stop this event source">
                <Stack gap={3}>
                  <Text>{`Removing the configuration stops ${savedLabel} for this organization. No new events arrive until a source is set up again.`}</Text>
                  <div><Button label="Remove configuration" variant="destructive" onClick={() => setConfirmRemove(true)} /></div>
                </Stack>
              </Panel>
            </PermissionGuard>
          )}
        </Stack>

        <ConfirmDialog
          isOpen={confirmRemove}
          onClose={() => setConfirmRemove(false)}
          title="Remove event source configuration?"
          description={`${savedLabel} stops now and no new events arrive for this organization. To use it again, you have to enter its settings again.`}
          actionLabel="Remove"
          destructive
          isBusy={removing}
          onConfirm={handleRemove}
        />
      </PageTemplate>
    </PermissionGuard>
  );
};
