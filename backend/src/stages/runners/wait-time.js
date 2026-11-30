'use strict';

const HM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function partsAt(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]));
}

function validZone(zone) {
  try { new Intl.DateTimeFormat('en', { timeZone: zone }).format(); return true; } catch (_error) { return false; }
}

function localToInstant({ year, month, day, hour, minute }, zone) {
  if (!validZone(zone)) throw new Error(`Invalid IANA timezone: ${zone}`);
  const desired = Date.UTC(year, month - 1, day, hour, minute);
  const offsets = new Set();
  for (let hours = -36; hours <= 36; hours += 3) {
    const instant = desired + hours * 3600000;
    const p = partsAt(new Date(instant), zone);
    offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - instant);
  }
  const exact = [];
  const forward = [];
  for (const offset of offsets) {
    const instant = desired - offset;
    const p = partsAt(new Date(instant), zone);
    const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    if (local === desired) exact.push(instant);
    else if (local > desired) forward.push({ local, instant });
  }
  if (exact.length) return new Date(Math.min(...exact)); // earlier instant in a repeated hour
  // A nonexistent local time advances to the first valid minute after the gap.
  if (forward.length) {
    let best = null;
    for (let instant = desired - 16 * 3600000; instant <= desired + 16 * 3600000; instant += 60000) {
      const p = partsAt(new Date(instant), zone);
      const local = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
      if (local >= desired && (best === null || local < best.local || (local === best.local && instant < best.instant))) best = { local, instant };
    }
    if (best) return new Date(best.instant);
  }
  throw new Error(`Could not resolve local time in ${zone}`);
}

function addCalendarDay({ year, month, day }, amount = 1) {
  const d = new Date(Date.UTC(year, month - 1, day + amount));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

function resolveZone(zone, scope, integration = {}) {
  if (zone && zone !== 'patient' && zone !== 'org') return zone;
  const event = scope.event || {};
  const patientZone = event.timezone || event.timeZone || event.patientTimezone || (event.patient && (event.patient.timezone || event.patient.timeZone));
  const orgZone = integration.timezone || integration.defaultTimezone || integration.orgTimezone;
  if (zone === 'patient' && patientZone && validZone(patientZone)) return patientZone;
  if (orgZone && validZone(orgZone)) return orgZone;
  return 'UTC';
}

function pathValue(scope, path) {
  return String(path || '').split('.').reduce((value, key) => value && Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined, scope);
}

function dynamicInstant(config, scope, now, integration = {}) {
  if (config.relativeToTimestamp) {
    const { path, offsetSeconds = 0 } = config.relativeToTimestamp;
    const base = new Date(pathValue(scope, path));
    if (!Number.isFinite(base.getTime())) throw new Error(`Missing or invalid timestamp at ${path}`);
    if (!Number.isInteger(offsetSeconds)) throw new Error('offsetSeconds must be a whole number');
    return new Date(base.getTime() + offsetSeconds * 1000);
  }
  if (config.dynamicFromData) {
    const dynamic = config.dynamicFromData;
    const value = pathValue(scope, dynamic.path);
    if (value === undefined || value === null || value === '') throw new Error(`Missing dynamic wait value at ${dynamic.path}`);
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return new Date(now.getTime() + value * 1000);
    if (value && typeof value === 'object' && value.start && value.end) return waitUntil({ now, window: value }, scope, integration);
    if (typeof value !== 'string' || !value.trim()) throw new Error(`Invalid dynamic wait value at ${dynamic.path}`);
    const text = value.trim();
    const duration = /^(\d+)(s|m|h|d)$/.exec(text);
    const instant = new Date(text);
    if (Number.isFinite(instant.getTime())) return instant;
    if (duration) {
      const seconds = Number(duration[1]) * ({ s: 1, m: 60, h: 3600, d: 86400 }[duration[2]]);
      return new Date(now.getTime() + seconds * 1000);
    }
    throw new Error(`Invalid dynamic wait value at ${dynamic.path}`);
  }
  return null;
}

function waitUntil(config, scope = {}, integration = {}) {
  const now = config.now || new Date();
  const { afterSeconds, untilTime, timezone, window } = config;
  const dynamic = dynamicInstant(config, scope, now, integration);
  if (dynamic) return dynamic;
  if (Number.isInteger(afterSeconds)) return new Date(now.getTime() + afterSeconds * 1000);
  const cfg = untilTime || window;
  const zone = resolveZone(cfg.timezone || timezone, scope, integration);
  if (!validZone(zone)) throw new Error(`Invalid IANA timezone: ${zone}`);
  const local = partsAt(now, zone);
  const minuteOfDay = local.hour * 60 + local.minute;
  if (untilTime) {
    const time = typeof untilTime === 'string' ? untilTime : untilTime.time;
    if (!HM.test(time || '')) throw new Error('time must be HH:MM');
    const [hour, minute] = time.split(':').map(Number);
    const today = { year: local.year, month: local.month, day: local.day };
    const target = localToInstant({ ...today, hour, minute }, zone);
    return target <= now ? localToInstant({ ...addCalendarDay(today), hour, minute }, zone) : target;
  }
  if (!HM.test(window.start) || !HM.test(window.end) || window.start === window.end) throw new Error('window needs different start and end HH:MM values');
  const [sh, sm] = window.start.split(':').map(Number);
  const [eh, em] = window.end.split(':').map(Number);
  const startMinute = sh * 60 + sm;
  const endMinute = eh * 60 + em;
  const weekdays = window.days || window.weekdays || null;
  const weekday = new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
  const dayNames = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  const isAllowedWeekday = (dayIndex) => !weekdays || weekdays.some((day) => (typeof day === 'number' ? day === dayIndex : dayNames[dayIndex] === String(day).slice(0, 3).toLowerCase()));
  const allowedToday = isAllowedWeekday(weekday);
  const inside = startMinute < endMinute ? minuteOfDay >= startMinute && minuteOfDay < endMinute : minuteOfDay >= startMinute || minuteOfDay < endMinute;
  const afterMidnightOvernight = startMinute > endMinute && minuteOfDay < endMinute;
  const windowStartWeekday = afterMidnightOvernight ? (weekday + 6) % 7 : weekday;
  if (inside && isAllowedWeekday(windowStartWeekday)) return new Date(now);
  if (window.onOutside === 'skip') return null;
  const today = { year: local.year, month: local.month, day: local.day };
  let daysAhead = minuteOfDay >= startMinute ? 1 : 0;
  if (!allowedToday && daysAhead === 0) daysAhead = 1;
  while (weekdays && daysAhead < 8) {
    const candidate = addCalendarDay(today, daysAhead);
    const candidateWeekday = new Date(Date.UTC(candidate.year, candidate.month - 1, candidate.day)).getUTCDay();
    if (weekdays.some((day) => (typeof day === 'number' ? day === candidateWeekday : dayNames[candidateWeekday] === String(day).slice(0, 3).toLowerCase()))) break;
    daysAhead += 1;
  }
  const nextDay = addCalendarDay(today, daysAhead);
  const target = localToInstant({ ...nextDay, hour: sh, minute: sm }, zone);
  return target <= now ? new Date(now) : target;
}

module.exports = { HM, partsAt, validZone, localToInstant, resolveZone, pathValue, dynamicInstant, waitUntil };
