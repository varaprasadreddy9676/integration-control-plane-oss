'use strict';

/**
 * What a "test" really did (issue #22). Every test endpoint answers with a declaration so the
 * console can name the action for what it was, instead of one word ("test") covering a dry run,
 * a live request to a partner and a write to the audit trail.
 *
 *   kind            simulation: nothing was sent to a partner; live: a real request or write happened
 *   target          the saved revision that was run, 'unsaved' for what the caller typed, or null (no integration)
 *   stepsRun        what actually ran
 *   stubbed         what was replaced by a stand-in
 *   omitted         what was skipped
 *   networkEffects  none | live_partner | audit_trail
 *   destinations    { tested, total } when the integration has more than one destination
 */

const KINDS = ['simulation', 'live'];
const NETWORK_EFFECTS = ['none', 'live_partner', 'audit_trail'];

const list = (value) => (Array.isArray(value) ? value.map(String) : []);

function declare({ kind, target = null, stepsRun = [], stubbed = [], omitted = [], networkEffects, destinations = null }) {
  if (!KINDS.includes(kind)) throw new Error(`test declaration: unknown kind ${kind}`);
  if (!NETWORK_EFFECTS.includes(networkEffects)) throw new Error(`test declaration: unknown networkEffects ${networkEffects}`);
  // A simulation reaches no partner; saying otherwise would be a lie in the other direction.
  if (kind === 'simulation' && networkEffects === 'live_partner') throw new Error('test declaration: a simulation cannot have live partner effects');
  return {
    kind,
    target: target === null || target === 'unsaved' ? target : String(target),
    stepsRun: list(stepsRun),
    stubbed: list(stubbed),
    omitted: list(omitted),
    networkEffects,
    ...(destinations ? { destinations: { tested: destinations.tested, total: destinations.total } } : {}),
  };
}

/** The revision of a saved integration: when it was last changed, or 'saved' if that is not known. */
function revisionOf(integration) {
  const at = integration && (integration.updatedAt || integration.revision);
  if (!at) return 'saved';
  return at instanceof Date ? at.toISOString() : String(at);
}

/** How many destinations an integration sends to (an integration with no actions has one). */
function destinationCount(integration) {
  return Array.isArray(integration && integration.actions) && integration.actions.length > 0 ? integration.actions.length : 1;
}

module.exports = { KINDS, NETWORK_EFFECTS, declare, revisionOf, destinationCount };
