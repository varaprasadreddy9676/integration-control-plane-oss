import type { DeliveryLog } from '../../../mocks/types';
import type { TrackedOperationReceipt } from '../../../components/common/OperationReceipt';

export function stopsReplay(receipt?: TrackedOperationReceipt) {
  return receipt?.state === 'running' || receipt?.state === 'outcome_unknown' || receipt?.result?.partner === 'accepted';
}

export function replayCandidate(log: DeliveryLog) {
  return ['FAILED', 'ABANDONED'].includes(log.status) && log.partnerOutcome !== 'accepted' && !log.redaction?.applied;
}

export function matchesStatus(log: DeliveryLog, status?: string) {
  if (!status) return true;
  if (status === 'FAILED') return ['FAILED', 'ABANDONED'].includes(log.status);
  if (status === 'PENDING_OR_RETRYING') return ['PENDING', 'QUEUED', 'RETRYING'].includes(log.status);
  return status === log.status;
}
