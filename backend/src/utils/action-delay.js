'use strict';

const MAX_ACTION_DELAY_MS = 60000;

/**
 * Pause between the actions of one multi-action integration.
 * The integration's own setting wins (0 means no pause); without one the org/default value applies.
 * Capped, because the pause runs inline in the worker.
 */
function resolveActionDelay(integration, orgDelayMs) {
  const own = integration && integration.actionDelayMs;
  const value = Number.isFinite(own) && own >= 0 ? own : orgDelayMs;
  return Math.min(Math.max(Number(value) || 0, 0), MAX_ACTION_DELAY_MS);
}

function normalizeActionDelay(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), MAX_ACTION_DELAY_MS) : null;
}

module.exports = { resolveActionDelay, normalizeActionDelay, MAX_ACTION_DELAY_MS };
