/**
 * Inspector Panel Component
 *
 * Right sidebar for editing selected node properties
 */

import React from 'react';
import { Form, Input, Select, InputNumber, Switch, Space, Divider } from '@/components/common/controls';
import { Banner } from '@astryxdesign/core/Banner';
import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import { cssVar } from '../../../design-system/utils';
import { StatePanel } from '../../../components/common/StatePanel';
import type {
  FlowNode,
  FlowNodeData,
  TriggerNodeData,
  InboundAuthNodeData,
  OutboundAuthNodeData,
  HttpNodeData,
  TransformNodeData,
  FilterNodeData,
  ScheduleScriptNodeData,
  DelayNodeData,
  MultiActionNodeData,
  ResponseNodeData,
  IntegrationNodeData,
  AuthType,
  HttpMethod,
  TransformMode,
} from '../state/flowTypes';
import { Button } from '../../../components/common/LegacyButton';

const { TextArea } = Input;
const { Option } = Select;

export interface InspectorPanelProps {
  selectedNode: FlowNode | null;
  onUpdateNode: (nodeId: string, updates: Partial<Omit<FlowNodeData, 'nodeType'>>) => void;
  onDeleteNode: (nodeId: string) => void;
  onDuplicateNode?: (nodeId: string) => void;
}

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  selectedNode,
  onUpdateNode,
  onDeleteNode,
  onDuplicateNode,
}) => {
  if (!selectedNode) {
    return (
      <div
        style={{
          width: '350px',
          height: '100%',
          background: cssVar.bg.base,
          borderLeft: `1px solid ${cssVar.border.default}`,
          padding: 'var(--spacing-6)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <StatePanel size="compact" glyph="searching" title="No step selected" description="Select a step to edit it." />
      </div>
    );
  }

  return (
    <InspectorPanelEditor
      selectedNode={selectedNode}
      onUpdateNode={onUpdateNode}
      onDeleteNode={onDeleteNode}
      onDuplicateNode={onDuplicateNode}
    />
  );
};

interface InspectorPanelEditorProps extends Omit<InspectorPanelProps, 'selectedNode'> {
  selectedNode: FlowNode;
}

const InspectorPanelEditor: React.FC<InspectorPanelEditorProps> = ({
  selectedNode,
  onUpdateNode,
  onDeleteNode,
  onDuplicateNode,
}) => {
  const [form] = Form.useForm();

  // Update form when selected node changes
  React.useEffect(() => {
    form.setFieldsValue(selectedNode.data);
  }, [selectedNode, form]);

  const handleFormChange = (_changedValues: any, allValues: any) => {
    // Never allow changing the discriminant. It breaks the FlowNodeData union.
    const { nodeType: _nodeType, errors: _errors, warnings: _warnings, ...updates } = allValues || {};
    onUpdateNode(selectedNode.id, updates);
  };

  const handleDelete = () => {
    onDeleteNode(selectedNode.id);
  };

  const handleDuplicate = () => {
    onDuplicateNode?.(selectedNode.id);
  };

  return (
    <div
      style={{
        width: '350px',
        height: '100%',
        background: cssVar.bg.base,
        borderLeft: `1px solid ${cssVar.border.default}`,
        overflowY: 'auto',
        padding: 'var(--spacing-4)',
      }}
    >
      <div className="console-margin-bottom-4">
        <Heading level={5} accessibilityLevel={2} className="console-margin-bottom-2">
          {selectedNode.data.label || 'Node Properties'}
        </Heading>
        <Text type="supporting" size="sm" color="secondary" display="block">
          {selectedNode.type}
        </Text>
      </div>

      {selectedNode.data.errors && selectedNode.data.errors.length > 0 && (
        <Banner
          title="Validation Errors"
          description={
            <ul className="console-list-reset-indent">
              {selectedNode.data.errors.map((error, idx) => (
                <li key={idx}>{error}</li>
              ))}
            </ul>
          }
          status="error"
        />
      )}

      <Form form={form} layout="vertical" onValuesChange={handleFormChange} size="small">
        {/* Common fields */}
        <Form.Item label="Label" name="label">
          <Input placeholder="Node label" />
        </Form.Item>

        <Form.Item label="Description" name="description">
          <TextArea rows={2} placeholder="Optional description" />
        </Form.Item>

        <Divider />

        {/* Node-specific fields */}
        {renderNodeSpecificFields(selectedNode, form)}
      </Form>

      <Divider />

      {/* Actions */}
      <Space direction="vertical" className="console-width-full">
        {onDuplicateNode && (
          <Button icon={<GatewayIcon name="CopyOutlined" />} onClick={handleDuplicate} block>
            Duplicate Node
          </Button>
        )}

        <Button
          danger
          icon={<GatewayIcon name="DeleteOutlined" />}
          onClick={handleDelete}
          block
          disabled={selectedNode.type === 'trigger'}
        >
          Delete Node
        </Button>

        {selectedNode.type === 'trigger' && (
          <Text type="supporting" size="sm" color="secondary" display="block" className="ui-extracted-9034f05ba4">
            Trigger node cannot be deleted
          </Text>
        )}
      </Space>
    </div>
  );
};

// Helper function to render node-specific form fields
function renderNodeSpecificFields(node: FlowNode, form: any): React.ReactNode {
  switch (node.type) {
    case 'trigger':
      return renderTriggerFields(node.data as TriggerNodeData, form);
    case 'inboundAuth':
      return renderInboundAuthFields(node.data as InboundAuthNodeData, form);
    case 'outboundAuth':
      return renderOutboundAuthFields(node.data as OutboundAuthNodeData, form);
    case 'http':
      return renderHttpFields(node.data as HttpNodeData, form);
    case 'transform':
      return renderTransformFields(node.data as TransformNodeData, form);
    case 'filter':
      return renderFilterFields(node.data as FilterNodeData, form);
    case 'scheduleScript':
      return renderScheduleScriptFields(node.data as ScheduleScriptNodeData, form);
    case 'delay':
      return renderDelayFields(node.data as DelayNodeData, form);
    case 'multiAction':
      return renderMultiActionFields(node.data as MultiActionNodeData, form);
    case 'response':
      return renderResponseFields(node.data as ResponseNodeData, form);
    case 'integration':
      return renderIntegrationFields(node.data as IntegrationNodeData, form);
    default:
      return (
        <Text type="supporting" color="secondary">
          No configuration available
        </Text>
      );
  }
}

function renderTriggerFields(data: TriggerNodeData, form: any): React.ReactNode {
  return (
    <Form.Item noStyle shouldUpdate>
      {() => {
        const triggerType = form.getFieldValue('triggerType');
        const scheduleType = form.getFieldValue('scheduleType');

        return (
          <>
            {triggerType === 'INBOUND' && (
              <>
                <Text type="supporting" size="sm" color="secondary" display="block">
                  Inbound Integration: This integration acts as an HTTP proxy, forwarding incoming requests to a target URL.
                </Text>
                <Form.Item
                  label="Integration Identifier"
                  name="inboundType"
                  rules={[
                    { required: true, message: 'Integration identifier is required' },
                    {
                      pattern: /^[a-z0-9-]+$/,
                      message: 'Must be lowercase alphanumeric with hyphens only',
                    },
                  ]}
                  extra="Unique identifier used in the API path (e.g., 'clevertap', 'salesforce', 'zoho-crm')"
                >
                  <Input placeholder="e.g., clevertap" />
                </Form.Item>
              </>
            )}

            {triggerType === 'OUTBOUND_EVENT' && (
              <Form.Item label="Event Name" name="eventName" rules={[{ required: true }]}>
                <Select placeholder="Select event">
                  <Option value="OP_VISIT_CREATED">OP Visit Created</Option>
                  <Option value="LAB_RESULT_READY">Lab Result Ready</Option>
                  <Option value="APPOINTMENT_CONFIRMED">Appointment Confirmed</Option>
                </Select>
              </Form.Item>
            )}

            {triggerType === 'OUTBOUND_SCHEDULED' && (
              <>
                <Form.Item label="Event Type" name="eventName" rules={[{ required: true }]}>
                  <Input placeholder="SCHEDULED_EVENT" />
                </Form.Item>
                <Form.Item label="Schedule Type" name="scheduleType" rules={[{ required: true }]}>
                  <Select placeholder="Select type">
                    <Option value="CRON">Cron Expression</Option>
                    <Option value="DELAYED">Delayed (One-time)</Option>
                    <Option value="RECURRING">Recurring Interval</Option>
                  </Select>
                </Form.Item>

                {scheduleType === 'CRON' && (
                  <Form.Item label="Cron Expression" name="cronExpression" rules={[{ required: true }]}>
                    <Input placeholder="0 0 * * *" />
                  </Form.Item>
                )}

                {scheduleType === 'DELAYED' && (
                  <Form.Item label="Delay (seconds)" name="delaySeconds" rules={[{ required: true }]}>
                    <InputNumber min={1} className="console-width-full" />
                  </Form.Item>
                )}

                {scheduleType === 'RECURRING' && (
                  <>
                    <Form.Item label="Interval" name="recurringInterval" rules={[{ required: true }]}>
                      <InputNumber min={1} className="console-width-full" />
                    </Form.Item>
                    <Form.Item label="Unit" name="recurringUnit" rules={[{ required: true }]}>
                      <Select>
                        <Option value="SECONDS">Seconds</Option>
                        <Option value="MINUTES">Minutes</Option>
                        <Option value="HOURS">Hours</Option>
                        <Option value="DAYS">Days</Option>
                      </Select>
                    </Form.Item>
                  </>
                )}
              </>
            )}
          </>
        );
      }}
    </Form.Item>
  );
}

function renderInboundAuthFields(data: InboundAuthNodeData, form: any): React.ReactNode {
  return (
    <>
      <Form.Item label="Auth Type" name="authType" rules={[{ required: true }]}>
        <Select>
          <Option value="NONE">None</Option>
          <Option value="API_KEY">API Key</Option>
          <Option value="BEARER">Bearer Token</Option>
          <Option value="BASIC">Basic Auth</Option>
        </Select>
      </Form.Item>

      <Form.Item noStyle shouldUpdate>
        {() => {
          const authType = form.getFieldValue('authType') as AuthType;
          return (
            <>
              {authType === 'API_KEY' && (
                <>
                  <Form.Item label="API Key Header" name="apiKeyHeader">
                    <Input placeholder="X-API-Key" />
                  </Form.Item>
                  <Form.Item label="Expected API Key" name="expectedApiKey" rules={[{ required: true }]}>
                    <Input.Password placeholder="Expected key value" />
                  </Form.Item>
                </>
              )}

              {authType === 'BEARER' && (
                <Form.Item label="Expected Token" name="expectedBearerToken" rules={[{ required: true }]}>
                  <Input.Password placeholder="Expected bearer token" />
                </Form.Item>
              )}

              {authType === 'BASIC' && (
                <>
                  <Form.Item label="Expected Username" name="expectedUsername" rules={[{ required: true }]}>
                    <Input placeholder="Username" />
                  </Form.Item>
                  <Form.Item label="Expected Password" name="expectedPassword" rules={[{ required: true }]}>
                    <Input.Password placeholder="Password" />
                  </Form.Item>
                </>
              )}
            </>
          );
        }}
      </Form.Item>
    </>
  );
}

function renderOutboundAuthFields(data: OutboundAuthNodeData, form: any): React.ReactNode {
  return (
    <>
      <Form.Item label="Auth Type" name="authType" rules={[{ required: true }]}>
        <Select>
          <Option value="NONE">None</Option>
          <Option value="API_KEY">API Key</Option>
          <Option value="BEARER">Bearer Token</Option>
          <Option value="BASIC">Basic Auth</Option>
          <Option value="OAUTH2">OAuth 2.0</Option>
        </Select>
      </Form.Item>

      <Form.Item noStyle shouldUpdate>
        {() => {
          const authType = form.getFieldValue('authType') as AuthType;
          return (
            <>
              {authType === 'API_KEY' && (
                <>
                  <Form.Item label="API Key Header" name="apiKeyHeader">
                    <Input placeholder="X-API-Key" />
                  </Form.Item>
                  <Form.Item label="API Key" name="apiKey" rules={[{ required: true }]}>
                    <Input.Password placeholder="API key value" />
                  </Form.Item>
                </>
              )}

              {authType === 'BEARER' && (
                <Form.Item label="Bearer Token" name="bearerToken" rules={[{ required: true }]}>
                  <Input.Password placeholder="Bearer token" />
                </Form.Item>
              )}

              {authType === 'BASIC' && (
                <>
                  <Form.Item label="Username" name="basicUsername" rules={[{ required: true }]}>
                    <Input placeholder="Username" />
                  </Form.Item>
                  <Form.Item label="Password" name="basicPassword" rules={[{ required: true }]}>
                    <Input.Password placeholder="Password" />
                  </Form.Item>
                </>
              )}
            </>
          );
        }}
      </Form.Item>
    </>
  );
}

function renderHttpFields(data: HttpNodeData, form: any): React.ReactNode {
  return (
    <>
      <Form.Item label="URL" name="url" rules={[{ required: true, type: 'url' }]}>
        <Input placeholder="https://api.example.com/endpoint" />
      </Form.Item>

      <Form.Item label="Method" name="method" rules={[{ required: true }]}>
        <Select>
          <Option value="GET">GET</Option>
          <Option value="POST">POST</Option>
          <Option value="PUT">PUT</Option>
          <Option value="PATCH">PATCH</Option>
          <Option value="DELETE">DELETE</Option>
        </Select>
      </Form.Item>

      <Form.Item label="Timeout" name="timeout" getValueProps={(ms) => ({ value: typeof ms === 'number' ? ms / 1000 : ms })} normalize={(seconds) => seconds == null ? seconds : Number(seconds) * 1000}>
        <InputNumber min={1} max={60} step={1} addonAfter="seconds" className="console-width-full" />
      </Form.Item>

      <Form.Item label="Retry Count" name="retryCount">
        <InputNumber min={0} max={10} className="console-width-full" />
      </Form.Item>

      <Form.Item label="Retry Delay (ms)" name="retryDelay">
        <InputNumber min={100} max={10000} step={100} className="console-width-full" />
      </Form.Item>
    </>
  );
}

function renderTransformFields(data: TransformNodeData, form: any): React.ReactNode {
  return (
    <>
      <Form.Item label="Transform Mode" name="transformMode" rules={[{ required: true }]}>
        <Select>
          <Option value="NONE">None</Option>
          <Option value="SCRIPT">JavaScript</Option>
        </Select>
      </Form.Item>

      <Form.Item label="Direction" name="transformDirection" rules={[{ required: true }]}>
        <Select>
          <Option value="request">Request</Option>
          <Option value="response">Response</Option>
        </Select>
      </Form.Item>

      <Form.Item noStyle shouldUpdate>
        {() => {
          const transformMode = form.getFieldValue('transformMode') as TransformMode;
          if (transformMode !== 'SCRIPT') return null;

          return (
            <>
              <Form.Item label="Script Code" name="scriptCode" rules={[{ required: true }]}>
                <TextArea
                  rows={10}
                  placeholder="function transform(input) {\n  // Transform logic here\n  return output;\n}"
                  className="console-font-mono"
                />
              </Form.Item>
              <Text type="supporting" size="sm" color="secondary" display="block">
                JavaScript function that receives input and returns transformed output
              </Text>
            </>
          );
        }}
      </Form.Item>
    </>
  );
}

function renderFilterFields(_data: FilterNodeData, _form: any): React.ReactNode {
  return (
    <Text type="supporting" size="sm" color="secondary" display="block">
      This legacy node is not executed by the delivery runtime. Remove it before saving. To skip selected events today,
      use a transformation that returns null.
    </Text>
  );
}

function renderScheduleScriptFields(data: ScheduleScriptNodeData, form: any): React.ReactNode {
  return (
    <>
      <Form.Item label="Schedule Script" name="script" rules={[{ required: true }]}>
        <TextArea
          rows={10}
          placeholder={`// Return a timestamp (ms) or recurring config object\n// Example (delay 1 hour):\nreturn Date.now() + 60 * 60 * 1000;`}
          className="console-font-mono"
        />
      </Form.Item>
      <Text type="supporting" size="sm" color="secondary" display="block">
        Script must return a timestamp (ms) or a recurring config object. This is executed by the scheduler to determine
        when to run the integration.
      </Text>
    </>
  );
}

function renderDelayFields(data: DelayNodeData, form: any): React.ReactNode {
  return (
    <>
      <Form.Item label="Delay Type" name="delayType" rules={[{ required: true }]}>
        <Select>
          <Option value="FIXED">Fixed Delay</Option>
          <Option value="DYNAMIC">Dynamic (Expression)</Option>
        </Select>
      </Form.Item>

      <Form.Item noStyle shouldUpdate>
        {() => {
          const delayType = form.getFieldValue('delayType');
          return (
            <>
              {delayType === 'FIXED' && (
                <Form.Item label="Delay (ms)" name="delayMs" rules={[{ required: true }]}>
                  <InputNumber min={0} max={300000} step={1000} className="console-width-full" />
                </Form.Item>
              )}

              {delayType === 'DYNAMIC' && (
                <Form.Item label="Delay Expression" name="delayExpression" rules={[{ required: true }]}>
                  <Input placeholder="e.g., payload.delaySeconds * 1000" />
                </Form.Item>
              )}
            </>
          );
        }}
      </Form.Item>
    </>
  );
}

function renderMultiActionFields(data: MultiActionNodeData, form: any): React.ReactNode {
  return (
    <>
      <Text type="supporting" size="sm" color="secondary" display="block">
        Actions run in order. Each endpoint is attempted and recorded independently, even when an earlier action fails.
      </Text>

      <Form.List name="actions">
        {(fields, { add, remove }) => (
          <Space direction="vertical" size="small" className="console-width-full">
            {fields.map((field, index) => (
              <div
                key={field.key}
                style={{ border: `1px solid ${cssVar.border.default}`, padding: 'var(--spacing-3)', borderRadius: 4 }}
              >
                <Space align="start" className="console-width-full-between">
                  <Text weight="semibold">Action {index + 1}</Text>
                  <Button
                    type="text"
                    danger
                    icon={<GatewayIcon name="MinusCircleOutlined" />}
                    aria-label={`Remove action ${index + 1}`}
                    onClick={() => remove(field.name)}
                  />
                </Space>
                <Form.Item name={[field.name, 'enabled']} valuePropName="checked">
                  <Switch checkedChildren="Enabled" unCheckedChildren="Disabled" />
                </Form.Item>
                <Form.Item
                  label="Name"
                  name={[field.name, 'name']}
                  rules={[{ required: true, message: 'Action name is required' }]}
                >
                  <Input placeholder="Notify CRM" />
                </Form.Item>
                <Form.Item
                  label="URL"
                  name={[field.name, 'url']}
                  rules={[{ required: true, type: 'url', message: 'Enter a valid URL' }]}
                >
                  <Input placeholder="https://api.example.com/events" />
                </Form.Item>
                <Form.Item
                  label="Method"
                  name={[field.name, 'method']}
                  rules={[{ required: true, message: 'Method is required' }]}
                >
                  <Select>
                    <Option value="GET">GET</Option>
                    <Option value="POST">POST</Option>
                    <Option value="PUT">PUT</Option>
                    <Option value="PATCH">PATCH</Option>
                    <Option value="DELETE">DELETE</Option>
                  </Select>
                </Form.Item>
                <Form.Item name={[field.name, 'id']} hidden>
                  <Input />
                </Form.Item>
              </div>
            ))}
            <Button
              block
              type="dashed"
              icon={<GatewayIcon name="PlusOutlined" />}
              onClick={() =>
                add({
                  id: `action-${Date.now()}`,
                  name: '',
                  enabled: true,
                  url: '',
                  method: 'POST',
                })
              }
            >
              Add action
            </Button>
          </Space>
        )}
      </Form.List>
    </>
  );
}

function renderResponseFields(data: ResponseNodeData, form: any): React.ReactNode {
  return (
    <>
      <Form.Item label="Status Code" name="statusCode" rules={[{ required: true }]}>
        <InputNumber min={100} max={599} className="console-width-full" />
      </Form.Item>

      <Form.Item label="Body Type" name="bodyType" rules={[{ required: true }]}>
        <Select>
          <Option value="json">JSON</Option>
          <Option value="text">Plain Text</Option>
          <Option value="html">HTML</Option>
          <Option value="template">Template</Option>
        </Select>
      </Form.Item>

      <Form.Item noStyle shouldUpdate>
        {() => {
          const bodyType = form.getFieldValue('bodyType');
          if (bodyType !== 'json' && bodyType !== 'template') return null;
          return (
            <Form.Item label="Body Template" name="bodyTemplate">
              <TextArea
                rows={6}
                placeholder='{"status": "success", "data": "{{data}}"}'
                className="console-font-mono"
              />
            </Form.Item>
          );
        }}
      </Form.Item>
    </>
  );
}

function renderIntegrationFields(data: IntegrationNodeData, form: any): React.ReactNode {
  return (
    <>
      <Form.Item label="Integration Name" name="integrationName">
        <Input placeholder="Optional name" />
      </Form.Item>

      <Form.Item label="URL" name="url" rules={[{ required: true, type: 'url' }]}>
        <Input placeholder="https://integration.example.com/endpoint" />
      </Form.Item>

      <Form.Item label="Method" name="method" rules={[{ required: true }]}>
        <Select>
          <Option value="POST">POST</Option>
          <Option value="PUT">PUT</Option>
          <Option value="PATCH">PATCH</Option>
        </Select>
      </Form.Item>

      <Form.Item label="Timeout" name="timeout" getValueProps={(ms) => ({ value: typeof ms === 'number' ? ms / 1000 : ms })} normalize={(seconds) => seconds == null ? seconds : Number(seconds) * 1000}>
        <InputNumber min={1} max={60} step={1} addonAfter="seconds" className="console-width-full" />
      </Form.Item>

      <Form.Item label="Retry Count" name="retryCount">
        <InputNumber min={0} max={10} className="console-width-full" />
      </Form.Item>

      <Form.Item label="Enable DLQ" name="enableDLQ" valuePropName="checked">
        <Switch />
      </Form.Item>
    </>
  );
}

export default InspectorPanel;
