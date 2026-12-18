import { useCallback } from 'react';
import { useLocation } from 'react-router-dom';

export type ObjectReference =
  | {
      type: 'integration';
      id: string;
      direction?: string | null;
      flow?: boolean;
      revision?: number | null;
      tab?: string;
    }
  | {
      type: 'deliveries';
      integrationId?: string;
      status?: string;
      eventType?: string;
      direction?: string;
      triggerType?: string;
      provider?: string;
      errorCategory?: string;
    }
  | {
      type: 'delivery';
      id: string;
      integrationId?: string;
      attempt?: number | null;
      mode?: 'inspector' | 'full';
    }
  | {
      type: 'attempt';
      deliveryId: string;
      attempt: number;
      integrationId?: string;
      mode?: 'inspector' | 'full';
    }
  | {
      type: 'revision';
      integrationId: string;
      revision: number;
      direction?: string | null;
    }
  | {
      type: 'job';
      id: string;
    }
  | {
      type: 'run';
      deliveryId?: string;
      jobId?: string;
      integrationId?: string;
      attempt?: number | null;
    }
  | {
      type: 'event';
      eventId?: string;
      eventType?: string;
    };

export interface ObjectLinkOptions {
  orgId?: number | string | null;
  search?: string | URLSearchParams;
  filters?: Record<string, string | number | boolean | null | undefined>;
  preserveFilters?: boolean;
}

const PRESERVED_DELIVERY_FILTER_KEYS = [
  'status',
  'integrationId',
  'provider',
  'eventType',
  'direction',
  'triggerType',
  'errorCategory',
  'clientIp',
  'hour',
  'dayOfWeek',
  'startDate',
  'endDate',
  'dateRange',
  'search',
  'page',
  'pageSize',
];

function resolveSearchParams(search?: string | URLSearchParams): URLSearchParams {
  if (search instanceof URLSearchParams) return new URLSearchParams(search.toString());
  if (typeof search === 'string') return new URLSearchParams(search);
  if (typeof window !== 'undefined') return new URLSearchParams(window.location.search);
  return new URLSearchParams();
}

function resolveOrgId(options?: ObjectLinkOptions, sourceParams?: URLSearchParams): string | null {
  if (options?.orgId !== undefined && options.orgId !== null && String(options.orgId).trim() !== '' && Number(options.orgId) !== 0) {
    return String(options.orgId);
  }
  const fromSource = sourceParams?.get('orgId');
  if (fromSource) return fromSource;
  if (typeof window !== 'undefined') {
    const fromWindow = new URLSearchParams(window.location.search).get('orgId');
    if (fromWindow) return fromWindow;
  }
  return null;
}

function appendFilters(
  params: URLSearchParams,
  sourceParams: URLSearchParams,
  options?: ObjectLinkOptions,
  allowedKeys = PRESERVED_DELIVERY_FILTER_KEYS
) {
  if (options?.preserveFilters) {
    for (const key of allowedKeys) {
      const value = sourceParams.get(key);
      if (value !== null && value !== '') params.set(key, value);
    }
  }
  if (options?.filters) {
    for (const [key, value] of Object.entries(options.filters)) {
      if (value === undefined || value === null || value === '') {
        params.delete(key);
      } else {
        params.set(key, String(value));
      }
    }
  }
}

function finalizeUrl(pathname: string, params: URLSearchParams): string {
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

/**
 * Build a router path for any console object (integration, delivery, attempt,
 * revision, job, run, or event), preserving organization scope and active filters.
 */
export function buildObjectLink(ref: ObjectReference, options?: ObjectLinkOptions): string {
  const sourceParams = resolveSearchParams(options?.search);
  const orgId = resolveOrgId(options, sourceParams);
  const params = new URLSearchParams();
  if (orgId) params.set('orgId', orgId);

  switch (ref.type) {
    case 'integration': {
      const basePath = ref.flow
        ? `/flow-builder/${encodeURIComponent(ref.id)}`
        : String(ref.direction || '').toUpperCase() === 'INBOUND'
          ? `/inbound-integrations/${encodeURIComponent(ref.id)}`
          : `/integrations/${encodeURIComponent(ref.id)}`;
      if (ref.tab) params.set('tab', ref.tab);
      if (typeof ref.revision === 'number' && Number.isInteger(ref.revision) && ref.revision > 0) {
        params.set('revision', String(ref.revision));
      }
      appendFilters(params, sourceParams, options, []);
      return finalizeUrl(basePath, params);
    }

    case 'deliveries': {
      appendFilters(params, sourceParams, options);
      if (ref.integrationId) params.set('integrationId', ref.integrationId);
      if (ref.status) params.set('status', ref.status);
      if (ref.eventType) params.set('eventType', ref.eventType);
      if (ref.direction) params.set('direction', ref.direction);
      if (ref.triggerType) params.set('triggerType', ref.triggerType);
      if (ref.provider) params.set('provider', ref.provider);
      if (ref.errorCategory) params.set('errorCategory', ref.errorCategory);
      return finalizeUrl('/logs', params);
    }

    case 'delivery': {
      appendFilters(params, sourceParams, options);
      if (ref.integrationId && !params.has('integrationId')) {
        params.set('integrationId', ref.integrationId);
      }
      if (ref.mode === 'full') {
        if (typeof ref.attempt === 'number' && ref.attempt > 0) {
          params.set('attempt', String(ref.attempt));
        }
        return finalizeUrl(`/logs/${encodeURIComponent(ref.id)}`, params);
      }
      params.set('logId', ref.id);
      if (typeof ref.attempt === 'number' && ref.attempt > 0) {
        params.set('attempt', String(ref.attempt));
      }
      return finalizeUrl('/logs', params);
    }

    case 'attempt': {
      appendFilters(params, sourceParams, options);
      if (ref.integrationId && !params.has('integrationId')) {
        params.set('integrationId', ref.integrationId);
      }
      if (ref.mode === 'full') {
        params.set('attempt', String(ref.attempt));
        return finalizeUrl(`/logs/${encodeURIComponent(ref.deliveryId)}`, params);
      }
      params.set('logId', ref.deliveryId);
      params.set('attempt', String(ref.attempt));
      return finalizeUrl('/logs', params);
    }

    case 'revision': {
      const basePath =
        String(ref.direction || '').toUpperCase() === 'INBOUND'
          ? `/inbound-integrations/${encodeURIComponent(ref.integrationId)}`
          : `/integrations/${encodeURIComponent(ref.integrationId)}`;
      params.set('revision', String(ref.revision));
      appendFilters(params, sourceParams, options, []);
      return finalizeUrl(basePath, params);
    }

    case 'job': {
      appendFilters(params, sourceParams, options, []);
      return finalizeUrl(`/scheduled-jobs/${encodeURIComponent(ref.id)}`, params);
    }

    case 'run': {
      appendFilters(params, sourceParams, options);
      if (ref.deliveryId) {
        if (typeof ref.attempt === 'number' && ref.attempt > 0) {
          params.set('attempt', String(ref.attempt));
        }
        return finalizeUrl(`/logs/${encodeURIComponent(ref.deliveryId)}`, params);
      }
      const targetIntegration = ref.integrationId || ref.jobId;
      if (targetIntegration) params.set('integrationId', targetIntegration);
      if (ref.jobId) params.set('triggerType', 'SCHEDULED');
      return finalizeUrl('/logs', params);
    }

    case 'event': {
      appendFilters(params, sourceParams, options, []);
      if (ref.eventId) {
        params.set('eventId', ref.eventId);
        if (ref.eventType) params.set('eventType', ref.eventType);
        return finalizeUrl('/events', params);
      }
      if (ref.eventType) {
        params.set('eventType', ref.eventType);
      }
      return finalizeUrl('/events/catalog', params);
    }
  }
}

/** React hook binding buildObjectLink to an optional orgId and the active router query string. */
export function useObjectLink(orgId?: number | null) {
  const { search } = useLocation();

  return useCallback(
    (ref: ObjectReference, options?: ObjectLinkOptions) =>
      buildObjectLink(ref, {
        orgId: options?.orgId ?? orgId,
        search: options?.search ?? search,
        filters: options?.filters,
        preserveFilters: options?.preserveFilters,
      }),
    [orgId, search]
  );
}
