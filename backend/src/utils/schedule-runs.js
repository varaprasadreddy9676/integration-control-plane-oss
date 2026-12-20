'use strict';

/**
 * Pure helper to compute the next N run times for a CRON or INTERVAL schedule
 * in an optional IANA timezone without adding extra npm dependencies.
 */

function parseCronField(field, min, max) {
  const values = new Set();
  const parts = String(field || '').trim().split(',');
  for (const part of parts) {
    if (!part) return null;
    const [rangePart, stepPart] = part.split('/');
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return null;

    if (rangePart === '*') {
      for (let v = min; v <= max; v += step) values.add(v);
      continue;
    }

    if (rangePart.includes('-')) {
      const [startRaw, endRaw] = rangePart.split('-');
      const start = Number(startRaw);
      const end = Number(endRaw);
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) {
        return null;
      }
      for (let v = start; v <= end; v += step) values.add(v);
      continue;
    }

    const num = Number(rangePart);
    if (!Number.isInteger(num) || num < min || num > max) return null;
    if (stepPart) {
      for (let v = num; v <= max; v += step) values.add(v);
    } else {
      values.add(num);
    }
  }
  return values.size > 0 ? values : null;
}

function getTzParts(date, timeZone) {
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'UTC',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    });
  } catch {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      hour12: false,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
    });
  }
  const map = {};
  for (const part of formatter.formatToParts(date)) {
    map[part.type] = part.value;
  }
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const rawHour = Number(map.hour);
  return {
    minute: Number(map.minute),
    hour: rawHour === 24 ? 0 : rawHour,
    day: Number(map.day),
    month: Number(map.month),
    dow: weekdayMap[map.weekday] ?? 0,
  };
}

function computeNextRuns(schedule, count = 3, fromDate = new Date()) {
  if (!schedule || typeof schedule !== 'object') return [];
  const start = new Date(fromDate.getTime());

  if (schedule.type === 'INTERVAL') {
    const intervalMs = Number(schedule.intervalMs);
    if (!Number.isFinite(intervalMs) || intervalMs < 60000) return [];
    const runs = [];
    for (let i = 1; i <= count; i += 1) {
      runs.push(new Date(start.getTime() + intervalMs * i).toISOString());
    }
    return runs;
  }

  if (schedule.type !== 'CRON' || !schedule.expression) return [];
  const fields = String(schedule.expression).trim().split(/\s+/);
  if (fields.length !== 5) return [];

  const minutes = parseCronField(fields[0], 0, 59);
  const hours = parseCronField(fields[1], 0, 23);
  const days = parseCronField(fields[2], 1, 31);
  const months = parseCronField(fields[3], 1, 12);
  const dows = parseCronField(fields[4], 0, 7);
  if (!minutes || !hours || !days || !months || !dows) return [];
  if (dows.has(7)) dows.add(0);

  const tz = schedule.timezone || 'UTC';
  const cursor = new Date(start.getTime());
  cursor.setUTCSeconds(0, 0);
  cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);

  const runs = [];
  const maxMinutesToScan = 60 * 24 * 400; // cap scan at ~400 days
  for (let scanned = 0; scanned < maxMinutesToScan && runs.length < count; scanned += 1) {
    const p = getTzParts(cursor, tz);
    if (months.has(p.month) && days.has(p.day) && dows.has(p.dow) && hours.has(p.hour) && minutes.has(p.minute)) {
      runs.push(cursor.toISOString());
    }
    cursor.setUTCMinutes(cursor.getUTCMinutes() + 1);
  }
  return runs;
}

module.exports = { computeNextRuns };
