import type { StatusBadgeVariant } from '../../components/common/StatusBadge';

export type OperationKind = 'export' | 'import' | 'bulk' | 'job_run' | 'publish' | 'held_release';
export type OperationState =
  | 'requested'
  | 'running'
  | 'completed'
  | 'partially_completed'
  | 'failed'
  | 'cancelled'
  | 'not_started'
  | 'outcome_unknown';

export interface OperationRecord {
  id: string;
  kind: OperationKind;
  scope: { label?: string } & Record<string, unknown>;
  requestedBy: string | null;
  state: OperationState;
  progress: { done: number | null; total: number | null };
  message: string | null;
  resultLink: string | null;
  cancellable: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  expiresAt: string | null;
}

const LABEL: Record<OperationState, string> = {
  requested: 'Waiting to start',
  running: 'Running',
  completed: 'Completed',
  partially_completed: 'Partly completed',
  failed: 'Failed',
  cancelled: 'Cancelled',
  not_started: 'Did not start',
  outcome_unknown: 'Outcome unknown',
};

const TONE: Record<OperationState, StatusBadgeVariant> = {
  requested: 'neutral',
  running: 'info',
  completed: 'success',
  partially_completed: 'warning',
  failed: 'error',
  cancelled: 'neutral',
  not_started: 'neutral',
  outcome_unknown: 'warning',
};

export const KIND_LABEL: Record<OperationKind, string> = {
  export: 'Export',
  import: 'Import',
  bulk: 'Bulk change',
  job_run: 'Job run',
  publish: 'Publish',
  held_release: 'Held events',
};

export const isActive = (state: OperationState) => state === 'requested' || state === 'running';

export interface OperationView {
  label: string;
  tone: StatusBadgeVariant;
  /** "12 of 40" or "12 done"; empty when nothing is known. Never a percentage. */
  progress: string;
  /** A result link is only offered once the work finished and produced something to open. */
  showLink: boolean;
}

export function describeOperation(op: OperationRecord): OperationView {
  const { done, total } = op.progress;
  const progress = done === null || done === undefined ? '' : total ? `${done} of ${total}` : `${done} done`;
  return {
    label: LABEL[op.state] ?? 'Unknown',
    tone: TONE[op.state] ?? 'neutral',
    progress,
    showLink: Boolean(op.resultLink) && (op.state === 'completed' || op.state === 'partially_completed'),
  };
}
