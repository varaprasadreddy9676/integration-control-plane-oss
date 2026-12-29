import { useState, useMemo } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { useNotify } from '../../../hooks/useNotify';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getEventTypeCatalog, deleteEventType, importEventTemplates, updateEventType } from '../../../services/api';
import type { EventType } from '../../../services/api';
import { useNavigateWithParams } from '../../../utils/navigation';
import { EventDetailDrawer } from '../components/EventDetailDrawer';
import { PermissionGuard } from '../../../components/common/PermissionGuard';
import { FEATURES } from '../../../utils/permissions';
import { EventTypeEditorModal } from './EventTypeEditorModal';
import { fetchReceivedSample, useReceivedEventTypes } from '../received-event-types';
import { useTenant } from '../../../app/tenant-context';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { FilterBar } from '../../../components/common/FilterBar';
import { SearchInput } from '../../../components/common/ListControls';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { MetaTag } from '../../../components/common/MetaTag';
import { StatePanel } from '../../../components/common/StatePanel';
import { RowTable } from '../../../components/common/RowTable';
import { StatPillRow } from '../../../components/common/StatPillRow';
import { cssVar } from '../../../design-system/utils';

const EVENT_TYPE_CATALOG_QUERY_KEY = 'eventTypeCatalog';

const isTurnedOff = (event: Partial<EventType>) => event.isActive === false;

const getEventDisplayLabel = (event: Partial<EventType>) =>
  event.label?.trim() || event.eventType?.trim() || 'Untitled event';

const getEventCategoryLabel = (event: Partial<EventType>) => event.category?.trim() || 'Uncategorized';

const getEventDescription = (event: Partial<EventType>) => event.description?.trim() || '';

export const EventCatalogRoute = () => {
  const isMobile = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 767px)').matches === true;
  const notify = useNotify();
  const [deleting, setDeleting] = useState<EventType | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const navigate = useNavigateWithParams();
  const queryClient = useQueryClient();
  const { orgId } = useTenant();

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedEvent, setSelectedEvent] = useState<EventType | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingEvent, setEditingEvent] = useState<EventType | null>(null);
  const [importing, setImporting] = useState(false);
  const [draft, setDraft] = useState<{ eventType: string; samplePayload?: Record<string, unknown> | null } | null>(null);
  const [turningOn, setTurningOn] = useState<string | null>(null);
  const [addingReceived, setAddingReceived] = useState<string | null>(null);

  // This screen also lists the event types that are turned off, so they can be turned on again. The pickers in
  // other screens share the first two parts of this key and leave those out.
  const { data: eventTypes = [], isLoading, error, refetch } = useQuery({
    queryKey: [EVENT_TYPE_CATALOG_QUERY_KEY, orgId, 'with-inactive'],
    queryFn: getEventTypeCatalog,
    staleTime: 10 * 60 * 1000 // 10 minutes
  });

  const { data: received = [] } = useReceivedEventTypes();
  // Events this organization already sends but nobody has described yet: one click adds them,
  // with the fields read from a real event.
  const receivedNotInCatalog = useMemo(() => {
    const known = new Set(eventTypes.map((event) => event.eventType));
    return received.filter((item) => !known.has(item.eventType));
  }, [eventTypes, received]);

  const handleAddReceived = async (eventType: string, latestEventId: string) => {
    setAddingReceived(eventType);
    try {
      const samplePayload = await fetchReceivedSample(latestEventId).catch(() => null);
      setEditingEvent(null);
      setDraft({ eventType, samplePayload });
      setEditorOpen(true);
    } finally {
      setAddingReceived(null);
    }
  };

  // Collect categories for the editor modal
  const categories = useMemo(
    () => Array.from(new Set(eventTypes.map(getEventCategoryLabel).filter(Boolean))),
    [eventTypes]
  );

  // Group events by category
  const eventsByCategory = useMemo(() => {
    const filtered = eventTypes.filter((event) => {
      if (!searchQuery) return true;
      const query = searchQuery.toLowerCase();
      return (
        (event.eventType || '').toLowerCase().includes(query) ||
        getEventDisplayLabel(event).toLowerCase().includes(query) ||
        getEventDescription(event).toLowerCase().includes(query) ||
        getEventCategoryLabel(event).toLowerCase().includes(query)
      );
    });

    const grouped = filtered.reduce((acc, event) => {
      const category = getEventCategoryLabel(event);
      if (!acc[category]) {
        acc[category] = [];
      }
      acc[category].push(event);
      return acc;
    }, {} as Record<string, EventType[]>);

    // Sort categories and events
    const sorted: Record<string, EventType[]> = {};
    Object.keys(grouped).sort().forEach((category) => {
      sorted[category] = grouped[category].sort((a, b) =>
        getEventDisplayLabel(a).localeCompare(getEventDisplayLabel(b))
      );
    });

    return sorted;
  }, [eventTypes, searchQuery]);

  const totalEvents = useMemo(() => {
    return Object.values(eventsByCategory).reduce((sum, events) => sum + events.length, 0);
  }, [eventsByCategory]);

  const handleEventClick = (event: EventType) => {
    setSelectedEvent(event);
    setDrawerOpen(true);
  };

  const handleCreateIntegration = (eventType: string) => {
    navigate(`/integrations/new?eventType=${encodeURIComponent(eventType)}`);
  };

  const handleEdit = (event: EventType) => {
    setEditingEvent(event);
    setEditorOpen(true);
  };

  const handleDelete = async (event: EventType) => {
    setDeleteBusy(true);
    try {
      await deleteEventType(event.eventType);
      notify.success(`Event type "${getEventDisplayLabel(event)}" deleted`);
      queryClient.invalidateQueries({ queryKey: [EVENT_TYPE_CATALOG_QUERY_KEY] });
    } catch (err: any) {
      notify.error(err?.message || 'Failed to delete event type');
    } finally {
      setDeleteBusy(false);
      setDeleting(null);
    }
  };

  const handleTurnOn = async (event: EventType) => {
    setTurningOn(event.eventType);
    try {
      await updateEventType(event.eventType, { isActive: true });
      notify.success(`"${getEventDisplayLabel(event)}" is on. It can be picked in integrations again.`);
      queryClient.invalidateQueries({ queryKey: [EVENT_TYPE_CATALOG_QUERY_KEY] });
    } catch (err: any) {
      notify.error(err?.message || 'Could not turn on the event type. Try again.');
    } finally {
      setTurningOn(null);
    }
  };

  const handleImportTemplates = async () => {
    setImporting(true);
    try {
      const result = await importEventTemplates();
      notify.success(result.message);
      queryClient.invalidateQueries({ queryKey: [EVENT_TYPE_CATALOG_QUERY_KEY] });
    } catch (err: any) {
      notify.error(err?.message || 'Failed to import templates');
    } finally {
      setImporting(false);
    }
  };

  const handleAddNew = () => {
    setEditingEvent(null);
    setDraft(null);
    setEditorOpen(true);
  };

  const isOrgSpecific = (event: EventType) => event.orgId !== null && event.orgId !== undefined;

  return (
    <PageTemplate
      className="event-catalog-workspace"
      title="Event catalog"
      description="Browse shared event templates and organization-specific event types."
      actions={
        <PermissionGuard feature={FEATURES.EVENT_CATALOGUE} operation="write">
          <Stack direction="horizontal" gap={2} wrap="wrap">
            <Button label="Import templates" variant="secondary" isLoading={importing} onClick={handleImportTemplates} />
            <Button label="Add event type" variant="primary" onClick={handleAddNew} />
          </Stack>
        </PermissionGuard>
      }
    >

      <FilterBar rightSlot={
        <Button label="Refresh" variant="secondary" aria-label="Refresh event catalog" onClick={() => refetch()} />
      }>
        <SearchInput
          value={searchQuery}
          onChange={setSearchQuery}
          isNarrow={isMobile}
          label="Search event catalog"
          placeholder="Search event types"
          width={360}
        />
      </FilterBar>

      {receivedNotInCatalog.length > 0 && (
        <section className="event-catalog-received" aria-label="Received events not in the catalog">
          <Text weight="semibold" display="block">Received, not in the catalog yet</Text>
          <Text type="supporting" size="sm" color="secondary" display="block">
            Your systems already send these. Add one to pick it in integrations and map its fields.
          </Text>
          <RowTable
            label="Received events not in the catalog"
            rows={receivedNotInCatalog}
            rowKey={(item) => item.eventType}
            columns={[
              { key: 'eventType', header: 'Event type', width: 'minmax(0, 2fr)', render: (item) => <Text type="code" maxLines={1} hasTruncateTooltip>{item.eventType}</Text> },
              { key: 'count', header: 'Recent', width: '6rem', render: (item) => <Text>{item.count}</Text> },
              {
                key: 'actions',
                header: 'Actions',
                width: '9rem',
                render: (item) => (
                  <PermissionGuard feature={FEATURES.EVENT_CATALOGUE} operation="write">
                    <Button label="Add to catalog" variant="secondary" size="sm" isLoading={addingReceived === item.eventType} onClick={() => handleAddReceived(item.eventType, item.latestEventId)} />
                  </PermissionGuard>
                ),
              },
            ]}
          />
        </section>
      )}

      <section aria-label="Event catalog summary">
        <StatPillRow
          items={[
            { title: 'Total event types', value: eventTypes.length, tone: cssVar.text.secondary },
            { title: 'Categories shown', value: Object.keys(eventsByCategory).length, tone: cssVar.text.secondary },
            { title: 'Organization-specific', value: eventTypes.filter(isOrgSpecific).length, tone: cssVar.text.secondary },
            ...(eventTypes.some(isTurnedOff) ? [{ title: 'Inactive', value: eventTypes.filter(isTurnedOff).length, tone: cssVar.warning.text }] : []),
            ...(searchQuery ? [{ title: 'Matching events', value: totalEvents, tone: cssVar.text.secondary }] : []),
          ]}
        />
      </section>

      {isLoading ? (
        <StatePanel glyph="connecting" title="Loading event catalog" size="compact" />
      ) : error ? (
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Event catalog could not be loaded"
          description={error instanceof Error ? error.message : 'The request failed. Try again.'}
          actions={<Button label="Retry" variant="secondary" onClick={() => refetch()} />}
        />
      ) : totalEvents === 0 ? (
        <StatePanel
          glyph="searching"
          title={searchQuery ? 'No event types match this search' : 'No event types available'}
          description={searchQuery ? 'Try another term or clear the search.' : 'Add a custom event type or import the shared templates.'}
          actions={searchQuery ? <Button label="Clear search" variant="secondary" onClick={() => setSearchQuery('')} /> : undefined}
        />
      ) : (
        <div className="event-catalog-categories">
          {Object.entries(eventsByCategory).map(([category, events]) => (
            <Collapsible
              key={category}
              defaultIsOpen
              trigger={
                <div className="event-catalog-category-heading">
                  <Text weight="semibold">{category}</Text>
                  <MetaTag size="small" variant="neutral">{events.length} {events.length === 1 ? 'event' : 'events'}</MetaTag>
                </div>
              }
            >
              <RowTable<EventType>
                label={`${category} event types`}
                rows={events}
                rowKey={(event) => event.eventType}
                rowAttributes={(event) => ({ 'data-record-id': event.eventType })}
                columns={[
                  {
                    key: 'name',
                    header: 'Name',
                    width: 'minmax(12rem, 2fr)',
                    render: (event) => (
                      <Stack gap={0}>
                        <Button label={getEventDisplayLabel(event)} variant="ghost" className="event-catalog-view-button" onClick={() => handleEventClick(event)} aria-label={`View details for ${getEventDisplayLabel(event)}`} />
                        <Text type="supporting" color="secondary" maxLines={2} hasTruncateTooltip>{getEventDescription(event) || 'No description available'}</Text>
                        <Stack direction="horizontal" gap={1} wrap="wrap">
                          <MetaTag size="small" variant="neutral">{event.fields?.length || 0} {event.fields?.length === 1 ? 'field' : 'fields'}</MetaTag>
                          {event.samplePayload && <MetaTag size="small" variant="neutral">Sample available</MetaTag>}
                        </Stack>
                      </Stack>
                    ),
                  },
                  { key: 'eventType', header: 'Event type', width: 'minmax(10rem, 1.5fr)', render: (event) => <Text type="code" maxLines={1} hasTruncateTooltip>{event.eventType}</Text> },
                  { key: 'scope', header: 'Scope', width: '8rem', render: (event) => <MetaTag size="small" variant={isOrgSpecific(event) ? 'event' : 'neutral'}>{isOrgSpecific(event) ? 'Custom' : 'Global template'}</MetaTag> },
                  { key: 'status', header: 'Status', width: '7rem', render: (event) => <StatusBadge status={isTurnedOff(event) ? 'INACTIVE' : 'ACTIVE'} label={isTurnedOff(event) ? 'Inactive' : 'Active'} variant={isTurnedOff(event) ? 'neutral' : 'success'} size="small" /> },
                  { key: 'fields', header: 'Fields', width: '6rem', render: (event) => <Text>{event.fields?.length || 0} {event.fields?.length === 1 ? 'field' : 'fields'}</Text> },
                  {
                    key: 'actions',
                    header: 'Actions',
                    width: '17rem',
                    render: (event) => (
                      <Stack direction="horizontal" gap={1} wrap="wrap">
                        <PermissionGuard feature={FEATURES.EVENT_CATALOGUE} operation="write">
                          {isOrgSpecific(event) && (
                            <>
                              {isTurnedOff(event) && <Button label="Turn on" variant="secondary" size="sm" aria-label={`Turn on ${getEventDisplayLabel(event)}`} isLoading={turningOn === event.eventType} onClick={() => void handleTurnOn(event)} />}
                              <Button label="Edit" variant="secondary" size="sm" aria-label={`Edit ${getEventDisplayLabel(event)}`} onClick={() => handleEdit(event)} />
                              <Button label="Delete" variant="destructive" size="sm" aria-label={`Delete ${getEventDisplayLabel(event)}`} onClick={() => setDeleting(event)} />
                            </>
                          )}
                        </PermissionGuard>
                        {!isMobile && !isTurnedOff(event) && <Button label="Create integration" variant="secondary" size="sm" onClick={() => handleCreateIntegration(event.eventType)} />}
                      </Stack>
                    ),
                  },
                ]}
              />
            </Collapsible>
          ))}
        </div>
      )}

      <ConfirmDialog
        isOpen={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title={deleting ? `Delete "${getEventDisplayLabel(deleting)}"?` : ''}
        description="This will permanently remove this event type from your catalogue."
        actionLabel="Delete"
        destructive
        isBusy={deleteBusy}
        onConfirm={() => (deleting ? handleDelete(deleting) : undefined)}
      />

      {/* Event Detail Drawer */}
      <EventDetailDrawer
        event={selectedEvent}
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          setSelectedEvent(null);
        }}
        onCreateIntegration={handleCreateIntegration}
      />

      {/* Add / Edit Event Type Modal */}
      <EventTypeEditorModal
        open={editorOpen}
        onClose={() => {
          setEditorOpen(false);
          setEditingEvent(null);
          setDraft(null);
        }}
        existing={editingEvent}
        categories={categories}
        draft={draft}
      />
    </PageTemplate>
  );
};
