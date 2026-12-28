'use strict';

/** Cancelling an appointment after its reminder went out must not turn "sent" into "cancelled". */

const mockCollection = { findOne: jest.fn(), updateOne: jest.fn(async () => ({ matchedCount: 1 })), insertOne: jest.fn() };
jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({
  getDbSafe: jest.fn(async () => ({ collection: () => mockCollection })),
  toObjectId: (value) => value,
}));

const { invalidateAppointmentReminder } = require('../../src/data/scheduled-integrations');

const cancel = () => invalidateAppointmentReminder(1, {
  integrationId: 'i', appointmentId: '7', revision: 20, eventType: 'APPOINTMENT_CANCELLATION', action: 'CANCEL_PENDING',
});

beforeEach(() => mockCollection.updateOne.mockClear());

it('leaves a sent reminder as sent, and still notes the newer event', async () => {
  mockCollection.findOne.mockResolvedValue({ status: 'SENT', reminderRevision: 10 });
  await expect(cancel()).resolves.toBe(false);
  const { $set, $unset } = mockCollection.updateOne.mock.calls[0][1];
  expect($set).toMatchObject({ reminderRevision: 20, reminderLifecycle: 'CANCEL_PENDING' });
  expect($set.status).toBeUndefined();
  expect($unset).toBeUndefined();
});

it('still cancels one that is waiting', async () => {
  mockCollection.findOne.mockResolvedValue({ status: 'PENDING', reminderRevision: 10 });
  await expect(cancel()).resolves.toBe(true);
  expect(mockCollection.updateOne.mock.calls[0][1].$set.status).toBe('CANCELLED');
});
