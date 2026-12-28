'use strict';

/**
 * A reminder must not reach someone whose appointment was cancelled, whatever the cancellation
 * carries and whether or not the integration is switched on at the time.
 * The whole path is exercised by test/scripts/verify-appointment-reminders.js.
 */

jest.mock('../../src/config', () => ({ eventAudit: { enabled: false } }));
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/utils/event-utils', () => ({ generateEventKey: jest.fn(() => 'key') }));
jest.mock('../../src/processor/event-deduplication', () => ({ isEventProcessed: jest.fn(() => false), markEventProcessed: jest.fn() }));
jest.mock('../../src/processor/event-processor', () => ({ processEvent: jest.fn(async () => ({ deliveryResults: [] })) }));
jest.mock('../../src/data', () => ({
  resolveOrgIdFromEvent: jest.fn(() => 1),
  isEventAlreadyProcessed: jest.fn(async () => false),
  listInvalidationProfiles: jest.fn(),
  cancelScheduledIntegrationsByMatch: jest.fn(async () => 1),
  listConditionProfiles: jest.fn(async () => []),
  listIntegrationsForProcessing: jest.fn(async () => []),
  markEventComplete: jest.fn(),
  saveProcessedEvent: jest.fn(),
}));

const data = require('../../src/data');
const { createEventHandler } = require('../../src/processor/event-handler');

const profile = (action) => ({
  integrationId: 'cfg',
  subjectType: 'APPOINTMENT',
  subjectExtraction: { mode: 'PATHS', paths: { apptRID: ['appt.apptRID'] } },
  lifecycleRule: { eventTypes: ['CHANGE'], action, matchKeys: ['apptRID'] },
});

async function cancelledIds(action, appt) {
  data.listInvalidationProfiles.mockResolvedValue([profile(action)]);
  data.cancelScheduledIntegrationsByMatch.mockClear();
  await createEventHandler('mysql')(
    { id: 1, event_type: 'CHANGE', payload: { appt } },
    { ack: jest.fn(), nack: jest.fn() },
  );
  return data.cancelScheduledIntegrationsByMatch.mock.calls.map(([, criteria]) => criteria.subject.data.apptRID);
}

describe('which appointment a change cancels', () => {
  it('a cancellation cancels the appointment it names, and the one it was before', async () => {
    expect(await cancelledIds('CANCEL_PENDING', { apptRID: '204', previousValues: { apptRID: '104' } })).toEqual(['104', '204']);
  });

  it('a plain cancellation cancels once', async () => {
    expect(await cancelledIds('CANCEL_PENDING', { apptRID: '204' })).toEqual(['204']);
  });

  it('a reschedule cancels only the earlier appointment', async () => {
    expect(await cancelledIds('RESCHEDULE_PENDING', { apptRID: '204', previousValues: { apptRID: '104' } })).toEqual(['104']);
  });
});
