import { Button } from '@astryxdesign/core/Button';
import { Skeleton } from '@astryxdesign/core/Skeleton';
import { type ReactNode, useEffect, useState } from 'react';
import { StatePanel } from './StatePanel';

function DelayedSkeleton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 200);
    return () => window.clearTimeout(timer);
  }, []);

  return visible ? (
    <div role="status" aria-label="Loading" style={{ width: '100%', minWidth: 'var(--console-row-height-large)' }}>
      <Skeleton height="var(--console-type-body)" radius={1} style={{ animation: 'none' }} />
    </div>
  ) : null;
}

/** Pass the current query's last confirmed content as children during a refresh. */
export function LoadingState({ pending = true, children }: { pending?: boolean; children?: ReactNode }) {
  if (children == null || children === false) return pending ? <DelayedSkeleton /> : null;
  return <div aria-busy={pending}>{children}</div>;
}

type Action = () => void;

export function EmptyState({ sentence, action, onAction }: { sentence: string; action: string; onAction: Action }) {
  return <StatePanel title={sentence} actions={<Button label={action} onClick={onAction} />} />;
}

export function FilteredEmptyState({ filter, total, onClear }: { filter: string; total: number; onClear: Action }) {
  return (
    <StatePanel
      title={`No results match “${filter}”.`}
      description={`0 of ${total}`}
      actions={<Button label="Clear" onClick={onClear} />}
    />
  );
}

export function PartialState({ detail }: { detail: string }) {
  return <StatePanel size="compact" title="Some results are missing" description={detail} />;
}

export function StaleState({ asOf }: { asOf: string }) {
  return <StatePanel size="compact" title="Results may be out of date" description={`As of ${asOf}`} />;
}

export function RestrictedState({ contact }: { contact: string }) {
  return <StatePanel title="Access is restricted" description={`Contact ${contact} for help.`} />;
}

export function ConflictState({ onCompare }: { onCompare: Action }) {
  return (
    <StatePanel
      title="The saved version has changed"
      description="Compare it with your edits before saving."
      actions={<Button label="Compare" onClick={onCompare} />}
    />
  );
}

export function OfflineState({ lastConfirmed, onRetry }: { lastConfirmed: string; onRetry: Action }) {
  return (
    <StatePanel
      title="You’re offline"
      description={`Last confirmed at ${lastConfirmed}.`}
      actions={<Button label="Retry" onClick={onRetry} />}
    />
  );
}

export function UnknownOutcomeState({ onCheckStatus }: { onCheckStatus: Action }) {
  return (
    <StatePanel
      title="Outcome unknown"
      description="Check the status before retrying."
      actions={<Button label="Check status" onClick={onCheckStatus} />}
    />
  );
}
