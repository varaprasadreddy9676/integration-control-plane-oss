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
import { formatDateTime } from '../../utils/format';

const TEST_CONNECTION_HINTS: Record<string, string> = {
  mysql: 'Checks database credentials, table access, and column mappings. Nothing is saved.',
  kafka: 'Checks broker connectivity and topic access. Nothing is saved.',
  http_push: 'Validates the HTTP push queue settings locally. Nothing is saved.',
  hl7_mllp: 'Validates the listener, TLS, and message settings. Nothing is saved.',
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
  { key: 'id', label: 'Row ID', required: true, description: 'Auto-increment primary key. Used as the polling cursor.', example: 'id' },
  { key: 'orgId', label: 'Org ID', required: true, description: 'Column that identifies the organization. Used to scope queries.', example: 'org_id' },
  { key: 'eventType', label: 'Event type', required: true, description: 'Column containing the event type string, for example OP_VISIT_CREATED.', example: 'transaction_type' },
  { key: 'payload', label: 'Payload', required: true, description: 'Column with the event JSON payload (varchar or json type).', example: 'message' },
  { key: 'orgUnitId', label: 'Org unit ID', required: false, description: 'Sub-entity or branch identifier.', example: 'orgUnitId' },
  { key: 'timestamp', label: 'Timestamp', required: false, description: 'Event creation time.', example: 'timestamp' },
];

interface FormApi {
  values: Values;
  errors: SourceErrors;
  set: (path: string, value: unknown) => void;
}

const statusFor = (form: FormApi, path: string) => (form.errors[path] ? { type: 'error' as const, message: form.errors[path] } : undefined);

function TextField({ form, path, label, placeholder, description, type, optional }: { form: FormApi; path: string; label: string; placeholder?: string; description?: string; type?: 'password'; optional?: boolean }) {
  return (
    <TextInput
      label={label}
      value={String(getIn(form.values, path) ?? '')}
      placeholder={placeholder}
      description={description}
      type={type}
      isOptional={optional}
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

function ColumnField({ form, path, label, description, placeholder, columns }: { form: FormApi; path: string; label: string; description: string; placeholder: string; columns: ColumnMeta[] }) {
  if (!columns.length) return <TextField form={form} path={path} label={label} description={description} placeholder={placeholder} />;
  return (
    <Selector
      label={label}
      description={description}
      placeholder={placeholder}
      hasClear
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
        <Banner status="success" title={`${discoveredColumns.length} columns discovered from table`} description="Pick columns from the lists below, or type a name by hand." />
      )}

      <Divider label="Column mapping" />
      <Text type="supporting" color="secondary">Map each standard event field to the column in your table. Run Discover columns to pick from a list.</Text>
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
          />
        ))}
      </Grid>

      <Divider label="Row filters" />
      <Text type="supporting" color="secondary">Optionally limit which rows are processed. Leave blank to process every row for your organization.</Text>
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

      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <NumberField form={form} path="pollIntervalMs" label="Poll interval (ms)" min={500} max={300000} placeholder="5000" description="How often to check for new rows. Default 5000." />
        <NumberField form={form} path="batchSize" label="Batch size" min={1} max={500} placeholder="10" description="Rows fetched per poll. Default 10." />
        <NumberField form={form} path="sourceReadLagMs" label="Read delay (ms)" min={0} max={120000} step={1000} placeholder="0" description="Wait this long before reading a new row, so one still being written is not skipped. Needs the Timestamp column. Default 0." />
      </Grid>
    </Stack>
  );
}

function KafkaFields({ form }: { form: FormApi }) {
  return (
    <Stack gap={4}>
      <TextField form={form} path="brokers" label="Brokers" placeholder="kafka1.example.com:9092, kafka2.example.com:9092" description="Comma-separated broker addresses (host:port)." />
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <TextField form={form} path="topic" label="Topic" placeholder="events.outbound" />
        <TextField form={form} path="groupId" label="Consumer group ID" placeholder="ig-org-145" description="Defaults to ig-org-{orgId} when empty." optional />
        <TextField form={form} path="clientId" label="Client ID" placeholder="integration-gateway" optional />
        <SwitchField form={form} path="fromBeginning" label="Consume from beginning" description="Read every message from the start of the topic. Only on first connect." />
        <NumberField form={form} path="sessionTimeout" label="Session timeout (ms)" min={1000} placeholder="30000" />
        <NumberField form={form} path="heartbeatInterval" label="Heartbeat interval (ms)" min={100} placeholder="3000" />
      </Grid>
    </Stack>
  );
}

function HttpPushFields({ form }: { form: FormApi }) {
  return (
    <Stack gap={4}>
      <InlineHint>
        External systems send events with <Text as="span" type="code">POST /api/v1/events/push</Text> and your organization's API key. Accepted events are queued durably and retried automatically when processing fails.
      </InlineHint>
      <Collapsible trigger={<Text weight="semibold">Advanced queue settings</Text>}>
        <Stack paddingBlockStart={3}>
        <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
          <NumberField form={form} path="pollIntervalMs" label="Poll interval (ms)" min={100} step={100} placeholder="1000" description="How often the gateway checks for queued events." />
          <NumberField form={form} path="batchSize" label="Batch size" min={1} max={100} placeholder="10" description="Most events claimed in one poll." />
          <NumberField form={form} path="maxAttempts" label="Maximum attempts" min={1} max={100} placeholder="5" description="An event is marked failed after this many attempts." />
          <NumberField form={form} path="staleAfterMs" label="Stale claim timeout (ms)" min={1000} step={1000} placeholder="300000" description="Claims older than this are recovered after a restart." />
        </Grid>
        </Stack>
      </Collapsible>
    </Stack>
  );
}

function Hl7MllpFields({ form }: { form: FormApi }) {
  return (
    <Stack gap={4}>
      <InlineHint>
        External systems send HL7 v2 messages over MLLP/TCP. The gateway parses each message, replies with an HL7 ACK or NACK, and routes the parsed payload through normal event processing.
      </InlineHint>
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <TextField form={form} path="host" label="Listen host" placeholder="0.0.0.0" />
        <NumberField form={form} path="port" label="Listen port" min={1} max={65535} placeholder="2575" />
        <TextField form={form} path="ackSendingApp" label="ACK sending app" placeholder="INTEGRATION_GATEWAY" optional />
        <TextField form={form} path="ackSendingFacility" label="ACK sending facility" placeholder="Optional facility name" optional />
        <NumberField form={form} path="idleTimeoutMs" label="Socket idle timeout (ms)" min={1000} max={300000} placeholder="30000" />
        <NumberField form={form} path="maxMessageBytes" label="Max message size (bytes)" min={1024} max={10485760} placeholder="5242880" />
        <NumberField form={form} path="duplicateWindowMs" label="Duplicate window (ms)" min={1000} max={86400000} placeholder="21600000"
          description="Message control IDs (MSH-10) accepted recently are acknowledged without reprocessing during this window." />
        <SwitchField form={form} path="listenerLockEnabled" label="Primary listener lock" description="Turn on when several workers may run this source. Only one holds the listener lease at a time." />
        <NumberField form={form} path="listenerLockTtlMs" label="Listener lock TTL (ms)" min={5000} max={300000} placeholder="30000" />
        <TextArea
          label="Allowed source IPs / CIDRs"
          description="Optional allowlist. Leave blank to accept any network source that can reach the listener."
          placeholder={'10.10.20.50\n10.10.0.0/16'}
          isOptional
          value={String(form.values.allowedSourceIps ?? '')}
          onChange={(value) => form.set('allowedSourceIps', value)}
        />
      </Grid>

      <Divider label="TLS" />
      <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
        <SwitchField form={form} path="tls.enabled" label="Enable TLS" description="Use TLS/MLLP instead of plain TCP/MLLP. The server certificate and key must be readable by the backend process." />
        <SwitchField form={form} path="tls.requestCert" label="Request client certificate" description="Turn on for mutual TLS, when the sender must present a client certificate." />
        <TextField form={form} path="tls.keyPath" label="TLS key path" placeholder="/etc/integration-control-plane/hl7.key" optional />
        <TextField form={form} path="tls.certPath" label="TLS certificate path" placeholder="/etc/integration-control-plane/hl7.crt" optional />
        <TextField form={form} path="tls.caPath" label="Client CA path" placeholder="/etc/integration-control-plane/client-ca.crt" optional />
        <SwitchField form={form} path="tls.rejectUnauthorized" label="Reject unauthorized clients" />
      </Grid>

      <TextArea
        label="Message type mapping"
        description={'Optional JSON object, for example {"ORM^O01":"RIS_ORDER_CREATED"}. Defaults to HL7_ORM_O01 style event names.'}
        placeholder={'{\n  "ORM^O01": "RIS_ORDER_CREATED",\n  "ORU^R01": "RIS_REPORT_READY"\n}'}
        isOptional
        value={String(form.values.messageTypeMapping ?? '')}
        status={statusFor(form, 'messageTypeMapping')}
        onChange={(value) => form.set('messageTypeMapping', value)}
      />
    </Stack>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Collapsible trigger={<Text weight="semibold">{title}</Text>}>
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
          {mappingRows.map((row) => (
            <Stack key={row.field} direction="horizontal" gap={3} align="center" wrap="wrap">
              <Text type="code">{row.field}</Text>
              <Text type="code">{row.column}</Text>
              <StatusBadge label={row.found ? 'Found' : 'Missing'} variant={row.found ? 'success' : 'error'} size="small" />
              <Text color="secondary">{row.type || '—'}</Text>
            </Stack>
          ))}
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
          <pre style={{ margin: 0, overflowX: 'auto', fontSize: 'var(--console-type-caption)' }}>{JSON.stringify(result.sampleEvent, null, 2)}</pre>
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

  const sourceType: string = values.type ?? 'none';
  const form: FormApi = {
    values,
    errors,
    set: (path, value) => {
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
  const { data: currentConfig, isLoading, error: loadError } = useQuery({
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

  const handleTypeChange = (type: string) => {
    setValues(defaultsFor(type));
    setErrors({});
    setTestResult(null);
    setDiscoveredColumns([]);
  };

  const handleSave = () => {
    const found = validateSource(values);
    setErrors(found);
    if (Object.keys(found).length) return;
    saveMutation.mutate(fromFormValues(values));
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    activityTracker.track({ event: ACTIVITY_EVENTS.BUTTON_CLICKED, action: 'event-source-test-clicked', metadata: { orgId } });
    try {
      const { type, config } = fromFormValues(values);
      const result = await testEventSourceConnection(type, config);
      setTestResult(result);
      if (result.success && result.columnMeta && result.columnMeta.length > 0) setDiscoveredColumns(result.columnMeta);
    } catch (err: any) {
      setTestResult({ success: false, error: err?.message, code: 'REQUEST_FAILED' });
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

  const statusBadge = currentConfig?.isActive
    ? <StatusBadge status="SUCCESS" label="Active" variant="success" size="small" />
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

          {loadError && <Banner status="warning" title="Could not load existing configuration" description={(loadError as any)?.message} />}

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
                onChange={handleTypeChange}
              />

              {sourceType === 'mysql' && (
                <MysqlFields form={form} discoveredColumns={discoveredColumns} discovering={discovering} onDiscover={() => void handleDiscoverColumns()} orgId={orgId} eventTypeOptions={eventTypeOptions} />
              )}
              {sourceType === 'kafka' && <KafkaFields form={form} />}
              {sourceType === 'http_push' && <HttpPushFields form={form} />}
              {sourceType === 'hl7_mllp' && <Hl7MllpFields form={form} />}
              {sourceType === 'none' && (
                <InlineHint>No event source configured. Events are not ingested automatically. Choose a source type above to set one up.</InlineHint>
              )}

              <Divider />

              <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
                {sourceType !== 'none' && (
                  <Button label="Test connection" variant="secondary" isLoading={testing} tooltip={TEST_CONNECTION_HINTS[sourceType] ?? 'Validates this source configuration. Nothing is saved.'} onClick={() => void handleTest()} />
                )}
                {sourceType !== 'none' && (
                  <PermissionGuard feature="event_source" operation="write">
                    <Button label="Save configuration" variant="primary" isLoading={saveMutation.isPending} onClick={handleSave} />
                  </PermissionGuard>
                )}
                {currentConfig && (
                  <PermissionGuard feature="event_source" operation="delete">
                    <Button label="Remove configuration" variant="destructive" onClick={() => setConfirmRemove(true)} />
                  </PermissionGuard>
                )}
                <Button label="Reload" variant="ghost" onClick={() => void queryClient.invalidateQueries({ queryKey: ['eventSourceConfig', orgId] })} />
              </Stack>
              {sourceType !== 'none' && <Text type="supporting" color="secondary">{TEST_CONNECTION_HINTS[sourceType]}</Text>}

              {testResult && <TestResultPanel result={testResult} />}
            </Stack>
          </Panel>
        </Stack>

        <ConfirmDialog
          isOpen={confirmRemove}
          onClose={() => setConfirmRemove(false)}
          title="Remove event source configuration?"
          description="The adapter for this organization is stopped. You can set it up again at any time."
          actionLabel="Remove"
          destructive
          isBusy={removing}
          onConfirm={handleRemove}
        />
      </PageTemplate>
    </PermissionGuard>
  );
};
