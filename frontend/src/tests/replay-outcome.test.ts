import { describe, it, expect, vi, afterEach } from 'vitest';
import { describeReplay, summariseReplays, newOperationKey, type ReplayResponse } from '../features/logs/utils/replayOutcome';

const reply = (state: ReplayResponse['state'], result: ReplayResponse['result'], extra: Partial<ReplayResponse> = {}): ReplayResponse => ({
  operationId: 'op_1', state, result, ...extra,
});

describe('what a retry says', () => {
  it('accepted', () => {
    expect(describeReplay(reply('completed', { partner: 'accepted', httpStatus: 202 }))).toEqual({ tone: 'success', text: 'Partner accepted on this retry' });
  });
  it('refused: destination changed', () => {
    expect(describeReplay(reply('refused', undefined, { reason: 'Destination changed since this delivery: review before sending' }))).toEqual({
      tone: 'warning', text: 'Refused: destination changed since this delivery',
    });
  });
  it('refused by the replay policy: says the policy\'s reason', () => {
    expect(describeReplay(reply('refused', undefined, { code: 'REPLAY_BLOCKED', reasons: ['The partner already accepted this delivery'] }))).toEqual({
      tone: 'warning', text: 'Refused: The partner already accepted this delivery',
    });
  });
  it('outcome unknown: check partner status', () => {
    expect(describeReplay(reply('outcome_unknown', { partner: 'unknown' }, { reason: 'Check partner status' }))).toEqual({
      tone: 'warning', text: 'Outcome unknown: check partner status',
    });
  });
  it('rejected, with the partner status', () => {
    expect(describeReplay(reply('failed', { partner: 'rejected', httpStatus: 422 })).text).toBe('Partner rejected this retry (HTTP 422)');
  });
  it('no answer', () => {
    expect(describeReplay(reply('failed', { partner: 'no_answer' })).text).toMatch(/No answer from the partner/);
  });
  it('nothing was sent is not reported as accepted', () => {
    expect(describeReplay(reply('completed', { partner: 'unknown' }, { reason: 'Nothing was sent: transformation returned nothing' }))).toEqual({
      tone: 'info', text: 'Nothing was sent: transformation returned nothing',
    });
  });
  it('never says queued or initiated', () => {
    for (const state of ['completed', 'failed', 'refused', 'outcome_unknown', 'running'] as const) {
      expect(describeReplay(reply(state, { partner: 'unknown' })).text).not.toMatch(/queued|initiated|shortly/i);
    }
  });
});

describe('a batch says what happened to each', () => {
  it('counts every outcome', () => {
    const line = summariseReplays([
      reply('completed', { partner: 'accepted' }),
      reply('completed', { partner: 'accepted' }),
      reply('refused', undefined),
      reply('outcome_unknown', { partner: 'unknown' }),
      reply('failed', { partner: 'rejected', httpStatus: 500 }),
      new Error('Not sent'),
    ]);
    expect(line).toEqual({
      tone: 'warning',
      text: '2 accepted, 1 failed, 1 refused: destination changed, 1 outcome unknown: check partner status, 1 not sent',
    });
  });
  it('all accepted is a success', () => {
    expect(summariseReplays([reply('completed', { partner: 'accepted' })])).toEqual({ tone: 'success', text: '1 accepted' });
  });
  it('none accepted is an error', () => {
    expect(summariseReplays([reply('refused', undefined)]).tone).toBe('error');
  });
});

describe('operation keys', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('are different for each user action', () => {
    expect(newOperationKey()).not.toBe(newOperationKey());
  });
});
