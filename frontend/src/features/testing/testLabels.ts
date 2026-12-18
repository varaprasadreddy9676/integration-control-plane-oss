/**
 * Names for every "test" action, said for what it really does (issue #22). The server declares what
 * a test did; these words come from that declaration so a button never promises more or less.
 */

export interface TestDeclaration {
  kind: 'simulation' | 'live';
  /** The saved revision that ran, 'unsaved' for what was on screen, or null when no integration was involved. */
  target: string | null;
  stepsRun: string[];
  stubbed: string[];
  omitted: string[];
  networkEffects: 'none' | 'live_partner' | 'audit_trail';
  destinations?: { tested: number; total: number };
}

/** Button and result-header labels. */
export const TEST_LABELS = {
  simulateSavedSteps: 'Simulate saved steps (no live request)',
  previewQueryAndTransform: 'Preview query and transform',
  scriptNotExecuted: 'Script not executed in preview',
  insertLiveTestEvents: 'Insert live test events (writes to the audit trail)',
} as const;

export const sendLiveTestTo = (destinationName?: string | null): string =>
  destinationName && destinationName.trim() ? `Send live test to ${destinationName.trim()}` : 'Send live test';

/** "Tested 1 of 2 destinations"; nothing when the integration has a single destination. */
export const destinationsLine = (declaration?: Pick<TestDeclaration, 'destinations'> | null): string => {
  const destinations = declaration?.destinations;
  if (!destinations || destinations.total <= 1) return '';
  return `Tested ${destinations.tested} of ${destinations.total} destinations`;
};

/** The header of a result: what kind of test it was. */
export const resultHeader = (declaration?: TestDeclaration | null): string => {
  if (!declaration) return '';
  if (declaration.networkEffects === 'audit_trail') return 'Live test: events were written to the audit trail';
  if (declaration.kind === 'live') return 'Live test: a real request was sent to the destination';
  return 'Simulation: no live request was sent';
};

/** What the target was, in words. Unsaved edits are never described as tested. */
export const targetLine = (declaration?: TestDeclaration | null): string => {
  if (!declaration || declaration.target === null) return '';
  return declaration.target === 'unsaved'
    ? 'Ran what is on screen. It is not saved, so it is not marked as tested.'
    : 'Ran the saved version.';
};

/** The one thing worth saying about what was left out, when something was. */
export const omittedLine = (declaration?: TestDeclaration | null): string =>
  declaration && declaration.omitted.length > 0 ? `Not run: ${declaration.omitted.join(', ')}` : '';

/**
 * Whether the test may count as having tested the saved integration. A test of what was on screen,
 * or one made while there are unsaved edits, never does.
 */
export const countsAsTested = (declaration: TestDeclaration | null | undefined, hasUnsavedEdits: boolean): boolean =>
  Boolean(declaration) && declaration!.target !== 'unsaved' && declaration!.target !== null && !hasUnsavedEdits;

/** The warning shown before inserting synthetic events. */
export const AUDIT_TRAIL_WARNING = 'These are real events: they are added to the live audit trail and may be sent to integrations.';
