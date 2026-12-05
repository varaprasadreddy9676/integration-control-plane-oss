export type TenantErrorKind = 'org-missing' | 'own-org-missing' | 'no-access' | 'busy' | 'server-error' | 'offline';

/**
 * Why the selected organization could not be loaded. Only a failure to reach
 * the gateway is a connection problem; a missing or forbidden organization
 * needs its own message and a way out.
 */
export function classifyTenantError(
  error: unknown,
  requestedOrgId: number,
  userOrgId: number | null | undefined
): TenantErrorKind {
  const status = (error as { statusCode?: number } | null)?.statusCode;
  if (status === 404) {
    return userOrgId && userOrgId === requestedOrgId ? 'own-org-missing' : 'org-missing';
  }
  if (status === 403) return 'no-access';
  // The gateway answered, so it is reachable: say what it answered instead of "connection lost".
  if (status === 429) return 'busy';
  if (status === 500) return 'server-error';
  return 'offline';
}

/**
 * Whether to load the workspace again after a failure. When the gateway answered (any status), it is reachable and the
 * answer will not change in a second, so show it now; when it could not be reached, try once more.
 */
export function retryTenantLoad(failureCount: number, error: Error): boolean {
  if (typeof (error as { statusCode?: number } | null)?.statusCode === 'number') return false;
  return failureCount < 1;
}
