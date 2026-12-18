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

type MonitoringProps = State & {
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
}: MonitoringProps) {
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
