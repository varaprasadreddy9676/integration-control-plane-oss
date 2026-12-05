import { hashKey, QueryClient } from '@tanstack/react-query';
import type { QueryKey } from '@tanstack/react-query';
import { getCurrentOrgId } from '../services/api';
import { getAuthUser } from '../utils/auth-storage';

interface AppQueryClientOptions {
  staleTime?: number;
  refetchOnWindowFocus?: boolean;
}

export const tenantAwareQueryKeyHash = (queryKey: QueryKey): string =>
  hashKey(['tenant-cache', getCurrentOrgId() ?? 'global', getAuthUser() ?? 'anonymous', queryKey]);

export const createAppQueryClient = (options: AppQueryClientOptions = {}): QueryClient =>
  new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: options.staleTime ?? 5 * 60 * 1000,
        refetchOnWindowFocus: options.refetchOnWindowFocus ?? false,
        // Fresh data arrives through the push stream; refetching on a network reconnect would be a second trigger.
        refetchOnReconnect: false,
        queryKeyHashFn: tenantAwareQueryKeyHash,
      },
      // User-triggered mutations remain available while the push stream reconnects.
      mutations: { networkMode: 'always' },
    },
  });
