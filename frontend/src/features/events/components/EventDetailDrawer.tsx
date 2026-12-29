import { useEffect, useMemo, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Divider } from '@astryxdesign/core/Divider';
import { Drawer } from '@astryxdesign/core/Drawer';
import { Stack } from '@astryxdesign/core/Stack';
import { Text as AstryxText } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { Tab, TabList } from '@astryxdesign/core';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import { EventType, FieldSchema } from '../../../services/api';
import { RowTable } from '../../../components/common/RowTable';
import { useNotify } from '../../../hooks/useNotify';
import { StatePanel } from '../../../components/common/StatePanel';
import { copyTextToClipboard } from '../../../utils/clipboard';

interface EventDetailDrawerProps {
  event: EventType | null;
  open: boolean;
  onClose: () => void;
  onCreateIntegration: (eventType: string) => void;
}

export const EventDetailDrawer = ({ event, open, onClose, onCreateIntegration }: EventDetailDrawerProps) => {
  const [activeTab, setActiveTab] = useState<'schema' | 'sample' | 'usage'>('schema');
  useEffect(() => setActiveTab('schema'), [event?.eventType, open]);
  const notify = useNotify();

  const handleCopySample = async () => {
    if (event?.samplePayload) {
      const copied = await copyTextToClipboard(JSON.stringify(event.samplePayload, null, 2));
      if (copied) {
        notify.success('Sample payload copied to clipboard');
      } else {
        notify.error('Failed to copy to clipboard');
      }
    }
  };

  const handleCopyEventType = async () => {
    if (event?.eventType) {
      const copied = await copyTextToClipboard(event.eventType);
      if (copied) {
        notify.success('Event type copied to clipboard');
      } else {
        notify.error('Failed to copy to clipboard');
      }
    }
  };

  const handleCreateIntegration = () => {
    if (event?.eventType) {
      onCreateIntegration(event.eventType);
      onClose();
    }
  };

  const schemaRows = useMemo(() => {
    const buildRows = (fields: FieldSchema[], depth = 0): any[] =>
      fields.flatMap((field) => {
        const base = { ...field, depth, key: field.path || `${field.name}-${depth}` };
        const nestedItems = field.itemSchema ? buildRows(field.itemSchema, depth + 1) : [];
        const nestedProps = field.properties ? buildRows(field.properties, depth + 1) : [];
        return [base, ...nestedItems, ...nestedProps];
      });

    return event?.fields ? buildRows(event.fields) : [];
  }, [event?.fields]);

  if (!open) return null;
  if (!event) {
    return (
      <Drawer isOpen={open} onOpenChange={(next) => { if (!next) onClose(); }} label="Event details">
        <Stack gap={3} padding={4}>
          <Heading level={2}>Loading event...</Heading>
          <StatePanel title="Loading event" size="compact" />
        </Stack>
      </Drawer>
    );
  }

  return (
    <Drawer isOpen={open} onOpenChange={(next) => { if (!next) onClose(); }} label={event.label || 'Event details'}>
      <Stack gap={5} padding={4}>
        <Stack direction="horizontal" justify="between" align="center" gap={2} wrap="wrap">
          <Heading level={2}>{event.label || 'Event details'}</Heading>
          {event.isActive === false
            ? <AstryxText color="secondary">Inactive. Turn it on in the catalog to use it in new integrations.</AstryxText>
            : <Button label="Create integration" variant="primary" onClick={handleCreateIntegration} />}
        </Stack>
        {/* Event Info */}
        <div>
          <Stack gap={3}>
            <div>
              <AstryxText type="supporting" color="secondary" className="console-block-margin-bottom-1" size="sm">
                Event Type
              </AstryxText>
              <div className="console-flex-center-gap-2">
                <AstryxText type="code" size="base">
                  {event.eventType}
                </AstryxText>
                <Button label="Copy" variant="ghost" size="sm" onClick={handleCopyEventType} aria-label="Copy event type" />
              </div>
            </div>

            <div>
              <AstryxText type="supporting" color="secondary" className="console-block-margin-bottom-1" size="sm">
                Category
              </AstryxText>
              <AstryxText>{event.category}</AstryxText>
            </div>

            <div>
              <AstryxText type="supporting" color="secondary" className="console-block-margin-bottom-1" size="sm">
                Description
              </AstryxText>
              <AstryxText as="p" display="block" className="console-margin-none" size="base">
                {event.description}
              </AstryxText>
            </div>

            <div>
              <AstryxText type="supporting" color="secondary" className="console-block-margin-bottom-1" size="sm">
                Implementation
              </AstryxText>
              <AstryxText type="code" className="event-detail-implementation-code" size="sm">
                {event.implementationClass}
              </AstryxText>
            </div>
          </Stack>
        </div>

        <Divider />

        <TabList
          role="tablist"
          aria-label="Event detail sections"
          value={activeTab}
          onChange={(value) => setActiveTab(value as typeof activeTab)}
          hasDivider
        >
          <Tab
            id="event-detail-schema-tab"
            value="schema"
            label={`Field Schema (${event.fields?.length || 0})`}
            icon={<GatewayIcon name="DatabaseOutlined" aria-hidden="true" />}
            panelId="event-detail-schema-panel"
          />
          <Tab
            id="event-detail-sample-tab"
            value="sample"
            label="Sample Payload"
            icon={<GatewayIcon name="CodeOutlined" aria-hidden="true" />}
            panelId="event-detail-sample-panel"
          />
          <Tab
            id="event-detail-usage-tab"
            value="usage"
            label="Usage Guide"
            icon={<GatewayIcon name="InfoCircleOutlined" aria-hidden="true" />}
            panelId="event-detail-usage-panel"
          />
        </TabList>
        <div
          id="event-detail-schema-panel"
          role="tabpanel"
          aria-labelledby="event-detail-schema-tab"
          hidden={activeTab !== 'schema'}
          tabIndex={0}
        >
          <div className="event-detail-schema-scroll">
            {event.fields && event.fields.length > 0 ? (
              <RowTable<any>
                label="Field schema"
                rows={schemaRows}
                rowKey={(row) => row.key}
                columns={[
                  {
                    key: 'name',
                    header: 'Field',
                    render: (record) => (
                      <div style={{ paddingLeft: record.depth * 16 }}>
                        <div className="event-detail-field-name">
                          <AstryxText type="code" size="sm">{record.name}</AstryxText>
                          {record.required && <AstryxText type="supporting" color="secondary">Required</AstryxText>}
                        </div>
                        <AstryxText type="supporting" color="secondary" size="sm">{record.path}</AstryxText>
                      </div>
                    ),
                  },
                  {
                    key: 'type',
                    header: 'Type',
                    width: '12rem',
                    render: (record) => (
                      <Stack direction="horizontal" gap={1} wrap="wrap">
                        <AstryxText type="code">{record.type}</AstryxText>
                        {record.itemType && <AstryxText type="supporting" color="secondary">items: {record.itemType}</AstryxText>}
                      </Stack>
                    ),
                  },
                  {
                    key: 'description',
                    header: 'Description',
                    width: 'minmax(0, 2fr)',
                    render: (record) => (record.description ? <AstryxText size="base">{record.description}</AstryxText> : <AstryxText type="supporting" color="secondary" size="sm">—</AstryxText>),
                  },
                ]}
              />
            ) : (
              <AstryxText type="supporting" color="secondary">
                No field schema available
              </AstryxText>
            )}
          </div>
        </div>
        <div
          id="event-detail-sample-panel"
          role="tabpanel"
          aria-labelledby="event-detail-sample-tab"
          hidden={activeTab !== 'sample'}
          tabIndex={0}
        >
          {event.samplePayload ? (
            <div>
              <div className="event-detail-copy-action">
                <Button label="Copy sample" variant="secondary" size="sm" onClick={handleCopySample} aria-label="Copy sample payload" />
              </div>
              <pre
                tabIndex={0}
                aria-label="Sample payload"
                className="clamped-code-block console-type-caption event-detail-sample-code"
              >
                {JSON.stringify(event.samplePayload, null, 2)}
              </pre>
            </div>
          ) : (
            <AstryxText type="supporting" color="secondary">
              No sample payload available
            </AstryxText>
          )}
        </div>
        <div
          id="event-detail-usage-panel"
          role="tabpanel"
          aria-labelledby="event-detail-usage-tab"
          hidden={activeTab !== 'usage'}
          tabIndex={0}
        >
          <div>
            <Stack gap={4}>
              <div>
                <Heading level={5}>When This Event Triggers</Heading>
                <AstryxText as="p" display="block" type="supporting" color="secondary">
                  {event.description}
                </AstryxText>
              </div>
              <div>
                <Heading level={5}>Common Use Cases</Heading>
                <ul className="event-detail-usage-list">
                  <li className="console-margin-bottom-2">
                    <AstryxText>Send real-time notifications to external systems</AstryxText>
                  </li>
                  <li className="console-margin-bottom-2">
                    <AstryxText>Sync data to CRM or ERP platforms</AstryxText>
                  </li>
                  <li className="console-margin-bottom-2">
                    <AstryxText>Trigger automated workflows</AstryxText>
                  </li>
                  <li className="console-margin-bottom-2">
                    <AstryxText>Update data warehouses or analytics platforms</AstryxText>
                  </li>
                </ul>
              </div>
              <div>
                <Heading level={5}>Creating a Integration</Heading>
                <AstryxText as="p" display="block" type="supporting" color="secondary">
                  Click the "Create Integration" button to configure a integration for this event type. You'll be able
                  to:
                </AstryxText>
                <ul className="event-detail-usage-list">
                  <li className="console-margin-bottom-2">
                    <AstryxText>Set the target URL to receive events</AstryxText>
                  </li>
                  <li className="console-margin-bottom-2">
                    <AstryxText>Configure authentication (API Key, OAuth, Basic)</AstryxText>
                  </li>
                  <li className="console-margin-bottom-2">
                    <AstryxText>Transform the payload with a script</AstryxText>
                  </li>
                  <li className="console-margin-bottom-2">
                    <AstryxText>Set scope (include children entities or exclude specific entities)</AstryxText>
                  </li>
                </ul>
              </div>
              <div className="event-detail-pro-tip">
                <Stack gap={2}>
                  <AstryxText weight="semibold" className="console-text-info">
                    💡 Pro Tip
                  </AstryxText>
                  <AstryxText type="supporting" color="secondary">
                    Use the Field Schema tab to understand available fields, then use the Sample Payload tab to see the
                    actual data structure. This helps you write accurate transformations.
                  </AstryxText>
                </Stack>
              </div>
            </Stack>
          </div>
        </div>
      </Stack>
    </Drawer>
  );
};
