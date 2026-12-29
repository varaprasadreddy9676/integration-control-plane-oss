'use strict';

const TREND_STEPS = 24;

function trendWindow(timeRange, hoursBack, now = Date.now()) {
  const from = timeRange?.$gte ? new Date(timeRange.$gte) : new Date(now - hoursBack * 60 * 60 * 1000);
  const end = timeRange?.$lte || timeRange?.$lt;
  const to = new Date(Math.min(end ? new Date(end).getTime() : now, now));
  return {
    from,
    to,
    stepMs: Math.max(1, Math.ceil((to.getTime() - from.getTime()) / TREND_STEPS)),
  };
}

/** Return every step, including zeroes for steps with no matching records. */
function fillTrend(rows, window, fields = ['total', 'delivered', 'skipped', 'failed', 'stuck']) {
  const byStep = new Map(rows.map((row) => [Math.min(TREND_STEPS - 1, Number(row._id)), row]));
  return Array.from({ length: TREND_STEPS }, (_unused, step) => {
    const row = byStep.get(step) || {};
    return {
      at: new Date(window.from.getTime() + step * window.stepMs).toISOString(),
      ...Object.fromEntries(fields.map((field) => [field, row[field] || 0])),
    };
  });
}

module.exports = { TREND_STEPS, trendWindow, fillTrend };
