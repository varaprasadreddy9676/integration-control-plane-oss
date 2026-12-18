import { describe, it, expect } from 'vitest';
import {
  AUDIT_TRAIL_WARNING, TEST_LABELS, countsAsTested, destinationsLine, omittedLine, resultHeader, sendLiveTestTo, targetLine, type TestDeclaration,
} from '../features/testing/testLabels';

const simulation: TestDeclaration = { kind: 'simulation', target: '2026-12-01T10:00:00.000Z', stepsRun: ['a'], stubbed: ['http requests'], omitted: ['sending the delivery'], networkEffects: 'none' };
const live: TestDeclaration = { kind: 'live', target: '2026-12-01T10:00:00.000Z', stepsRun: ['send'], stubbed: [], omitted: [], networkEffects: 'live_partner' };

describe('labels (issue #22)', () => {
  it('names each action for what it does', () => {
    expect(TEST_LABELS.simulateSavedSteps).toBe('Simulate saved steps (no live request)');
    expect(TEST_LABELS.previewQueryAndTransform).toBe('Preview query and transform');
    expect(TEST_LABELS.scriptNotExecuted).toBe('Script not executed in preview');
    expect(TEST_LABELS.insertLiveTestEvents).toBe('Insert live test events (writes to the audit trail)');
    expect(sendLiveTestTo('Partner A')).toBe('Send live test to Partner A');
    expect(sendLiveTestTo('  ')).toBe('Send live test');
  });
  it('warns that synthetic events enter the live audit trail', () => {
    expect(AUDIT_TRAIL_WARNING).toMatch(/live audit trail/);
  });
});

describe('result headers', () => {
  it('say what kind of test it was', () => {
    expect(resultHeader(simulation)).toBe('Simulation: no live request was sent');
    expect(resultHeader(live)).toBe('Live test: a real request was sent to the destination');
    expect(resultHeader({ ...live, networkEffects: 'audit_trail' })).toBe('Live test: events were written to the audit trail');
    expect(resultHeader(null)).toBe('');
  });
  it('a result for one destination says so', () => {
    expect(destinationsLine({ ...live, destinations: { tested: 1, total: 2 } })).toBe('Tested 1 of 2 destinations');
    expect(destinationsLine({ ...live, destinations: { tested: 2, total: 2 } })).toBe('Tested 2 of 2 destinations');
    expect(destinationsLine(live)).toBe('');
    expect(destinationsLine({ destinations: { tested: 1, total: 1 } })).toBe('');
  });
  it('lists what was not run', () => {
    expect(omittedLine(simulation)).toBe('Not run: sending the delivery');
    expect(omittedLine(live)).toBe('');
  });
});

describe('unsaved edits are never marked tested', () => {
  it('a test of what is on screen does not count', () => {
    expect(countsAsTested({ ...simulation, target: 'unsaved' }, false)).toBe(false);
    expect(targetLine({ ...simulation, target: 'unsaved' })).toMatch(/not saved, so it is not marked as tested/);
  });
  it('a test of the saved version while edits are pending does not count', () => {
    expect(countsAsTested(simulation, true)).toBe(false);
  });
  it('a test of the saved version with nothing pending does', () => {
    expect(countsAsTested(simulation, false)).toBe(true);
    expect(targetLine(simulation)).toBe('Ran the saved version.');
  });
  it('no declaration, no claim', () => {
    expect(countsAsTested(undefined, false)).toBe(false);
  });
});
