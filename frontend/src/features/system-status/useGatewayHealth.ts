import { useQuery } from '@tanstack/react-query';
import { useRealtimeInterval } from '../../hooks/useRealtimeInvalidation';
import { getGatewayHealth } from '../../services/api';
import { getAuthToken } from '../../utils/auth-storage';

export const GATEWAY_HEALTH_QUERY_KEY = ['gatewayHealth'] as const;

export function useGatewayHealth(role?: string) {
  const includeDetails = ['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN'].includes(role || '');
  return useQuery({
    queryKey: [...GATEWAY_HEALTH_QUERY_KEY, includeDetails ? 'details' : 'summary'],
    queryFn: () => getGatewayHealth(includeDetails),
    enabled: Boolean(getAuthToken()),
    staleTime: 30_000,
    refetchInterval: useRealtimeInterval(300_000),
    refetchIntervalInBackground: false,
  });
}
