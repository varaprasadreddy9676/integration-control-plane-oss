'use strict';

jest.mock('../../src/logger', () => ({ log: jest.fn(), logError: jest.fn() }));
jest.mock('../../src/mongodb', () => ({
  isConnected: jest.fn(() => true),
  getDbSafe: jest.fn(),
  toObjectId: jest.fn((value) => value),
}));

const { mapIntegrationFromMongo, mapScheduledIntegrationFromMongo } = require('../../src/data/helpers');
const { getReminderExpirationDetails } = require('../../src/processor/scheduler-worker');

const date = new Date('2026-12-01T10:00:00Z');

describe('production document shapes', () => {
  it('maps legacy integration documents with encrypted secret variants and action arrays', () => {
    const integration = mapIntegrationFromMongo({
      _id: { toString: () => 'integration-1' }, orgId: 648, name: 'Legacy', eventType: 'APPOINTMENT_CREATED',
      targetUrl: 'https://example.test', encryptedSecrets: { auth: 'v1' },
      outgoingAuthType: 'CUSTOM_HEADERS', outgoingAuthConfig: { headers: { authorization: 'encrypted-value' } },
      actions: [{ kind: 'HTTP', targetUrl: 'https://example.test' }, null],
      isActive: 1,
    });
    expect(integration).toMatchObject({
      id: 'integration-1', eventType: 'APPOINTMENT_CREATED', direction: 'OUTBOUND', isActive: true,
      outgoingAuthConfig: { headers: { authorization: 'encrypted-value' } },
      actions: [{ kind: 'HTTP', targetUrl: 'https://example.test' }, null],
    });
  });

  it('maps legacy scheduled rows and keeps reminder lifecycle fields optional', () => {
    const scheduled = mapScheduledIntegrationFromMongo({
      _id: { toString: () => 'scheduled-1' }, orgId: 648, integrationConfigId: 'integration-1',
      scheduledFor: date, status: 'PENDING', payload: {}, lifecycleRules: null, createdAt: date, updatedAt: date,
    });
    expect(scheduled).toMatchObject({
      id: 'scheduled-1', orgId: 648, integrationConfigId: 'integration-1',
      scheduledFor: date.toISOString(), status: 'PENDING', lifecycleRules: [], reminderLifecycle: null,
    });
  });

  it('expires an appointment-shaped production row using its stored epoch values', () => {
    const appointmentAt = date.getTime();
    expect(getReminderExpirationDetails({
      integrationName: 'Appointment reminder', reminderDueAt: appointmentAt - 3600000,
      reminderAppointmentAt: appointmentAt, scheduledFor: new Date(appointmentAt - 3600000).toISOString(),
    }, { name: 'Appointment reminder' }, date)).toMatchObject({ expired: true, overdueMinutes: 0 });
  });
});
