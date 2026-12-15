'use strict';

const {
  getReminderOffset, getReminderSettings, parseAppointmentStart, getAppointmentId, evaluateReminderResponse,
} = require('../../src/services/appointment-reminders');

const route = (appointmentReminder, extra = {}) => ({ deliveryMode: 'DELAYED', metadata: { appointmentReminder }, ...extra });
const baseConfig = { hoursBefore: 24, appointmentIdKey: 'apptRID', startAt: { datePath: 'appt.apptDate', timePath: 'appt.apptTime' } };

describe('getReminderSettings', () => {
  it('is null for non-reminder or invalid-offset routes', () => {
    expect(getReminderSettings({ deliveryMode: 'DELAYED', metadata: {} })).toBeNull();
    expect(getReminderSettings(route({ hoursBefore: 0 }))).toBeNull();
    expect(getReminderSettings(route({ hoursBefore: 24 }, { deliveryMode: 'IMMEDIATE' }))).toBeNull();
    expect(getReminderOffset(route({ hoursBefore: 500 }))).toBeNull();
  });
  it('normalizes complete settings and defaults timezone to UTC', () => {
    expect(getReminderSettings(route(baseConfig))).toMatchObject({ hoursBefore: 24, timezone: 'UTC', problems: [] });
  });
  it('reports missing or invalid settings', () => {
    expect(getReminderSettings(route({ hoursBefore: 3, timezone: 'Mars/Base' })).problems).toEqual(expect.arrayContaining([
      expect.stringMatching(/appointmentIdKey/), expect.stringMatching(/startAt/), expect.stringMatching(/timezone/),
    ]));
  });
});

describe('parseAppointmentStart', () => {
  const at = (config, payload) => parseAppointmentStart(payload, getReminderSettings(route({ ...baseConfig, ...config })));
  it('uses configured date paths and zones', () => {
    const payload = { appt: { apptDate: '2026-12-01', apptTime: '10:30' } };
    expect(at({ timezone: 'Asia/Kolkata' }, payload)).toBe(Date.UTC(2026, 11, 1, 5));
    expect(at({ timezone: 'UTC' }, payload)).toBe(Date.UTC(2026, 11, 1, 10, 30));
    expect(at({ timezone: '-05:00' }, payload)).toBe(Date.UTC(2026, 11, 1, 15, 30));
  });
  it('handles daylight saving and AM/PM formats', () => {
    expect(at({ timezone: 'America/New_York' }, { appt: { apptDate: '2026-01-15', apptTime: '09:00' } })).toBe(Date.UTC(2026, 0, 15, 14));
    expect(at({ timezone: 'America/New_York' }, { appt: { apptDate: '2026-07-15', apptTime: '09:00' } })).toBe(Date.UTC(2026, 6, 15, 13));
    expect(at({}, { appt: { apptDate: '01/12/2026', apptTime: '02:15 PM' } })).toBe(Date.UTC(2026, 11, 1, 14, 15));
  });
  it('supports date-time paths and explicit offsets', () => {
    const config = { startAt: { dateTimePath: 'when' }, timezone: 'Asia/Kolkata' };
    expect(at(config, { when: '2026-12-01T10:30:00' })).toBe(Date.UTC(2026, 11, 1, 5));
    expect(at(config, { when: '2026-12-01T10:30:00Z' })).toBe(Date.UTC(2026, 11, 1, 10, 30));
  });
  it('rejects impossible or unreadable appointment times', () => {
    expect(at({}, {})).toBeNaN();
    expect(at({}, { appt: { apptDate: '2026-02-30', apptTime: '10:00' } })).toBeNaN();
    expect(at({}, { appt: { apptDate: '2026-12-01', apptTime: '25:00' } })).toBeNaN();
  });
});

describe('appointment identity and dispatch response', () => {
  it('accepts only positive integer IDs from the configured subject key', () => {
    expect(getAppointmentId({ data: { apptRID: 42 } }, 'apptRID')).toBe('42');
    expect(getAppointmentId({ data: { id: '7' } }, 'id')).toBe('7');
    expect(getAppointmentId({ data: { apptRID: '0' } }, 'apptRID')).toBeNull();
    expect(getAppointmentId(null, 'apptRID')).toBeNull();
  });
  it('treats accepted, rejected, retryable, and unknown responses distinctly', () => {
    expect(evaluateReminderResponse(200, '{"status":true}').accepted).toBe(true);
    expect(evaluateReminderResponse(400, '{}').reason).toMatch(/rejected/);
    expect(evaluateReminderResponse(429, '{}').retry).toBe(true);
    expect(evaluateReminderResponse(502, '{}').reason).toMatch(/reconcile before resending/);
  });
});
