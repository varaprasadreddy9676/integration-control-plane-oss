'use strict';

/**
 * Appointment reminders: a delayed delivery sent a fixed number of hours before
 * an appointment, kept in step with later booking, reschedule and cancellation
 * events. Everything that differs between tenants or providers lives on the
 * route, under `metadata.appointmentReminder`:
 *
 *   hoursBefore        whole hours before the appointment (1 to 168)
 *   appointmentIdKey   subject key that identifies one appointment
 *   startAt            { dateTimePath } or { datePath, timePath } in the event payload
 *   timezone           IANA zone or fixed offset for local times (default UTC)
 *
 * Reminder sends use the ordinary integration pipeline plus a durable dispatch
 * claim, so lifecycle changes cannot race a duplicate or stale send.
 */

const HOUR_MS = 60 * 60 * 1000;
const CONFIRMATION = 'APPOINTMENT_CONFIRMATION';
const RESCHEDULED = 'APPOINTMENT_RESCHEDULED';
const MAX_HOURS_BEFORE = 168;

function evaluateReminderResponse(httpStatus, responseBody) {
  if (httpStatus === 429) return { accepted: false, retry: true, reason: 'Provider rate limited the request' };
  if (httpStatus >= 200 && httpStatus < 300) {
    let body;
    try { body = JSON.parse(responseBody); } catch (_error) { /* Unknown acceptance. */ }
    if (body?.status === true) return { accepted: true };
    if (body?.status === false) return { accepted: false, reason: 'Provider rejected the reminder' };
  }
  return { accepted: false, reason: httpStatus >= 400 && httpStatus < 500
    ? `Provider rejected the reminder (HTTP ${httpStatus})`
    : `Provider acceptance unknown (HTTP ${httpStatus}); reconcile before resending` };
}

function getPathValue(source, path) {
  if (!path || typeof path !== 'string') return undefined;
  return path.split('.').reduce((value, key) => (value === null || value === undefined ? undefined : value[key]), source);
}

const FIXED_OFFSET = /^([+-])(\d{2}):(\d{2})$/;

function isUtc(zone) {
  return zone === 'UTC' || zone === 'Z';
}

function isValidTimezone(zone) {
  if (typeof zone !== 'string' || !zone) return false;
  if (isUtc(zone)) return true;
  const fixed = FIXED_OFFSET.exec(zone);
  if (fixed) return Number(fixed[2]) <= 23 && Number(fixed[3]) <= 59;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch (_error) {
    return false;
  }
}

function zoneOffsetMinutes(zone, epochMs) {
  if (isUtc(zone)) return 0;
  const fixed = FIXED_OFFSET.exec(zone);
  if (fixed) return (fixed[1] === '-' ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3]));
  const second = Math.floor(epochMs / 1000) * 1000;
  const parts = {};
  new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(second)).forEach((part) => { parts[part.type] = part.value; });
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return Math.round((asUtc - second) / 60000);
}

function localToEpoch(localAsUtc, zone) {
  const first = zoneOffsetMinutes(zone, localAsUtc);
  const guess = localAsUtc - first * 60000;
  const second = zoneOffsetMinutes(zone, guess);
  return second === first ? guess : localAsUtc - second * 60000;
}

/**
 * Normalises the route's reminder settings. Returns null when the route is not
 * a reminder route; otherwise the settings plus a `problems` list that is empty
 * when they are complete and usable.
 */
function getReminderSettings(integration) {
  const config = integration?.metadata?.appointmentReminder;
  const hours = config?.hoursBefore;
  if (integration?.deliveryMode !== 'DELAYED' || !Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS_BEFORE) {
    return null;
  }

  const problems = [];
  const appointmentIdKey = typeof config.appointmentIdKey === 'string' ? config.appointmentIdKey.trim() : '';
  if (!appointmentIdKey) problems.push('appointmentIdKey is required');

  const startAt = config.startAt || {};
  const hasDateTime = typeof startAt.dateTimePath === 'string' && startAt.dateTimePath;
  const hasDateAndTime = typeof startAt.datePath === 'string' && startAt.datePath
    && typeof startAt.timePath === 'string' && startAt.timePath;
  if (!hasDateTime && !hasDateAndTime) problems.push('startAt needs dateTimePath, or datePath and timePath');

  const timezone = config.timezone === undefined ? 'UTC' : config.timezone;
  if (!isValidTimezone(timezone)) problems.push('timezone must be an IANA zone or a +HH:MM offset');

  return {
    hoursBefore: hours,
    appointmentIdKey,
    startAt: hasDateTime ? { dateTimePath: startAt.dateTimePath } : { datePath: startAt.datePath, timePath: startAt.timePath },
    timezone,
    problems,
  };
}

function getReminderOffset(integration) {
  return getReminderSettings(integration)?.hoursBefore ?? null;
}

function parseDateAndClock(date, time, zone) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const dmy = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(date);
  const clock = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i.exec(time);
  if ((!iso && !dmy) || !clock) return NaN;
  const [year, month, day] = (iso ? iso.slice(1) : [dmy[3], dmy[2], dmy[1]]).map(Number);
  let hour = Number(clock[1]);
  const minute = Number(clock[2]);
  const second = Number(clock[3] || 0);
  const period = clock[4]?.toUpperCase();
  if (hour > 23 || minute > 59 || second > 59 || (period && (hour < 1 || hour > 12))) return NaN;
  if (period) hour = (hour % 12) + (period === 'PM' ? 12 : 0);
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(localAsUtc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return NaN;
  return localToEpoch(localAsUtc, zone);
}

function parseAppointmentStart(payload, settings) {
  if (!payload || typeof payload !== 'object' || !settings) return NaN;
  const { startAt, timezone } = settings;
  if (startAt.dateTimePath) {
    const value = String(getPathValue(payload, startAt.dateTimePath) ?? '').trim();
    const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})?$/i.exec(value);
    if (!match) return NaN;
    const explicit = match[3];
    if (!explicit) return parseDateAndClock(match[1], match[2], timezone);
    return isValidTimezone(explicit.toUpperCase()) ? parseDateAndClock(match[1], match[2], explicit.toUpperCase()) : NaN;
  }
  const date = String(getPathValue(payload, startAt.datePath) ?? '').trim();
  const time = String(getPathValue(payload, startAt.timePath) ?? '').trim();
  return date && time ? parseDateAndClock(date, time, timezone) : NaN;
}

function getReminderRevision(event) {
  const revision = Number(event.id);
  if (event.source !== 'mysql' || !Number.isSafeInteger(revision) || revision <= 0) {
    throw new Error('Appointment reminders require the original numeric MySQL queue ID');
  }
  return revision;
}

function getAppointmentId(subject, key) {
  const value = String(subject?.data?.[key] ?? '').trim();
  return key && /^[1-9]\d*$/.test(value) ? value : null;
}


module.exports = {
  HOUR_MS, CONFIRMATION, RESCHEDULED, getPathValue, getReminderSettings, getReminderOffset, parseAppointmentStart,
  getReminderRevision, getAppointmentId,
  evaluateReminderResponse,
};
