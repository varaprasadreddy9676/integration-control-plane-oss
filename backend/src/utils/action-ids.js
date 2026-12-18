'use strict';

/**
 * Permanent destination ids.
 *
 * Every element of an integration's `actions` array has an `id` (act_ + 12
 * url-safe characters) that is assigned once and never changes when the
 * destination is reordered, renamed or edited. An integration that sends once
 * (top-level targetUrl) has an implicit id stored as `primaryActionId`.
 *
 * Rules:
 *   - create (including duplicate and template install): every destination is
 *     new, so every id is fresh; ids that arrive with the payload are ignored.
 *   - update: a destination keeps its id only if the id belongs to the
 *     integration being saved; anything else gets a fresh id.
 */

const crypto = require('crypto');

const ID_PATTERN = /^act_[A-Za-z0-9_-]{12}$/;

/** act_ + 12 url-safe characters (72 random bits). */
function generateActionId() {
  return `act_${crypto.randomBytes(9).toString('base64url')}`;
}

function isActionId(value) {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasActions = (doc) => Array.isArray(doc && doc.actions) && doc.actions.length > 0;
/** Inbound integrations receive; they have no destination to name. */
const isInbound = (doc) => String((doc && doc.direction) || '').toUpperCase() === 'INBOUND';
/** Does this configuration send once (so it needs a primaryActionId)? */
const sendsOnce = (doc) => !hasActions(doc) && !isInbound(doc);

/** New integration (also a duplicate or an installed template): all ids are fresh. Returns a copy. */
function assignIdsOnCreate(doc) {
  const next = { ...doc };
  if (Array.isArray(doc.actions)) {
    next.actions = doc.actions.map((action) => (isObject(action) ? { ...action, id: generateActionId() } : action));
  }
  if (sendsOnce(next)) next.primaryActionId = generateActionId();
  else delete next.primaryActionId;
  return next;
}

/**
 * The actions of a save, with ids kept for destinations the integration already
 * has and new ids for the rest. `existing` is the stored actions array.
 */
function reconcileActionIds(nextActions, existing) {
  if (!Array.isArray(nextActions)) return nextActions;
  const known = new Set((Array.isArray(existing) ? existing : []).filter(isObject).map((action) => action.id).filter(isActionId));
  const used = new Set();
  return nextActions.map((action) => {
    if (!isObject(action)) return action;
    if (isActionId(action.id) && known.has(action.id) && !used.has(action.id)) {
      used.add(action.id);
      return action;
    }
    let id = generateActionId();
    while (used.has(id) || known.has(id)) id = generateActionId();
    used.add(id);
    return { ...action, id };
  });
}

/** primaryActionId for a save: the stored one when it has one, else a new one. */
function reconcilePrimaryActionId(existing) {
  return isActionId(existing && existing.primaryActionId) ? existing.primaryActionId : generateActionId();
}

/** The ids of the destinations that logs show were already sent (old logs without an id are skipped). */
function scheduledActionIds(logs) {
  const ids = [];
  for (const entry of Array.isArray(logs) ? logs : []) {
    if (isActionId(entry && entry.actionId) && !ids.includes(entry.actionId)) ids.push(entry.actionId);
  }
  return ids;
}

/** The permanent id of the destination at `actionIndex` (null: the integration's single destination). */
function actionIdOf(integration, actionIndex = null) {
  if (!integration) return null;
  if (actionIndex === null || actionIndex === undefined) return isActionId(integration.primaryActionId) ? integration.primaryActionId : null;
  const action = Array.isArray(integration.actions) ? integration.actions[actionIndex] : null;
  return action && isActionId(action.id) ? action.id : null;
}

module.exports = {
  generateActionId,
  isActionId,
  assignIdsOnCreate,
  reconcileActionIds,
  reconcilePrimaryActionId,
  scheduledActionIds,
  actionIdOf,
  sendsOnce,
};
