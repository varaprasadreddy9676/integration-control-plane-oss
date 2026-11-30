'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const runner = require('../run');

test('deferred stage polling covers the observed worker projection delay', () => {
  assert.ok(runner.DEFERRED_STAGE_TIMEOUT_MS >= 60_000);
});

test('inline stage trace polling allows the log projection to settle', () => {
  assert.ok(runner.INLINE_STAGE_TRACE_TIMEOUT_MS >= 10_000);
});

test('t-minus reminder scenarios leave time for the scheduler to observe a future due time', () => {
  const now = Date.parse('2026-11-30T09:22:00.000Z');
  for (const [id, offsetHours] of [['reminder-t-minus-24h', 24], ['reminder-t-minus-3h', 3]]) {
    const appointmentAt = Date.parse(runner.reminderAppointmentTime(id, offsetHours, now));
    const dueAt = appointmentAt - offsetHours * 60 * 60 * 1000;
    assert.ok(dueAt >= now + runner.REMINDER_DUE_BUFFER_MS, `${id} dueAt should stay in the future`);
  }
});
