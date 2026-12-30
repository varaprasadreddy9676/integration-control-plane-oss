import { describe, expect, it } from 'vitest';
import { describeProblem } from '../features/logs/utils/deliveryProblem';
import { deadLetterState } from '../features/integrations/components/deadLetterState';

describe('why a delivery failed, in plain words', () => {
  it.each([
    [{ statusCode: 503, category: 'SERVER_ERROR' }, "The partner's server had an error (503)"],
    [{ statusCode: 401, category: 'CLIENT_ERROR' }, 'Refused: sign-in failed (401)'],
    [{ statusCode: 422 }, 'The partner refused it (422)'],
    [{ statusCode: 200, code: 'RESPONSE_RULE_PERMANENT' }, 'The partner answered, but did not accept it (200)'],
    [{ category: 'TIMEOUT' }, 'No answer in time'],
    [{ message: 'timeout of 5000ms exceeded' }, 'No answer in time'],
    [{ category: 'NETWORK', code: 'ECONNREFUSED' }, 'Could not reach the partner'],
    [{ category: 'UNKNOWN', message: '535 5.7.8 Username and password not accepted' }, 'Refused: sign-in failed'],
    [{ category: 'CIRCUIT_OPEN' }, 'Not sent: the integration paused after repeated failures'],
    [{ statusCode: 503, outcomeUnknown: true }, 'Sent, but the answer was lost. It may have arrived'],
    [{ message: 'something odd' }, 'It could not be delivered'],
  ])('%o', (facts, text) => {
    expect(describeProblem(facts).text).toBe(text);
    expect(describeProblem(facts).advice).not.toBe('');
  });
});

describe('where a dead letter stands', () => {
  const error = { category: 'SERVER_ERROR', code: 'E', message: 'down', statusCode: 503 };
  const at = '2099-12-26T08:40:00';

  it('says when the next automatic try is and how many are left', () => {
    expect(deadLetterState({ status: 'pending', retryCount: 2, maxRetries: 5, nextRetryAt: at, error })).toMatchObject({ label: 'Waiting', next: 'Tries again Dec 26 at 08:40 · 3 tries left', canRetry: true });
    expect(deadLetterState({ status: 'pending', retryCount: 4, maxRetries: 5, nextRetryAt: '2020-01-01T00:00:00', error }).next).toBe('The next try is due now · 1 try left');
  });

  it('promises no automatic try when the worker makes none', () => {
    const needsPerson = { label: 'Needs you', next: 'No more automatic tries' };
    expect(deadLetterState({ status: 'pending', permanentFailure: true, nextRetryAt: null, error })).toMatchObject(needsPerson);
    expect(deadLetterState({ status: 'pending', nextRetryAt: at, retryCount: 0, maxRetries: 5, error: { category: 'UNKNOWN', code: 'AUTH_ERROR', message: '' } })).toMatchObject(needsPerson);
  });

  it('shows a retry a person asked for as queued', () => {
    expect(deadLetterState({ status: 'pending', manualRetryRequestedAt: at, nextRetryAt: at, error })).toMatchObject({ label: 'Queued', canRetry: false });
  });

  it.each(['max_retries_exceeded', 'manual_abandon', 'manual_retry_failed', 'permanent_failure', 'credential_error', 'retries_disabled', 'outcome_unknown', 'destination_changed', 'scheduled_message_changed', 'non_replayable_payload', 'auto_abandon'])(
    'says what to do when it stopped: %s',
    (resolutionMethod) => {
      const state = deadLetterState({ status: 'abandoned', resolutionMethod, error });
      expect(state.label).toBe('Stopped');
      expect(state.next).not.toContain('_');
      expect(state.advice).not.toBe('');
      // The server refuses these three every time.
      expect(state.canRetry).toBe(!['destination_changed', 'scheduled_message_changed', 'non_replayable_payload'].includes(resolutionMethod));
    }
  );
});
