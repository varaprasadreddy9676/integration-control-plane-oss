import { Text } from '@astryxdesign/core/Text';
import type { ReactNode } from 'react';
import { StatusBadge } from './StatusBadge';

type Tone = 'neutral' | 'success' | 'warning' | 'error';
type State = { state: string; tone?: Tone };

const priority = { error: 0, warning: 1, neutral: 2, success: 2 };

export function problemsFirst(a: Pick<State, 'tone'>, b: Pick<State, 'tone'>) {
  return priority[a.tone ?? 'neutral'] - priority[b.tone ?? 'neutral'];
}

export function newestFirst(a: { timestamp: number }, b: { timestamp: number }) {
  return b.timestamp - a.timestamp;
}

function Row({ label, fields }: { label: string; fields: Record<string, ReactNode> }) {
  return (
    <article
      aria-label={label}
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 9rem), 1fr))',
        alignItems: 'center',
        gap: 'var(--spacing-3)',
        paddingBlock: 'var(--spacing-1)',
        minHeight: 'var(--console-row-height-large)',
        borderBottom: 'var(--border-subtle)',
        overflowWrap: 'anywhere',
      }}
    >
      {Object.entries(fields).map(([name, value]) => (
        <div key={name} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--spacing-1)' }}>
          <Text as="div" type="supporting" color="secondary">
            {name}
          </Text>
          {typeof value === 'string' ? <Text hasTabularNumbers>{value}</Text> : value}
        </div>
      ))}
    </article>
  );
}

function RowState({ state, tone = 'neutral' }: State) {
  return <StatusBadge status={state} label={state} variant={tone} />;
}

type ConfigurationProps = State & {
  name: string;
  description: string;
  nameContent?: ReactNode;
  lastChange: string;
} & (
  | { volume: { count: number; unit: string; window: string }; evidence?: never }
  | { evidence: ReactNode; volume?: never }
);

export function ConfigurationRow({ name, nameContent, description, volume, evidence, lastChange, state, tone }: ConfigurationProps) {
  return (
    <Row
      label={name}
      fields={{
        Name: nameContent ?? name,
        Purpose: description,
        State: <RowState state={state} tone={tone} />,
        ...(volume
          ? { Volume: `${volume.count} ${volume.unit} · ${volume.window}` }
          : { Evidence: evidence }),
        'Last change': lastChange,
      }}
    />
  );
}

const MONITORING_COLUMNS = '11rem minmax(0, 2.2fr) minmax(0, 1.2fr) minmax(0, 1.2fr) 5rem 6rem 7rem';

const monitoringGrid = {
  display: 'grid',
  gridTemplateColumns: MONITORING_COLUMNS,
  alignItems: 'center',
  gap: 'var(--spacing-3)',
  overflowWrap: 'anywhere' as const,
};

// Beside an open delivery there is half the width: keep what tells deliveries apart.
const compactGrid = { ...monitoringGrid, gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 10.5rem) 4rem 4.5rem' };

const stacked = { display: 'flex', flexDirection: 'column' as const };

/** The one header above aligned monitoring rows. */
export function MonitoringHeader({ compact = false }: { compact?: boolean }) {
  return (
    <div style={compact ? compactGrid : monitoringGrid}>
      {(compact ? ['Delivery', 'Result', 'Attempts', 'Elapsed'] : ['Time', 'Name', 'Destination', 'Result', 'Attempts', 'Elapsed', '']).map((name, index) => (
        <Text key={name || index} as="div" type="supporting" color="secondary">
          {name}
        </Text>
      ))}
    </div>
  );
}

type MonitoringProps = State & {
  /** Values only, lined up under MonitoringHeader. Without it every value carries its own label (narrow screens). */
  aligned?: boolean;
  /** One line per delivery for a narrow list. */
  compact?: boolean;
  time: string;
  subject: string;
  subjectContent?: ReactNode;
  attemptsContent?: ReactNode;
  actions?: ReactNode;
  destination: string;
  layer: 'Gateway' | 'Partner' | 'Recipient';
  attempts: number;
  elapsedMs: number | null;
};

export function MonitoringRow({
  time,
  subject,
  subjectContent,
  attemptsContent,
  actions,
  destination,
  layer,
  attempts,
  elapsedMs,
  state,
  tone,
  aligned = false,
  compact = false,
}: MonitoringProps) {
  if (compact) {
    // The narrow result column has no room for the code beside the words.
    const [, result, code] = /^(.*) \((HTTP \d+)\)$/.exec(state) ?? [null, state, null];
    return (
      <article className="monitoring-row-aligned monitoring-row-compact" aria-label={subject} style={compactGrid}>
        <div style={stacked}>
          {subjectContent ?? <Text>{subject}</Text>}
          <Text type="supporting" color="secondary" hasTabularNumbers>{time}</Text>
        </div>
        <div>
          <RowState state={result} tone={tone} />
          {code && <Text as="div" type="supporting" color="secondary">{code}</Text>}
          {layer !== 'Partner' && <Text as="div" type="supporting" color="secondary">{layer}</Text>}
        </div>
        <Text as="div" hasTabularNumbers>{attemptsContent ?? attempts}</Text>
        <Text hasTabularNumbers>{elapsedMs == null ? '—' : `${elapsedMs.toLocaleString()} ms`}</Text>
      </article>
    );
  }
  if (aligned) {
    return (
      <article className="monitoring-row-aligned" aria-label={subject} style={monitoringGrid}>
        <Text hasTabularNumbers>{time}</Text>
        <div style={stacked}>{subjectContent ?? <Text>{subject}</Text>}</div>
        <Text>{destination}</Text>
        <div>
          <RowState state={state} tone={tone} />
          {layer !== 'Partner' && <Text as="div" type="supporting" color="secondary">{layer}</Text>}
        </div>
        <Text as="div" hasTabularNumbers>{attemptsContent ?? attempts}</Text>
        <Text hasTabularNumbers>{elapsedMs == null ? '—' : `${elapsedMs.toLocaleString()} ms`}</Text>
        <div>{actions}</div>
      </article>
    );
  }
  return (
    <Row
      label={subject}
      fields={{
        Time: time,
        Subject: subjectContent ?? subject,
        Destination: destination,
        [layer]: <RowState state={state} tone={tone} />,
        Attempts: attemptsContent ?? `${attempts} ${attempts === 1 ? 'attempt' : 'attempts'}`,
        Elapsed: elapsedMs == null ? 'Not recorded' : `${elapsedMs} ms`,
        ...(actions ? { Actions: actions } : {}),
      }}
    />
  );
}

type AdministrationProps = State & { identity: string; scope: string; lastActivity: string; owner: string };

export function AdministrationRow({ identity, scope, lastActivity, owner, state, tone }: AdministrationProps) {
  return (
    <Row
      label={identity}
      fields={{
        Identity: identity,
        Scope: scope,
        Status: <RowState state={state} tone={tone} />,
        'Last activity': lastActivity,
        Owner: owner,
      }}
    />
  );
}
