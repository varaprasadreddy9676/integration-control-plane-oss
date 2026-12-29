'use strict';

const mockScheduledCollection = {
  find: jest.fn(),
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  insertOne: jest.fn(),
  updateMany: jest.fn(),
  aggregate: jest.fn(),
};
const mockCancelTombstoneCollection = { find: jest.fn(), insertOne: jest.fn() };

const mockDb = {
  collection: jest.fn((name) => {
    if (name === 'scheduled_integrations') return mockScheduledCollection;
    if (name === 'scheduled_cancel_tombstones') return mockCancelTombstoneCollection;
    throw new Error(`Unexpected collection: ${name}`);
  }),
};

jest.mock('../../src/mongodb', () => ({
  isConnected: jest.fn(() => true),
  getDbSafe: jest.fn().mockResolvedValue(mockDb),
  toObjectId: jest.fn((value) => (value ? `oid:${value}` : null)),
}));

jest.mock('../../src/logger', () => ({
  log: jest.fn(),
  logError: jest.fn(),
}));

const scheduledIntegrations = require('../../src/data/scheduled-integrations');

describe('scheduled-integrations data layer', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockScheduledCollection.find.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([]),
    });
    mockScheduledCollection.findOne.mockResolvedValue(null);
    mockScheduledCollection.findOneAndUpdate.mockResolvedValue({ value: null });
    mockScheduledCollection.insertOne.mockResolvedValue({ insertedId: 'scheduled-1' });
    mockScheduledCollection.updateMany.mockResolvedValue({ modifiedCount: 0 });
    mockScheduledCollection.aggregate.mockReturnValue({ toArray: jest.fn().mockResolvedValue([{ total: 4, pending: 2, overdue: 1, processing: 0, sent: 1, failed: 0, cancelled: 0 }]) });
    mockCancelTombstoneCollection.find.mockReturnValue({ sort: jest.fn().mockReturnThis(), toArray: jest.fn().mockResolvedValue([]) });
    mockCancelTombstoneCollection.insertOne.mockResolvedValue({ insertedId: 'tombstone-1' });
  });

  it('does not draw a trend because waiting deliveries are intentionally unbounded', async () => {
    const stats = await scheduledIntegrations.getScheduledIntegrationsStats(999, { terminalWindowDays: 2 });

    expect(stats).toMatchObject({ total: 4, pending: 2, sent: 1 });
    expect(stats.trend).toBeUndefined();
    const [pipeline] = mockScheduledCollection.aggregate.mock.calls[0];
    expect(pipeline[0].$match.$or).toEqual([
      { status: { $in: ['PENDING', 'OVERDUE', 'PROCESSING'] } },
      { scheduledFor: { $gte: expect.any(Date) } },
    ]);
  });

  it('creates a cancelled row when a matching cancel tombstone exists', async () => {
    mockCancelTombstoneCollection.find.mockReturnValue({ sort: jest.fn().mockReturnThis(), toArray: jest.fn().mockResolvedValue([{
      orgId: 648,
      subject: { subjectType: 'appointment', data: { appointmentId: 'appt-1' } },
      action: 'CANCEL_PENDING',
      eventType: 'APPOINTMENT_CANCELLATION',
      cancelledAt: new Date('2026-11-29T00:00:00Z'),
    }]) });
    await scheduledIntegrations.createScheduledIntegration({
      integrationConfigId: 'cfg-1', integrationName: 'Reminder', orgId: 648,
      eventType: 'APPOINTMENT_CONFIRMATION', scheduledFor: new Date(Date.now() + 3600000),
      payload: {}, subject: { subjectType: 'appointment', data: { appointmentId: 'appt-1' } },
      lifecycleRules: [{ eventTypes: ['APPOINTMENT_CANCELLATION'], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] }],
    });
    expect(mockScheduledCollection.insertOne).toHaveBeenCalledWith(expect.objectContaining({
      status: 'CANCELLED',
      cancellationInfo: expect.objectContaining({ reason: 'cancel-before-create', eventType: 'APPOINTMENT_CANCELLATION' }),
    }));
  });

  it('creates one stable appointment row and marks a cancellation against it', async () => {
    const inserted = [];
    mockScheduledCollection.insertOne.mockImplementation(async (doc) => { inserted.push(doc); return { insertedId: doc._id }; });
    await scheduledIntegrations.createScheduledIntegration({
      integrationConfigId: 'reminder-cfg', integrationName: 'Appointment reminder', orgId: 648,
      eventType: 'APPOINTMENT_CONFIRMATION', scheduledFor: new Date(Date.now() + 60000), payload: {},
      appointmentReminder: { reminderAppointmentId: '42', reminderAppointmentAt: Date.now() + 3600000, reminderRevision: 100 },
    });
    expect(inserted[0]).toMatchObject({ reminderAppointmentId: '42', reminderRevision: 100, reminderLifecycle: null });

    const row = inserted[0];
    mockScheduledCollection.findOne.mockResolvedValue(row);
    mockScheduledCollection.updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    await scheduledIntegrations.invalidateAppointmentReminder(648, {
      integrationId: 'reminder-cfg', integrationName: 'Appointment reminder', appointmentId: '42',
      revision: 101, eventType: 'APPOINTMENT_CANCELLED', action: 'CANCEL_PENDING',
    });
    expect(mockScheduledCollection.updateOne).toHaveBeenCalledWith(expect.objectContaining({
      _id: expect.any(String), reminderRevision: 100, status: 'PENDING',
    }), expect.objectContaining({ $set: expect.objectContaining({ reminderLifecycle: 'CANCEL_PENDING', status: 'CANCELLED' }) }));
  });

  it('authorizes dispatch only once for the active processing claim before appointment time', async () => {
    mockScheduledCollection.updateOne = jest.fn().mockResolvedValueOnce({ matchedCount: 1 }).mockResolvedValueOnce({ matchedCount: 0 });
    const claim = { id: 'scheduled-1', reminderRevision: 101, reminderAppointmentAt: Date.now() + 60000,
      processingStartedAt: new Date(), processingLeaseToken: 'lease-1' };
    await expect(scheduledIntegrations.authorizeAppointmentReminderDispatch(claim)).resolves.toBe(true);
    await expect(scheduledIntegrations.authorizeAppointmentReminderDispatch(claim)).resolves.toBe(false);
    expect(mockScheduledCollection.updateOne).toHaveBeenCalledWith(expect.objectContaining({
      status: 'PROCESSING', reminderRevision: 101, reminderDispatchAt: null,
      reminderLifecycle: null, reminderAppointmentAt: expect.objectContaining({ $gt: expect.any(Number) }),
      reminderDispatchedSlots: { $ne: claim.reminderAppointmentAt },
    }), expect.objectContaining({ $set: expect.objectContaining({ reminderDispatchAt: expect.any(Date) }) }));
  });

  it('clears the old reminder slot when an appointment is rescheduled', async () => {
    const existing = { _id: 'row-1', orgId: 648, integrationConfigId: 'oid:reminder-cfg',
      reminderAppointmentId: '42', reminderRevision: 100, reminderLatestEvent: 100,
      reminderAppointmentAt: 1900000000000, reminderLifecycle: 'RESCHEDULE_PENDING', status: 'CANCELLED' };
    mockScheduledCollection.findOne.mockResolvedValue(existing);
    mockScheduledCollection.updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    await scheduledIntegrations.createScheduledIntegration({
      integrationConfigId: 'reminder-cfg', integrationName: 'Appointment reminder', orgId: 648,
      eventType: 'APPOINTMENT_RESCHEDULED', scheduledFor: new Date(1900000000000 - 3600000), payload: {},
      appointmentReminder: { reminderAppointmentId: '42', reminderAppointmentAt: 1900000000000,
        reminderDueAt: 1899996400000, reminderRevision: 101 },
    });
    expect(mockScheduledCollection.updateOne).toHaveBeenCalledWith(expect.objectContaining({
      reminderLifecycle: 'RESCHEDULE_PENDING', status: 'CANCELLED', reminderRevision: 100,
    }), expect.objectContaining({
      $set: expect.objectContaining({ reminderLifecycle: null, reminderRevision: 101, status: 'PENDING' }),
      $unset: expect.objectContaining({ reminderDispatchAt: '' }),
    }));
  });

  it('uses the newest matching lifecycle tombstone when an appointment is rescheduled after cancellation', async () => {
    const cursor = { sort: jest.fn().mockReturnThis(), toArray: jest.fn().mockResolvedValue([
      {
        action: 'RESCHEDULE_PENDING',
        eventType: 'APPOINTMENT_RESCHEDULED',
        rescheduledFor: new Date('2026-11-29T19:00:00Z'),
        subject: { subjectType: 'appointment', data: { appointmentId: 'appt-1' } },
        createdAt: new Date('2026-11-29T18:00:00Z'),
      },
      {
        action: 'CANCEL_PENDING',
        eventType: 'APPOINTMENT_CANCELLATION',
        subject: { subjectType: 'appointment', data: { appointmentId: 'appt-1' } },
        createdAt: new Date('2026-11-29T17:00:00Z'),
      },
    ]) };
    mockCancelTombstoneCollection.find.mockReturnValue(cursor);
    await scheduledIntegrations.createScheduledIntegration({
      integrationConfigId: 'cfg-1', integrationName: 'Reminder', orgId: 648,
      eventType: 'APPOINTMENT_CONFIRMATION', scheduledFor: new Date('2026-11-29T20:00:00Z'),
      payload: {}, subject: { subjectType: 'appointment', data: { appointmentId: 'appt-1' } },
      lifecycleRules: [
        { eventTypes: ['APPOINTMENT_CANCELLATION'], action: 'CANCEL_PENDING', matchKeys: ['appointmentId'] },
        { eventTypes: ['APPOINTMENT_RESCHEDULED'], action: 'RESCHEDULE_PENDING', matchKeys: ['appointmentId'] },
      ],
    });
    expect(cursor.sort).toHaveBeenCalledWith({ cancelledAt: -1, createdAt: -1, _id: -1 });
    expect(mockScheduledCollection.insertOne).toHaveBeenCalledWith(expect.objectContaining({
      scheduledFor: new Date('2026-11-29T19:00:00Z'),
    }));
  });

  it('does not carry a replacement appointment time onto a tombstone for the previous appointment id', async () => {
    mockScheduledCollection.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) });
    const lifecycleRule = {
      eventTypes: ['APPOINTMENT_RESCHEDULED'], action: 'RESCHEDULE_PENDING', matchKeys: ['appointmentId'],
      rescheduleTimePath: 'appointmentTime',
    };
    await scheduledIntegrations.cancelScheduledIntegrationsByMatch(648, {
      eventType: 'APPOINTMENT_RESCHEDULED', integrationConfigId: 'cfg-1',
      subject: { subjectType: 'appointment', data: { appointmentId: 'appt-old' } },
      lifecycleRule,
      subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointmentId' } },
      eventPayload: {
        appointmentId: 'appt-new', previousValues: { appointmentId: 'appt-old' },
        appointmentTime: '2026-11-30T03:00:00.000Z',
      },
    });

    expect(mockCancelTombstoneCollection.insertOne).toHaveBeenCalledWith(expect.not.objectContaining({
      rescheduledFor: expect.any(Date),
    }));
  });

  it('keeps the new due time on a reschedule tombstone when the appointment id is unchanged', async () => {
    mockScheduledCollection.find.mockReturnValue({ toArray: jest.fn().mockResolvedValue([]) });
    const dueAt = '2026-11-30T03:00:00.000Z';
    await scheduledIntegrations.cancelScheduledIntegrationsByMatch(648, {
      eventType: 'APPOINTMENT_RESCHEDULED', integrationConfigId: 'cfg-1',
      subject: { subjectType: 'appointment', data: { appointmentId: 'appt-same' } },
      lifecycleRule: {
        eventTypes: ['APPOINTMENT_RESCHEDULED'], action: 'RESCHEDULE_PENDING', matchKeys: ['appointmentId'],
        rescheduleTimePath: 'appointmentTime',
      },
      subjectExtraction: { mode: 'PATHS', paths: { appointmentId: 'appointmentId' } },
      eventPayload: { appointmentId: 'appt-same', appointmentTime: dueAt },
    });

    expect(mockCancelTombstoneCollection.insertOne).toHaveBeenCalledWith(expect.objectContaining({
      rescheduledFor: new Date(dueAt),
    }));
  });

  it('suppresses duplicate reminder creation when an identical reminder was already sent', async () => {
    mockScheduledCollection.findOne.mockResolvedValue({
      _id: 'existing-1',
      __KEEP___KEEP_integrationConfig__Id__: 'oid:cfg-1',
      __KEEP_integrationName__: 'Clinic - Reminder 2 (T-3hrs)',
      orgId: 648,
      status: 'SENT',
      scheduledFor: new Date('2026-03-11T05:30:00.000Z'),
      payload: {
        metadata: {
          messageType: 'reminder_2_t3',
          appointmentDate: '2026-03-11',
        },
      },
      originalPayload: {
        appt: {
          bookingNumber: 'LF-11032026-34',
          apptDate: '2026-03-11',
        },
      },
      createdAt: new Date('2026-03-10T17:55:55.432Z'),
      updatedAt: new Date('2026-03-11T06:54:22.342Z'),
    });

    const result = await scheduledIntegrations.createScheduledIntegration({
      __KEEP___KEEP_integrationConfig__Id__: 'cfg-1',
      __KEEP_integrationName__: 'Clinic - Reminder 2 (T-3hrs)',
      orgId: 648,
      originalEventId: 903865,
      eventType: 'APPOINTMENT_CONFIRMATION',
      scheduledFor: new Date('2026-03-11T05:30:00.000Z').toISOString(),
      payload: {
        metadata: {
          messageType: 'reminder_2_t3',
          appointmentDate: '2026-03-11',
        },
      },
      originalPayload: {
        appt: {
          bookingNumber: 'LF-11032026-34',
          apptDate: '2026-03-11',
        },
      },
      targetUrl: 'https://api.qikchat.in/v1/messages',
      httpMethod: 'POST',
    });

    expect(mockScheduledCollection.insertOne).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        id: 'existing-1',
        status: 'SENT',
      })
    );
  });

  it('updates an existing pending reminder instead of inserting a duplicate', async () => {
    mockScheduledCollection.findOne.mockResolvedValue({
      _id: 'existing-2',
      __KEEP___KEEP_integrationConfig__Id__: 'oid:cfg-1',
      __KEEP_integrationName__: 'Clinic - Reminder 2 (T-3hrs)',
      orgId: 648,
      status: 'PENDING',
      scheduledFor: new Date('2026-03-11T05:30:00.000Z'),
      payload: {
        metadata: {
          messageType: 'reminder_2_t3',
          appointmentDate: '2026-03-11',
        },
      },
      originalPayload: {
        appt: {
          bookingNumber: 'LF-11032026-34',
          apptDate: '2026-03-11',
        },
      },
      createdAt: new Date('2026-03-10T14:00:41.826Z'),
      updatedAt: new Date('2026-03-10T14:00:41.826Z'),
    });
    mockScheduledCollection.findOneAndUpdate.mockResolvedValue({
      value: {
        _id: 'existing-2',
        __KEEP___KEEP_integrationConfig__Id__: 'oid:cfg-1',
        __KEEP_integrationName__: 'Clinic - Reminder 2 (T-3hrs)',
        orgId: 648,
        status: 'PENDING',
        scheduledFor: new Date('2026-03-11T05:30:00.000Z'),
        payload: {
          metadata: {
            messageType: 'reminder_2_t3',
            appointmentDate: '2026-03-11',
          },
        },
        originalPayload: {
          appt: {
            bookingNumber: 'LF-11032026-34',
            apptDate: '2026-03-11',
          },
        },
        createdAt: new Date('2026-03-10T14:00:41.826Z'),
        updatedAt: new Date('2026-03-10T17:55:55.432Z'),
      },
    });

    const result = await scheduledIntegrations.createScheduledIntegration({
      __KEEP___KEEP_integrationConfig__Id__: 'cfg-1',
      __KEEP_integrationName__: 'Clinic - Reminder 2 (T-3hrs)',
      orgId: 648,
      originalEventId: 903864,
      eventType: 'APPOINTMENT_CONFIRMATION',
      scheduledFor: new Date('2026-03-11T05:30:00.000Z').toISOString(),
      payload: {
        metadata: {
          messageType: 'reminder_2_t3',
          appointmentDate: '2026-03-11',
        },
      },
      originalPayload: {
        appt: {
          bookingNumber: 'LF-11032026-34',
          apptDate: '2026-03-11',
        },
      },
      targetUrl: 'https://api.qikchat.in/v1/messages',
      httpMethod: 'POST',
    });

    expect(mockScheduledCollection.insertOne).not.toHaveBeenCalled();
    expect(mockScheduledCollection.findOneAndUpdate).toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        id: 'existing-2',
        status: 'PENDING',
      })
    );
  });

  it('dedupes by originalEventId when booking metadata is unavailable', async () => {
    mockScheduledCollection.findOne.mockResolvedValue({
      _id: 'existing-3',
      __KEEP___KEEP_integrationConfig__Id__: 'oid:cfg-1',
      __KEEP_integrationName__: 'Clinic - Reminder 1 (D-24hrs)',
      orgId: 648,
      status: 'PENDING',
      scheduledFor: new Date('2026-03-10T04:00:00.000Z'),
      payload: {},
      originalPayload: {
        appt: {},
      },
      createdAt: new Date('2026-03-09T04:41:09.491Z'),
      updatedAt: new Date('2026-03-09T04:41:09.491Z'),
      originalEventId: 821777,
      eventType: 'APPOINTMENT_CONFIRMATION',
    });
    mockScheduledCollection.findOneAndUpdate.mockResolvedValue({
      value: {
        _id: 'existing-3',
        __KEEP___KEEP_integrationConfig__Id__: 'oid:cfg-1',
        __KEEP_integrationName__: 'Clinic - Reminder 1 (D-24hrs)',
        orgId: 648,
        status: 'PENDING',
        scheduledFor: new Date('2026-03-10T05:52:00.000Z'),
        payload: {},
        originalPayload: {
          appt: {},
        },
        createdAt: new Date('2026-03-09T04:41:09.491Z'),
        updatedAt: new Date('2026-03-09T04:41:09.491Z'),
        originalEventId: 821777,
        eventType: 'APPOINTMENT_CONFIRMATION',
      },
    });

    const result = await scheduledIntegrations.createScheduledIntegration({
      __KEEP___KEEP_integrationConfig__Id__: 'cfg-1',
      __KEEP_integrationName__: 'Clinic - Reminder 1 (D-24hrs)',
      orgId: 648,
      originalEventId: 821777,
      eventType: 'APPOINTMENT_CONFIRMATION',
      scheduledFor: new Date('2026-03-10T05:52:00.000Z').toISOString(),
      payload: {},
      originalPayload: {
        appt: {},
      },
      targetUrl: 'https://api.qikchat.in/v1/messages',
      httpMethod: 'POST',
    });

    expect(mockScheduledCollection.insertOne).not.toHaveBeenCalled();
    expect(mockScheduledCollection.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        originalEventId: 821777,
        eventType: 'APPOINTMENT_CONFIRMATION',
      }),
      expect.any(Object)
    );
    expect(result).toEqual(
      expect.objectContaining({
        id: 'existing-3',
        status: 'PENDING',
      })
    );
  });

  it('streams historical scheduled deliveries for export without the operational two-day cutoff', async () => {
    const historicalRow = {
      _id: 'historical-1',
      integrationConfigId: 'oid:cfg-1',
      integrationName: 'Reminder delivery',
      orgId: 33,
      status: 'SENT',
      scheduledFor: new Date('2025-01-01T08:00:00.000Z'),
      eventType: 'APPOINTMENT_REMINDER',
      createdAt: new Date('2025-01-01T07:00:00.000Z'),
      updatedAt: new Date('2025-01-01T08:00:00.000Z'),
    };
    const cursor = {
      sort: jest.fn().mockReturnThis(),
      close: jest.fn().mockResolvedValue(undefined),
      async *[Symbol.asyncIterator]() {
        yield historicalRow;
      },
    };
    mockScheduledCollection.find.mockReturnValue(cursor);
    const rows = [];

    await scheduledIntegrations.streamScheduledIntegrationsForExport(
      33,
      { status: 'SENT', eventType: 'APPOINTMENT_REMINDER' },
      async (row) => rows.push(row)
    );

    expect(mockScheduledCollection.find).toHaveBeenCalledWith({
      orgId: 33,
      status: 'SENT',
      eventType: 'APPOINTMENT_REMINDER',
    });
    expect(cursor.sort).toHaveBeenCalledWith({ scheduledFor: -1 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual(expect.objectContaining({ id: 'historical-1', status: 'SENT' }));
    expect(cursor.close).toHaveBeenCalled();
  });

  it('stores normalized subject metadata and cancelOnEvents on newly scheduled rows', async () => {
    await scheduledIntegrations.createScheduledIntegration({
      __KEEP___KEEP_integrationConfig__Id__: 'cfg-2',
      __KEEP_integrationName__: 'Generic Reminder',
      orgId: 648,
      originalEventId: 903900,
      eventType: 'APPOINTMENT_CONFIRMATION',
      scheduledFor: new Date('2026-03-21T08:30:00.000Z').toISOString(),
      payload: {},
      originalPayload: {
        appt: {
          bookingNumber: 'LF-21032026-12',
        },
      },
      targetUrl: 'https://example.com/reminders',
      httpMethod: 'POST',
      subject: {
        subjectType: 'APPOINTMENT',
        eventType: 'APPOINTMENT_CONFIRMATION',
        action: 'create',
        data: {
          appointment_id: 4153193,
          patient_ref: 59499673,
          booking_ref: 'LF-21032026-12',
        },
      },
      subjectExtraction: {
        mode: 'PATHS',
        paths: {
          appointment_id: 'appt.apptRID',
          patient_ref: 'appt.patientRID',
          booking_ref: 'appt.bookingNumber',
        },
      },
      lifecycleRules: [
        {
          eventTypes: ['APPOINTMENT_CANCELLATION', 'APPOINTMENT_RESCHEDULED'],
          action: 'CANCEL_PENDING',
          matchKeys: ['appointment_id', 'booking_ref'],
        },
      ],
      cancelOnEvents: ['APPOINTMENT_CANCELLATION', 'APPOINTMENT_RESCHEDULED'],
    });

    expect(mockScheduledCollection.insertOne).toHaveBeenCalledWith(
      expect.objectContaining({
        subject: expect.objectContaining({
          subjectType: 'APPOINTMENT',
          data: expect.objectContaining({
            booking_ref: 'LF-21032026-12',
          }),
        }),
        subjectExtraction: expect.objectContaining({
          mode: 'PATHS',
        }),
        lifecycleRules: [
          expect.objectContaining({
            action: 'CANCEL_PENDING',
            matchKeys: ['appointment_id', 'booking_ref'],
          }),
        ],
        cancelOnEvents: ['APPOINTMENT_CANCELLATION', 'APPOINTMENT_RESCHEDULED'],
      })
    );
  });

  it('claims scheduled rows with subject metadata for recurring propagation', async () => {
    mockScheduledCollection.findOneAndUpdate
      .mockResolvedValueOnce({
        value: {
          _id: 'pending-1',
          __KEEP___KEEP_integrationConfig__Id__: 'oid:cfg-9',
          __KEEP_integrationName__: 'Recurring Reminder',
          orgId: 648,
          originalEventId: 910001,
          eventType: 'APPOINTMENT_CONFIRMATION',
          scheduledFor: new Date('2026-03-21T08:30:00.000Z'),
          status: 'PROCESSING',
          payload: {},
          originalPayload: {},
          targetUrl: 'https://example.com/reminders',
          httpMethod: 'POST',
          subject: {
            subjectType: 'APPOINTMENT',
            data: {
              appointment_id: '4153193',
              booking_ref: 'LF-21032026-12',
            },
          },
          lifecycleRules: [
            {
              eventTypes: ['APPOINTMENT_CANCELLATION'],
              action: 'CANCEL_PENDING',
              matchKeys: ['appointment_id'],
            },
          ],
          cancelOnEvents: ['APPOINTMENT_CANCELLATION'],
          recurringConfig: { interval: 3600000, occurrenceNumber: 1 },
          createdAt: new Date('2026-03-20T10:00:00.000Z'),
        },
      })
      .mockResolvedValueOnce({ value: null });

    const rows = await scheduledIntegrations.getPendingScheduledIntegrations(1);

    expect(rows).toEqual([
      expect.objectContaining({
        id: 'pending-1',
        subject: expect.objectContaining({
          data: expect.objectContaining({
            appointment_id: '4153193',
            booking_ref: 'LF-21032026-12',
          }),
        }),
        cancelOnEvents: ['APPOINTMENT_CANCELLATION'],
      }),
    ]);
  });

  it('matches new-system rows by generic extracted subject keys', async () => {
    mockScheduledCollection.find.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          _id: 'scheduled-2',
          __KEEP_integrationName__: 'Generic Reminder',
          status: 'PENDING',
          scheduledFor: new Date('2026-03-20T10:00:00.000Z'),
          eventType: 'APPOINTMENT_CONFIRMATION',
          subject: {
            subjectType: 'APPOINTMENT',
            data: {
              appointment_id: '4153193',
              booking_ref: 'LF-21032026-12',
            },
          },
          lifecycleRules: [
            {
              eventTypes: ['APPOINTMENT_CANCELLATION'],
              action: 'CANCEL_PENDING',
              matchKeys: ['appointment_id', 'booking_ref'],
            },
          ],
          cancelOnEvents: ['APPOINTMENT_CANCELLATION'],
        },
      ]),
    });
    mockScheduledCollection.updateMany.mockResolvedValue({ modifiedCount: 1 });

    const cancelledCount = await scheduledIntegrations.cancelScheduledIntegrationsByMatch(648, {
      eventType: 'APPOINTMENT_CANCELLATION',
      integrationConfigId: 'cfg-2',
      subject: {
        subjectType: 'APPOINTMENT',
        data: {
          appointment_id: '4153193',
          booking_ref: 'LF-21032026-12',
        },
      },
      lifecycleRule: {
        eventTypes: ['APPOINTMENT_CANCELLATION'],
        action: 'CANCEL_PENDING',
        matchKeys: ['appointment_id', 'booking_ref'],
      },
    });

    expect(cancelledCount).toBe(1);
    expect(mockScheduledCollection.find).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: 648,
        integrationConfigId: 'oid:cfg-2',
        status: { $in: ['PENDING', 'OVERDUE', 'PROCESSING'] },
      }),
      expect.any(Object)
    );
    expect(mockScheduledCollection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: 648,
        _id: { $in: ['scheduled-2'] },
        status: { $in: ['PENDING', 'OVERDUE'] },
      }),
      expect.any(Object)
    );
  });

  it('rebuilds legacy row subjects from original payload using stored subjectExtraction', async () => {
    mockScheduledCollection.find.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          _id: 'scheduled-legacy',
          __KEEP_integrationName__: 'Legacy Reminder',
          status: 'OVERDUE',
          scheduledFor: new Date('2026-03-20T10:00:00.000Z'),
          eventType: 'APPOINTMENT_CONFIRMATION',
          subject: null,
          originalPayload: {
            appt: {
              apptRID: 4153193,
              bookingNumber: 'LF-21032026-12',
            },
          },
          subjectExtraction: {
            mode: 'PATHS',
            paths: {
              appointment_id: 'appt.apptRID',
              booking_ref: 'appt.bookingNumber',
            },
          },
          lifecycleRules: [],
          cancelOnEvents: ['APPOINTMENT_CANCELLATION'],
        },
      ]),
    });
    mockScheduledCollection.updateMany.mockResolvedValue({ modifiedCount: 1 });

    const cancelledCount = await scheduledIntegrations.cancelScheduledIntegrationsByMatch(648, {
      eventType: 'APPOINTMENT_CANCELLATION',
      integrationConfigId: 'cfg-legacy',
      subject: {
        subjectType: 'APPOINTMENT',
        data: {
          appointment_id: '4153193',
          booking_ref: 'LF-21032026-12',
        },
      },
      lifecycleRule: {
        eventTypes: ['APPOINTMENT_CANCELLATION'],
        action: 'CANCEL_PENDING',
        matchKeys: ['appointment_id', 'booking_ref'],
      },
      subjectExtraction: {
        mode: 'PATHS',
        paths: {
          appointment_id: 'appt.apptRID',
          booking_ref: 'appt.bookingNumber',
        },
      },
    });

    expect(cancelledCount).toBe(1);
    expect(mockScheduledCollection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: { $in: ['scheduled-legacy'] },
        orgId: 648,
      }),
      expect.any(Object)
    );
  });

  it('cancels old-format rows (no subjectExtraction on row) by falling back to criteria.subjectExtraction', async () => {
    // This is the Clinic production scenario: rows were created before the config had subjectExtraction.
    // The row has cancelOnEvents + originalPayload but subject=null and subjectExtraction=null.
    // The system must fall back to criteria.subjectExtraction to re-extract from originalPayload.
    mockScheduledCollection.find.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          _id: 'scheduled-old-format',
          __KEEP_integrationName__: 'Clinic - Reminder 1 (D-24hrs)',
          status: 'PENDING',
          scheduledFor: new Date('2026-04-14T04:30:00.000Z'),
          eventType: 'APPOINTMENT_CONFIRMATION',
          subject: null,           // No subject stored (old row)
          subjectExtraction: null, // No extraction config on row (old row)
          originalPayload: {
            appt: { apptRID: 'APPT-001', apptDate: '2026-04-15', apptTime: '10:00' },
            patient: { fullName: 'John Doe', phone: '9876543210' },
          },
          lifecycleRules: [],
          cancelOnEvents: ['APPOINTMENT_CANCELLATION', 'APPOINTMENT_RESCHEDULED'],
        },
      ]),
    });
    mockScheduledCollection.updateMany.mockResolvedValue({ modifiedCount: 1 });

    const cancelledCount = await scheduledIntegrations.cancelScheduledIntegrationsByMatch(648, {
      eventType: 'APPOINTMENT_CANCELLATION',
      integrationConfigId: '6989f7f40219d4f4d92910e2',
      subject: {
        subjectType: 'APPOINTMENT',
        data: { apptRID: 'APPT-001' },
      },
      lifecycleRule: {
        eventTypes: ['APPOINTMENT_CANCELLATION', 'APPOINTMENT_RESCHEDULED'],
        action: 'CANCEL_PENDING',
        matchKeys: ['apptRID'],
      },
      // criteria.subjectExtraction is the new integration config — used as fallback
      subjectExtraction: {
        mode: 'PATHS',
        paths: { apptRID: ['appt.apptRID', 'apptRID'] },
      },
    });

    expect(cancelledCount).toBe(1);
    expect(mockScheduledCollection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: { $in: ['scheduled-old-format'] },
        status: { $in: ['PENDING', 'OVERDUE'] },
      }),
      expect.any(Object)
    );
  });

  it('does NOT cancel old-format row when cancellation carries a different apptRID', async () => {
    mockScheduledCollection.find.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          _id: 'scheduled-old-format-other',
          __KEEP_integrationName__: 'Clinic - Reminder 1 (D-24hrs)',
          status: 'PENDING',
          scheduledFor: new Date('2026-04-14T04:30:00.000Z'),
          eventType: 'APPOINTMENT_CONFIRMATION',
          subject: null,
          subjectExtraction: null,
          originalPayload: {
            appt: { apptRID: 'APPT-001' },
          },
          lifecycleRules: [],
          cancelOnEvents: ['APPOINTMENT_CANCELLATION', 'APPOINTMENT_RESCHEDULED'],
        },
      ]),
    });
    mockScheduledCollection.updateMany.mockResolvedValue({ modifiedCount: 0 });

    const cancelledCount = await scheduledIntegrations.cancelScheduledIntegrationsByMatch(648, {
      eventType: 'APPOINTMENT_CANCELLATION',
      integrationConfigId: '6989f7f40219d4f4d92910e2',
      subject: {
        subjectType: 'APPOINTMENT',
        data: { apptRID: 'APPT-999' }, // Different appointment
      },
      lifecycleRule: {
        eventTypes: ['APPOINTMENT_CANCELLATION', 'APPOINTMENT_RESCHEDULED'],
        action: 'CANCEL_PENDING',
        matchKeys: ['apptRID'],
      },
      subjectExtraction: {
        mode: 'PATHS',
        paths: { apptRID: ['appt.apptRID', 'apptRID'] },
      },
    });

    expect(cancelledCount).toBe(0);
    expect(mockScheduledCollection.updateMany).not.toHaveBeenCalled();
  });

  it('cancels old-format rows on RESCHEDULE_PENDING when the incoming subject uses the previous appointment RID', async () => {
    mockScheduledCollection.find.mockReturnValue({
      toArray: jest.fn().mockResolvedValue([
        {
          _id: 'scheduled-old-reschedule',
          __KEEP_integrationName__: 'Clinic - Reminder 2 (T-3hrs)',
          status: 'PENDING',
          scheduledFor: new Date('2026-03-28T05:00:00.000Z'),
          eventType: 'APPOINTMENT_CONFIRMATION',
          subject: null,
          subjectExtraction: null,
          originalPayload: {
            appt: {
              apptRID: 4185086,
              apptDate: '2026-03-28',
              apptTime: '13:30:00',
            },
          },
          lifecycleRules: [],
          cancelOnEvents: ['APPOINTMENT_CANCELLATION', 'APPOINTMENT_RESCHEDULED'],
        },
      ]),
    });
    mockScheduledCollection.updateMany.mockResolvedValue({ modifiedCount: 1 });

    const cancelledCount = await scheduledIntegrations.cancelScheduledIntegrationsByMatch(648, {
      eventType: 'APPOINTMENT_RESCHEDULED',
      integrationConfigId: '6989f7f40219d4f4d92910e3',
      subject: {
        subjectType: 'APPOINTMENT',
        data: { apptRID: 4185086 },
      },
      lifecycleRule: {
        eventTypes: ['APPOINTMENT_RESCHEDULED'],
        action: 'RESCHEDULE_PENDING',
        matchKeys: ['apptRID'],
      },
      subjectExtraction: {
        mode: 'PATHS',
        paths: { apptRID: ['appt.apptRID', 'apptRID'] },
      },
    });

    expect(cancelledCount).toBe(1);
    expect(mockScheduledCollection.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        _id: { $in: ['scheduled-old-reschedule'] },
        status: { $in: ['PENDING', 'OVERDUE'] },
      }),
      expect.any(Object)
    );
  });
});
