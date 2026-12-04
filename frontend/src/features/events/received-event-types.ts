import { useQuery } from '@tanstack/react-query';
import { getEventAudit, getEventAuditById } from '../../services/api';
import { useTenant } from '../../app/tenant-context';

export interface ReceivedEventType {
  eventType: string;
  /** The newest event of this type, used to fetch a real sample payload. */
  latestEventId: string;
  receivedAt?: string;
  count: number;
}

/** Distinct event types among recent events, newest first. Pure, for tests. */
export const summarizeReceivedEventTypes = (
  events: Array<{ eventId?: string; eventType?: string; receivedAt?: string }>
): ReceivedEventType[] => {
  const byType = new Map<string, ReceivedEventType>();
  for (const event of events) {
    const eventType = event.eventType?.trim();
    if (!eventType || !event.eventId) continue;
    const existing = byType.get(eventType);
    if (existing) existing.count += 1;
    else byType.set(eventType, { eventType, latestEventId: event.eventId, receivedAt: event.receivedAt, count: 1 });
  }
  return [...byType.values()];
};

/** Event types this organization has actually received recently (the last 200 events). */
export const useReceivedEventTypes = (enabled = true) => {
  const { orgId } = useTenant();
  return useQuery({
    queryKey: ['receivedEventTypes', orgId],
    queryFn: async () => summarizeReceivedEventTypes((await getEventAudit({ page: 1, limit: 200 })).events || []),
    enabled,
    staleTime: 60_000,
  });
};

/** The full payload of one received event (the list endpoint does not include payloads). */
export const fetchReceivedSample = async (eventId: string): Promise<Record<string, unknown> | null> => {
  const record = await getEventAuditById(eventId);
  const payload = record?.payload;
  return payload && typeof payload === 'object' && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
};
