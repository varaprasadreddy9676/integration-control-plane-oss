'use strict';

/**
 * Which destination of an integration does a stored record belong to?
 *
 * Every re-send (automatic retry, manual replay, dead-letter recovery, scheduled
 * completion, verification) must go to the destination that failed, not to
 * whatever sits at the same position today. Records carry the destination's
 * permanent id (`actionId`, issue #15); this is the only place that turns a
 * record into a destination.
 *
 *   resolveDestination(integration, record)
 *     -> { ambiguous: false, action, index, how }   how: 'id' | 'single' | 'name-unique'
 *        action is null and index is null for an integration that sends once
 *     -> { ambiguous: true, reason }
 *
 * Rules
 *   1. record.actionId present: the action with that id, or ambiguous
 *      ("Destination was removed") when it is gone.
 *   2. No actionId (an older record): resolve only if the integration has exactly one
 *      destination, or the recorded action name matches exactly one destination
 *      and that destination's target URL still equals the recorded targetUrl.
 *      Otherwise ambiguous.
 *
 * When ambiguous, nothing is sent automatically.
 */

const { AppError } = require('../utils/errors');

const REMOVED = 'Destination was removed';
const CHANGED = 'Destination changed since this delivery: review before sending';

const pick = (record, key) => {
  if (!record) return undefined;
  if (record[key] !== undefined && record[key] !== null && record[key] !== '') return record[key];
  const fromMetadata = record.metadata && record.metadata[key];
  return fromMetadata === undefined || fromMetadata === null || fromMetadata === '' ? undefined : fromMetadata;
};

const isDestination = (action) => action !== null && typeof action === 'object' && !Array.isArray(action);

function resolveDestination(integration, record) {
  const actions = Array.isArray(integration && integration.actions) ? integration.actions.filter(isDestination) : [];
  const actionId = pick(record, 'actionId');
  const hadPosition = Number.isFinite(pick(record, 'actionIndex'));

  if (actionId) {
    if (actions.length === 0) {
      return integration && integration.primaryActionId === actionId
        ? { ambiguous: false, action: null, index: null, how: 'id' }
        : { ambiguous: true, reason: REMOVED };
    }
    const index = integration.actions.findIndex((action) => isDestination(action) && action.id === actionId);
    return index >= 0
      ? { ambiguous: false, action: integration.actions[index], index, how: 'id' }
      : { ambiguous: true, reason: REMOVED };
  }

  if (actions.length === 0) {
    // A record of a single send resolves to the integration itself; a record of one destination of several cannot.
    return hadPosition ? { ambiguous: true, reason: CHANGED } : { ambiguous: false, action: null, index: null, how: 'single' };
  }
  if (actions.length === 1) {
    const index = integration.actions.indexOf(actions[0]);
    return { ambiguous: false, action: actions[0], index, how: 'single' };
  }

  const name = pick(record, 'actionName');
  const targetUrl = pick(record, 'targetUrl');
  if (typeof name === 'string' && name.trim() && typeof targetUrl === 'string' && targetUrl) {
    const named = actions.filter((action) => action.name === name);
    if (named.length === 1 && named[0].targetUrl === targetUrl) {
      return { ambiguous: false, action: named[0], index: integration.actions.indexOf(named[0]), how: 'name-unique' };
    }
  }
  return { ambiguous: true, reason: CHANGED };
}

/**
 * Which of the integration's current destinations already succeeded, from the logs of earlier sends.
 * Returns { indexes: [current positions], held: reason | null }.
 *   - a log with an id whose destination is gone is ignored: it no longer stands for anything;
 *   - an older log that cannot be matched safely holds the occurrence (held), because sending
 *     again could deliver twice to a partner and skipping could leave one unserved.
 */
function successfulDestinations(integration, executions) {
  const indexes = new Set();
  let held = null;
  for (const execution of Array.isArray(executions) ? executions : []) {
    const found = resolveDestination(integration, execution);
    if (!found.ambiguous) {
      if (found.index !== null) indexes.add(found.index);
    } else if (!pick(execution, 'actionId')) {
      held = held || found.reason;
    }
  }
  return { indexes: [...indexes].sort((a, b) => a - b), held };
}

/** The 409 a person gets when asking to send to a destination that cannot be identified. */
class DestinationChangedError extends AppError {
  constructor(reason) {
    super(reason, 409, 'DESTINATION_CHANGED');
  }
}

module.exports = { resolveDestination, successfulDestinations, DestinationChangedError, REMOVED, CHANGED };
