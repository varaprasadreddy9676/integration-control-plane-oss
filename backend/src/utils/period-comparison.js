'use strict';

/**
 * Comparing a dashboard window with the one before it (issue #21).
 *
 * The previous window is the same length as the current one, ending where it starts, with the
 * same filters. Volumes change in percent; rates change in percentage points. A comparison is
 * only offered when the previous window has real, complete data.
 */

const round1 = (value) => Math.round(value * 10) / 10;

/** The window of equal length that ends just before `start`. */
function previousWindow(start, end) {
  const length = end.getTime() - start.getTime();
  return { start: new Date(start.getTime() - length), end: new Date(start.getTime() - 1) };
}

/**
 * Whether the previous window can be compared with.
 *   no_data     nothing was delivered in it, so there is no baseline
 *   incomplete  the organisation's history starts inside it, so it covers less time than the current window
 */
function assessPrevious({ previousTotal, earliestAt, previousStart }) {
  if (!previousTotal || previousTotal <= 0) return { available: false, reason: 'no_data' };
  const earliest = earliestAt ? new Date(earliestAt).getTime() : null;
  if (earliest === null || earliest > previousStart.getTime()) return { available: false, reason: 'incomplete' };
  return { available: true, reason: null };
}

/** Change of a volume, in percent of the previous value. A zero baseline has no percentage. */
function volumeChange(current, previous) {
  if (!previous) return null;
  return round1(((current - previous) / previous) * 100);
}

/** Change of a rate (already a percentage), in percentage points. */
function rateChange(current, previous) {
  return round1(current - previous);
}

const rateOf = (part, total) => (total > 0 ? (part / total) * 100 : 0);

/**
 * `current` and `previous` are `{ total, successful, failed, skipped }`. Returns the comparison
 * object the overview carries; `changes` is empty when it is not available.
 */
function buildComparison({ current, previous, window, assessment }) {
  const base = { available: assessment.available, reason: assessment.reason, window: { start: window.start.toISOString(), end: window.end.toISOString() } };
  if (!assessment.available) return { ...base, previous: null, changes: {} };
  const currentRate = rateOf(current.successful, current.total);
  const previousRate = rateOf(previous.successful, previous.total);
  return {
    ...base,
    previous: { ...previous, successRate: round1(previousRate) },
    changes: {
      total: { kind: 'percent', value: volumeChange(current.total, previous.total) },
      successful: { kind: 'percent', value: volumeChange(current.successful, previous.successful) },
      failed: { kind: 'percent', value: volumeChange(current.failed, previous.failed) },
      skipped: { kind: 'percent', value: volumeChange(current.skipped, previous.skipped) },
      successRate: { kind: 'points', value: rateChange(currentRate, previousRate) },
    },
  };
}

module.exports = { previousWindow, assessPrevious, volumeChange, rateChange, buildComparison };
