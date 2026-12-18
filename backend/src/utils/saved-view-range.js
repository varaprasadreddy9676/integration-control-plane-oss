'use strict';

/**
 * A saved view keeps its date range as a deliberate choice, not a frozen pair of dates:
 *   { kind: 'relative', preset: 'today' | 'yesterday' | 'last_7d' | 'last_30d' }
 * Presets are whole days in the viewer's time zone, like the list's own date picker, so a view opens on
 * the same days the screen can show.
 *   { kind: 'absolute', start, end }
 *   { kind: 'all' }
 * Opening the view resolves it against the current time, and the screen shows the resolved range.
 */

const PRESETS = {
  today: 'Today',
  yesterday: 'Yesterday',
  last_7d: 'Last 7 days',
  last_30d: 'Last 30 days',
};

const DAY = 24 * 3600 * 1000;

/** Midnight of the caller's day, in UTC. `timezoneOffset` is minutes behind UTC (Date#getTimezoneOffset). */
function startOfLocalDay(now, timezoneOffset) {
  const shifted = new Date(now.getTime() - timezoneOffset * 60000);
  const midnight = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate());
  return new Date(midnight + timezoneOffset * 60000);
}

/** Validates a range spec; throws on a shape it does not know. */
function normaliseRange(spec) {
  if (spec === undefined || spec === null) return { kind: 'all' };
  if (spec.kind === 'all') return { kind: 'all' };
  if (spec.kind === 'relative') {
    if (!PRESETS[spec.preset]) throw new Error(`Unknown date range: ${spec.preset}`);
    return { kind: 'relative', preset: spec.preset };
  }
  if (spec.kind === 'absolute') {
    const start = new Date(spec.start);
    const end = new Date(spec.end);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) throw new Error('The date range is not valid');
    return { kind: 'absolute', start: start.toISOString(), end: end.toISOString() };
  }
  throw new Error('The date range is not valid');
}

/** The range as of `now`: { start, end, label, relative } with ISO strings; start and end are null for "all time". */
function resolveRange(spec, { now = new Date(), timezoneOffset = 0 } = {}) {
  const range = normaliseRange(spec);
  if (range.kind === 'all') return { start: null, end: null, label: 'All time', relative: false };
  if (range.kind === 'absolute') return { start: range.start, end: range.end, label: 'Fixed range', relative: false };
  const todayStart = startOfLocalDay(now, timezoneOffset);
  let start;
  let end = now;
  if (range.preset === 'today') start = todayStart;
  else if (range.preset === 'yesterday') { start = new Date(todayStart.getTime() - DAY); end = new Date(todayStart.getTime() - 1); }
  else if (range.preset === 'last_7d') start = new Date(todayStart.getTime() - 6 * DAY);
  else start = new Date(todayStart.getTime() - 29 * DAY);
  return { start: start.toISOString(), end: end.toISOString(), label: PRESETS[range.preset], relative: true };
}

module.exports = { PRESETS, normaliseRange, resolveRange, startOfLocalDay };
