import dayjs from 'dayjs';
import type { DLQEntry } from '../../../services/api';
import type { StatusBadgeVariant } from '../../../components/common/StatusBadge';
import { describeProblem, isSignInRefusal } from '../../logs/utils/deliveryProblem';

/** Where a dead letter stands now, in words, and what the person can do about it. */
export interface DeadLetterState {
  label: string;
  variant: StatusBadgeVariant;
  /** What happens next, or why nothing does. */
  next: string;
  /** What the person should do; empty when there is nothing to do. */
  advice: string;
  /** False when the server is known to refuse sending it again, or it is already on its way. */
  canRetry: boolean;
}

type EntryFacts = Pick<DLQEntry, 'status'> & Partial<DLQEntry>;

const NO_MORE = 'No more automatic tries';
const STOPPED = { label: 'Stopped', variant: 'error', next: NO_MORE, canRetry: true } as const;

export const problemOf = (entry: Partial<DLQEntry>) =>
  describeProblem({
    statusCode: entry.error?.statusCode,
    category: entry.error?.category,
    code: entry.error?.code,
    message: entry.error?.message,
    outcomeUnknown: entry.resolutionMethod === 'outcome_unknown',
  });

/** "Dec 26 at 08:40": a retry is never far away, so the year is left out. */
const shortTime = (value: string) => dayjs(value).format('MMM D [at] HH:mm');

/** The reasons the retry worker and the console write to resolutionMethod (backend data/dlq.js, processor/dlq-worker.js). */
function stoppedState(entry: EntryFacts): DeadLetterState {
  const { advice } = problemOf(entry);
  switch (entry.resolutionMethod) {
    case 'max_retries_exceeded':
      return { ...STOPPED, next: 'Every automatic try failed', advice };
    case 'manual_abandon':
      return { ...STOPPED, variant: 'neutral', next: 'Stopped by a person', advice: 'Nothing to do. You can still retry it.' };
    case 'manual_retry_failed':
      return { ...STOPPED, next: 'The last retry failed too', advice };
    case 'permanent_failure':
      return { ...STOPPED, next: 'The partner refused the last try', advice: 'Read what the partner answered in the delivery, fix the cause, then retry.' };
    case 'retries_disabled':
      return { ...STOPPED, variant: 'neutral', next: 'Automatic retries are off for this integration', advice: 'Retry it yourself if it is safe to send again.' };
    case 'credential_error':
      return { ...STOPPED, next: 'Sign-in failed, so it is not tried again by itself', advice: 'Check the sign-in details in the integration, then retry.' };
    case 'outcome_unknown':
      return { ...STOPPED, next: 'It may have arrived, so it is not sent again by itself', advice };
    case 'destination_changed':
      return { ...STOPPED, canRetry: false, next: 'The integration sends somewhere else now', advice: 'It cannot be sent from here any more. If it is still needed, send it again from the system it came from.' };
    case 'scheduled_message_changed':
      return { ...STOPPED, canRetry: false, next: 'The delayed message was cancelled, removed or sent another way', advice: 'Usually nothing to do. Look at Delayed deliveries if you expected it to go out.' };
    case 'non_replayable_payload':
      return { ...STOPPED, canRetry: false, next: 'The full message was not kept, so it cannot be sent again', advice: 'Send it again from the system it came from, or run the scheduled job again.' };
    case 'auto_abandon':
      return { ...STOPPED, next: 'Stopped after 7 days without success', advice: 'Retry it if it is still needed.' };
    default:
      return { ...STOPPED, advice };
  }
}

function waitingState(entry: EntryFacts): DeadLetterState {
  if (entry.manualRetryRequestedAt) {
    return { label: 'Queued', variant: 'info', next: 'It is sent next', advice: '', canRetry: false };
  }
  const { advice } = problemOf(entry);
  const signInRefused = isSignInRefusal({ code: entry.error?.code, message: entry.error?.message });
  if (entry.permanentFailure || !entry.nextRetryAt || signInRefused) {
    return { label: 'Needs you', variant: 'error', next: NO_MORE, advice, canRetry: true };
  }
  const left = Math.max(0, (entry.maxRetries ?? 0) - (entry.retryCount ?? 0));
  const when = dayjs(entry.nextRetryAt).isAfter(dayjs()) ? `Tries again ${shortTime(entry.nextRetryAt)}` : 'The next try is due now';
  return {
    label: 'Waiting',
    variant: 'warning',
    next: `${when} · ${left} ${left === 1 ? 'try' : 'tries'} left`,
    advice: 'Nothing to do yet. You can also retry now.',
    canRetry: true,
  };
}

function resolvedNext(method?: string | null): string {
  if (method === 'auto_retry') return 'An automatic retry went through';
  if (method === 'manual_retry') return 'Went through after a person retried it';
  if (method === 'fixed') return 'Marked as fixed';
  return 'Nothing left to do';
}

export function deadLetterState(entry: EntryFacts): DeadLetterState {
  if (entry.status === 'resolved') return { label: 'Resolved', variant: 'success', next: resolvedNext(entry.resolutionMethod), advice: '', canRetry: false };
  if (entry.status === 'retrying') return { label: 'Sending now', variant: 'info', next: 'A try is running', advice: '', canRetry: false };
  return entry.status === 'abandoned' ? stoppedState(entry) : waitingState(entry);
}
