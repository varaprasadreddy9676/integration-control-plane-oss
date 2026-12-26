/**
 * Why a delivery failed and what to do about it, in plain words. The delivery page and the dead
 * letters both use this, so one failure reads the same everywhere. The raw code, category and
 * message stay in the details of each page.
 */

export interface ProblemFacts {
  statusCode?: number | null;
  /** Error category or code, as stored. */
  category?: string | null;
  code?: string | null;
  message?: string | null;
  /** The request was sent and the answer was lost. */
  outcomeUnknown?: boolean;
}

export type ProblemKind =
  | 'outcome_unknown'
  | 'sign_in'
  | 'timeout'
  | 'rate_limit'
  | 'not_found'
  | 'refused'
  | 'partner_error'
  | 'not_accepted'
  | 'paused'
  | 'unreachable'
  | 'preparation'
  | 'data'
  | 'unknown';

export interface DeliveryProblem {
  kind: ProblemKind;
  /** What happened, one short sentence without a full stop. */
  text: string;
  /** What the person should do. */
  advice: string;
}

const WORDS: Record<ProblemKind, { text: string; advice: string }> = {
  outcome_unknown: { text: 'Sent, but the answer was lost. It may have arrived', advice: 'Ask the partner whether they received it. Send it again only if they did not.' },
  sign_in: { text: 'Refused: sign-in failed', advice: 'Check the sign-in details in the integration, then retry.' },
  timeout: { text: 'No answer in time', advice: 'Check that the partner did not receive it, then retry. If this keeps happening, give the integration a longer timeout.' },
  rate_limit: { text: 'The partner received too many requests', advice: 'Retry later, or ask the partner for a higher limit.' },
  not_found: { text: "The partner's address was not found", advice: 'Check the address in the integration, then retry.' },
  refused: { text: 'The partner refused it', advice: 'Read what the partner answered, fix the data or the integration, then retry.' },
  partner_error: { text: "The partner's server had an error", advice: "This is on the partner's side. Retry later, or tell the partner." },
  not_accepted: { text: 'The partner answered, but did not accept it', advice: 'Read what the partner answered, fix the data or the integration, then retry.' },
  paused: { text: 'Not sent: the integration paused after repeated failures', advice: 'Find out why the earlier deliveries failed and fix that first.' },
  unreachable: { text: 'Could not reach the partner', advice: "Check the address in the integration and that the partner's server is running, then retry." },
  preparation: { text: 'The message could not be prepared', advice: 'Check the transformation in the integration, then retry.' },
  data: { text: 'The data could not be read or did not pass a check', advice: 'Check the data and the integration, then retry.' },
  unknown: { text: 'It could not be delivered', advice: 'Read the error message in the details, fix the cause, then retry.' },
};

// The same words the dead-letter worker looks for: it does not retry these by itself.
const SIGN_IN_MESSAGE =
  /invalid login|too many login attempts|username and password not accepted|authentication failed|authentication unsuccessful|53[054] /i;

/** The dead-letter worker closes these instead of trying again (isCredentialError in dlq-worker.js). */
export const isSignInRefusal = (facts: Pick<ProblemFacts, 'code' | 'message'>): boolean =>
  facts.code === 'AUTH_ERROR' || SIGN_IN_MESSAGE.test(facts.message || '');

function kindFromStatus(status: number): ProblemKind | null {
  if (status === 401 || status === 403) return 'sign_in';
  if (status === 408) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status === 404 || status === 410) return 'not_found';
  if (status >= 500) return 'partner_error';
  if (status >= 400) return 'refused';
  if (status >= 200 && status < 300) return 'not_accepted';
  return null;
}

function kindFromWords(facts: ProblemFacts): ProblemKind {
  const label = `${facts.category || ''} ${facts.code || ''}`.toUpperCase();
  const message = facts.message || '';
  if (label.includes('CIRCUIT')) return 'paused';
  if (label.includes('AUTH') || isSignInRefusal(facts)) return 'sign_in';
  if (label.includes('RATE_LIMIT')) return 'rate_limit';
  if (label.includes('TRANSFORM')) return 'preparation';
  if (/TIMEOUT|ETIMEDOUT|ECONNABORTED/.test(label)) return 'timeout';
  if (/ECONN|ENOTFOUND|EAI_AGAIN|NETWORK/.test(label)) return 'unreachable';
  if (/SERVER_ERROR|5XX/.test(label)) return 'partner_error';
  if (/CLIENT_ERROR|4XX/.test(label)) return 'refused';
  if (/DATA_ERROR|VALIDATION/.test(label)) return 'data';
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) return 'timeout';
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ECONNRESET|socket hang up/i.test(message)) return 'unreachable';
  return 'unknown';
}

export function describeProblem(facts: ProblemFacts): DeliveryProblem {
  const status = typeof facts.statusCode === 'number' ? facts.statusCode : null;
  const fromStatus = status === null ? null : kindFromStatus(status);
  const kind = facts.outcomeUnknown ? 'outcome_unknown' : fromStatus ?? kindFromWords(facts);
  const { text, advice } = WORDS[kind];
  // The number helps when talking to the partner; it only means something when it decided the words.
  return { kind, text: fromStatus && !facts.outcomeUnknown ? `${text} (${status})` : text, advice };
}
