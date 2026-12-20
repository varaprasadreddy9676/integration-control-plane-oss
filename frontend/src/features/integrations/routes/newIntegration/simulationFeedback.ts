/**
 * Maps simulation and validation errors to the exact failing step, plain reason,
 * and concrete next fix (#34).
 */

export interface SimulationFailureDetail {
  step: string;
  reason: string;
  fix: string;
}

interface RawError {
  path?: string;
  code?: string;
  message?: string;
}

export function explainSimulationError(err: RawError): SimulationFailureDetail {
  const path = String(err.path || '').toLowerCase();
  const code = String(err.code || '').toUpperCase();
  const message = String(err.message || 'Check the configuration and simulate again.');

  if (code === 'MASKED_VALUE_UNMATCHED' || path.includes('secret')) {
    return {
      step: 'Step 2 · Send it here (authentication)',
      reason: message,
      fix: 'Re-enter the full secret or token value instead of a hidden placeholder, then simulate again.',
    };
  }
  if (code === 'TARGET_URL_INVALID' || path.includes('targeturl')) {
    return {
      step: 'Step 2 · Send it here (destination URL)',
      reason: message,
      fix: 'Go back to Step 2 and enter a valid public HTTP or HTTPS URL (or allowlist an internal host in Instance settings).',
    };
  }
  if (path.includes('transformation') || code === 'SCRIPT_INVALID') {
    return {
      step: 'Step 3 · Shape & test (transformation)',
      reason: message,
      fix: 'Review your field mappings or transformation script in Step 3, fix the error, and simulate again.',
    };
  }
  if (path.includes('stage')) {
    return {
      step: 'Step 3 · Shape & test (pipeline stages)',
      reason: message,
      fix: 'Open the full editor to inspect the failing pipeline stage configuration, then run simulation again.',
    };
  }
  if (path === 'name' || path === 'eventtype') {
    return {
      step: 'Step 1 · When this happens',
      reason: message,
      fix: 'Return to Step 1 and provide a valid event type and integration name.',
    };
  }
  return {
    step: 'Step 3 · Shape & test (validation)',
    reason: message,
    fix: 'Adjust the highlighted setting and run "Simulate saved steps (no live request)" again.',
  };
}

export function explainSimulationErrors(errors?: RawError[] | null): SimulationFailureDetail[] {
  if (!Array.isArray(errors) || errors.length === 0) return [];
  return errors.map(explainSimulationError);
}
