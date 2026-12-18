/**
 * What a replay really did, in words for the person who clicked Retry (issue #17).
 * The backend answers { operationId, state, result, reason? }; this turns that into
 * one message and a tone. It never says "queued" or "initiated": a retry either
 * finished with an answer, was refused, or left the outcome unknown.
 */

export type ReplayState = 'completed' | 'failed' | 'refused' | 'outcome_unknown' | 'running';

export interface ReplayResponse {
  operationId: string;
  state: ReplayState;
  result?: {
    partner: 'accepted' | 'rejected' | 'no_answer' | 'unknown';
    httpStatus?: number;
    logId?: string;
    destination?: { id: string | null; name: string | null; target: string | null } | null;
    revision?: string | null;
  };
  reason?: string;
  reasons?: string[];
  error?: string;
  code?: string;
}

export type ReplayTone = 'success' | 'error' | 'warning' | 'info';

export interface ReplayMessage {
  tone: ReplayTone;
  text: string;
}

/** A new key for each click, so a double click or a repeated request is one send, not two. */
export const newOperationKey = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `op-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export const describeReplay = (response: ReplayResponse): ReplayMessage => {
  switch (response.state) {
    case 'completed': {
      if (response.result?.partner === 'accepted') return { tone: 'success', text: 'Partner accepted on this retry' };
      return { tone: 'info', text: response.reason || 'Nothing was sent' };
    }
    case 'failed': {
      if (response.result?.partner === 'rejected') {
        const status = response.result.httpStatus;
        return { tone: 'error', text: status ? `Partner rejected this retry (HTTP ${status})` : 'Partner rejected this retry' };
      }
      return { tone: 'error', text: 'No answer from the partner: the request did not reach it' };
    }
    case 'refused':
      // The policy's own reasons when it refused; the destination message is for a destination that cannot be identified.
      if (response.code === 'REPLAY_BLOCKED' || response.code === 'REPLAY_NEEDS_CHECK') {
        return { tone: 'warning', text: `Refused: ${(response.reasons && response.reasons[0]) || 'this cannot be sent again'}` };
      }
      return { tone: 'warning', text: 'Refused: destination changed since this delivery' };
    case 'outcome_unknown':
      return { tone: 'warning', text: 'Outcome unknown: check partner status' };
    case 'running':
      return { tone: 'info', text: 'This retry is still sending' };
    default:
      return { tone: 'info', text: 'Retry finished' };
  }
};

/** One line for a batch: how many of each outcome, so nothing is hidden behind "done". */
export const summariseReplays = (responses: Array<ReplayResponse | Error>): ReplayMessage => {
  const counts = { accepted: 0, rejected: 0, refused: 0, unknown: 0, other: 0 };
  for (const item of responses) {
    if (item instanceof Error) counts.other += 1;
    else if (item.state === 'completed' && item.result?.partner === 'accepted') counts.accepted += 1;
    else if (item.state === 'refused') counts.refused += 1;
    else if (item.state === 'outcome_unknown') counts.unknown += 1;
    else if (item.state === 'failed') counts.rejected += 1;
    else counts.other += 1;
  }
  const parts = [
    counts.accepted && `${counts.accepted} accepted`,
    counts.rejected && `${counts.rejected} failed`,
    counts.refused && `${counts.refused} refused: destination changed`,
    counts.unknown && `${counts.unknown} outcome unknown: check partner status`,
    counts.other && `${counts.other} not sent`,
  ].filter(Boolean);
  const bad = counts.rejected + counts.refused + counts.unknown + counts.other;
  return { tone: bad === 0 ? 'success' : counts.accepted === 0 ? 'error' : 'warning', text: parts.join(', ') };
};
