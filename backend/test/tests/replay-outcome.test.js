'use strict';

const { replayOutcome, classifySendError } = require('../../src/processor/replay-outcome');

describe('replayOutcome: what happened, in the partner\'s terms', () => {
  it('accepted', () => {
    expect(replayOutcome({ status: 'SUCCESS', responseStatus: 202 })).toEqual({ state: 'completed', partner: 'accepted', httpStatus: 202 });
  });

  it('rejected: the partner answered with an error', () => {
    expect(replayOutcome({ status: 'FAILED', responseStatus: 422 })).toEqual({ state: 'failed', partner: 'rejected', httpStatus: 422 });
    expect(replayOutcome({ status: 'RETRYING', responseStatus: 503 })).toEqual({ state: 'failed', partner: 'rejected', httpStatus: 503 });
  });

  it('no answer: the request never reached the partner', () => {
    expect(replayOutcome({ status: 'RETRYING', noAnswer: true })).toEqual({ state: 'failed', partner: 'no_answer' });
  });

  it('outcome unknown: the request was sent and the answer was lost', () => {
    expect(replayOutcome({ status: 'RETRYING', outcomeUnknown: true })).toEqual({
      state: 'outcome_unknown', partner: 'unknown', reason: 'Check partner status',
    });
  });

  it('outcome unknown wins over a status that looks like a failure', () => {
    expect(replayOutcome({ status: 'FAILED', responseStatus: 500, outcomeUnknown: true }).state).toBe('outcome_unknown');
  });

  it('does not report an HTTP status for a protocol that has none', () => {
    expect(replayOutcome({ status: 'SUCCESS', responseStatus: 200, protocol: 'hl7' })).toEqual({ state: 'completed', partner: 'accepted' });
  });

  it('skipped: nothing was sent', () => {
    expect(replayOutcome({ status: 'SKIPPED', skipReason: 'transformation returned nothing' })).toEqual({
      state: 'completed', partner: 'unknown', reason: 'Nothing was sent: transformation returned nothing',
    });
  });

  it('never says queued', () => {
    for (const status of ['SUCCESS', 'FAILED', 'RETRYING', 'ABANDONED', 'SKIPPED', undefined]) {
      expect(JSON.stringify(replayOutcome({ status }))).not.toMatch(/queued/i);
    }
  });
});

describe('classifySendError: did the request leave?', () => {
  it.each([['ETIMEDOUT'], ['ECONNABORTED'], ['ECONNRESET'], ['EPIPE'], ['UND_ERR_BODY_TIMEOUT']])('%s: sent, answer lost', (code) => {
    expect(classifySendError({ code })).toBe('outcome_unknown');
  });
  it('a timeout or abort by message', () => {
    expect(classifySendError({ name: 'AbortError', message: 'The operation was aborted' })).toBe('outcome_unknown');
    expect(classifySendError(new Error('Request timed out after 10000ms'))).toBe('outcome_unknown');
  });
  it.each([['ECONNREFUSED'], ['ENOTFOUND'], ['EAI_AGAIN'], ['SIGNING_FAILED']])('%s: never sent', (code) => {
    expect(classifySendError({ code })).toBe('no_answer');
  });
  it('an unknown error is treated as outcome unknown, not as safe to resend', () => {
    expect(classifySendError(new Error('something odd'))).toBe('outcome_unknown');
  });
});
