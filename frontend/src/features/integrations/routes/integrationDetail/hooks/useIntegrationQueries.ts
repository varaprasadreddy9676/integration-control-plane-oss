import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  getIntegrationById,
  getIntegrations,
  getAllEventTypes,
  getEventType,
  getUIConfig,
} from '../../../../../services/api';
import { useTenant } from '../../../../../app/tenant-context';
import { useReceivedEventTypes } from '../../../../events/received-event-types';
import { getAuthUser } from '../../../../../utils/auth-storage';
import { canReadUiConfig } from '../../../../../utils/permissions';

export const useIntegrationQueries = (id: string | undefined, selectedEventType?: string) => {
  const { orgId } = useTenant();

  const {
    data: existingIntegration,
    isLoading: integrationLoading,
    isError: integrationLoadFailed,
    error: integrationLoadError,
    refetch: refetchIntegration,
  } = useQuery({
    queryKey: ['integration', id],
    queryFn: () => (id ? getIntegrationById(id) : Promise.resolve(undefined)),
    enabled: Boolean(id && id !== 'new'),
    staleTime: 30_000,
  });

  const { data: allIntegrations = [] } = useQuery({
    queryKey: ['integrations'],
    queryFn: () => getIntegrations(),
    staleTime: 60_000,
  });

  const { data: catalogEventTypes = [], isLoading: eventTypesLoading } = useQuery({
    queryKey: ['eventTypeCatalog', orgId],
    queryFn: getAllEventTypes,
    staleTime: 5 * 60 * 1000, // event catalogue changes rarely — 5 min matches backend cache TTL
  });

  const { data: receivedEventTypes = [] } = useReceivedEventTypes();

  const eventTypes = useMemo(() => {
    const known = new Map(catalogEventTypes.map((item) => [item.eventType, item]));
    // Events already received count too, so a new user can pick what their system sends right away.
    receivedEventTypes.forEach((item) => {
      if (!known.has(item.eventType)) {
        known.set(item.eventType, { eventType: item.eventType, label: item.eventType } as (typeof catalogEventTypes)[number]);
      }
    });
    allIntegrations.forEach((integration) => {
      if (integration.eventType && !known.has(integration.eventType)) {
        known.set(integration.eventType, {
          eventType: integration.eventType,
          label: integration.eventType,
        } as (typeof catalogEventTypes)[number]);
      }
    });
    return [...known.values()];
  }, [catalogEventTypes, allIntegrations, receivedEventTypes]);

  const allowUiConfig = canReadUiConfig(getAuthUser());
  const { data: uiConfig } = useQuery({
    queryKey: ['uiConfig'],
    queryFn: getUIConfig,
    enabled: allowUiConfig,
    staleTime: 5 * 60 * 1000,
  });

  const eventOptions = useMemo(() => {
    return ['*', ...eventTypes.map((et) => et.eventType)];
  }, [eventTypes, allIntegrations]);

  const { data: selectedEventTypeData } = useQuery({
    queryKey: ['eventType', selectedEventType],
    queryFn: () => getEventType(selectedEventType!),
    // An integration can reference an event type whose field schema is not
    // registered in this tenant. Avoid a guaranteed 404 in that case; callers
    // can still use the integration's own sample payload.
    enabled:
      Boolean(selectedEventType) &&
      selectedEventType !== '*' &&
      catalogEventTypes.some((eventType) => eventType.eventType === selectedEventType),
    staleTime: 5 * 60 * 1000, // backend caches for 5 min — match it
  });

  return {
    existingIntegration,
    integrationLoading,
    integrationLoadFailed,
    integrationLoadError,
    refetchIntegration,
    allIntegrations,
    eventTypes,
    eventTypesLoading,
    uiConfig,
    eventOptions,
    selectedEventTypeData,
  };
};
