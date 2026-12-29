import type { AuthUser } from '../utils/auth-storage';

const STORED_ORG_KEYS = ['integration_gateway_org_id', 'integration_gateway_entity_rid'];

const hasStoredOrganization = () =>
  STORED_ORG_KEYS.some((key) => Number(sessionStorage.getItem(key) || localStorage.getItem(key)) > 0);

/**
 * Where to go after signing in. An address the person asked for wins. Otherwise a gateway administrator with
 * no organization open starts at the organization list, because every other page needs one.
 */
export function landingPath(user: Pick<AuthUser, 'role' | 'orgId'> | null | undefined, requested?: string | null): string {
  const isExplicit = requested?.startsWith('/') && !requested.startsWith('//') && !['/', '/dashboard'].includes(requested);
  if (isExplicit) return requested as string;
  const isGatewayAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  return isGatewayAdmin && !user?.orgId && !hasStoredOrganization() ? '/admin/orgs' : '/dashboard';
}
