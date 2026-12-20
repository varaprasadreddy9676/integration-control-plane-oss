import type { ReactNode } from 'react';
import { editorFontSize } from '../../../../../design-system/utils';
import { Typography } from '@/components/common/LegacyTypography';
import { Form, Input, InputNumber, Select, Space, Divider, Switch } from '@/components/common/LegacyAntdControls';
import { Icon as GatewayIcon } from '../../../../../components/common/Icon';
import { Stack } from '@astryxdesign/core/Stack';
import Editor from '@monaco-editor/react';

const { Text } = Typography;
import { ConfigSection } from '../../../../../components/common/ConfigSection';
import { InlineHint } from '../../../../../components/common/InlineHint';
import { ConfigurationPanelContent } from './ConfigurationPanel';
import { AuthenticationPanelContent } from './AuthenticationPanel';
import { MultiActionList } from './MultiActionList';
import { DeliveryReliabilitySection } from './DeliveryReliabilitySection';
import { DeliveryReliabilitySummary } from './DeliveryReliabilitySummary';
import { DeliveryFollowUpSection, DeliveryFollowUpView } from '../../../components/detail/DeliveryFollowUpSection';
import { DeliveryTimingSection } from './DeliveryTimingSection';
import { LifecyclePanelContent } from './LifecyclePanel';
import { TransformationPanelContent } from './TransformationPanel';
import { getDeliveryModeChipLabel } from '../utils/deliveryMode';
import { visibleDeliveryTabs } from '../utils/deliveryLayout';
import { classicFromSteps } from '../utils/classicSteps';
import type { DeliveryLayout } from '../utils/deliveryLayout';
import { DeliveryTab } from '../../../../stages/components/delivery-tab/DeliveryTab';
import { DeliveryStagesSection } from '../../../../stages/components/delivery-tab/DeliveryStagesSection';
import { DeliveryStagesView } from '../../../../stages/components/delivery-tab/DeliveryStagesView';
import type { StageConfig, StageHook } from '../../../../../services/stages-api';
import type { DeliveryTarget } from '../../../../stages/deliveryTargets';
import type { MappingRow } from '../../../components/visual-mapper';
import { Button } from '../../../../../components/common/LegacyButton';
import { singleToDestinations, destinationToSingle } from '../utils/destinationConversion';
import type { StepEditors } from '../../../../stages/canvas/stepEditors';
import { deliveriesOf, stageCountOf } from '../../../../stages/deliveryTargets';
import type { IntegrationSectionItem } from './IntegrationSections';

/**
 * One destination's steps, read and written by their absolute form path. A Form.Item would not do: inside the
 * destinations list its name is relative to the list, so it would point at the wrong place.
 */
const DestinationStages = ({
  form,
  target,
  ...rest
}: { form: any; target: DeliveryTarget } & Omit<Parameters<typeof DeliveryStagesSection>[0], 'form' | 'target' | 'value' | 'onChange'>) => {
  const path = [...target.namePath, 'stages'];
  const stages = Form.useWatch(path, { form, preserve: true }) as StageConfig[] | undefined;
  return (
    <DeliveryStagesSection
      form={form}
      target={target}
      value={stages || []}
      onChange={(next) => form.setFieldValue(path, next)}
      {...rest}
    />
  );
};

/** A destination as it reads when only viewing: where it sends, what it sends, and its steps in order. */
const ReadOnlyDestinationCard = ({ title, destination }: { title: string; destination: any }) => {
  const rows = destination?.transformation?.mappingDefinition?.rows as MappingRow[] | undefined;
  const script = String(destination?.transformation?.script || '').trim();
  const message = rows?.length
    ? `${rows.length} field${rows.length === 1 ? '' : 's'} mapped`
    : !script || script === 'return payload;'
      ? 'The event as it is'
      : 'Custom code';
  return (
    <ConfigSection icon={<GatewayIcon name="ApiOutlined" />} title={title} className="integration-basic-summary-card">
      <div className="integration-basic-summary">
        <div className="integration-basic-summary__row">
          <Text type="secondary" className="integration-basic-summary__label">Send to</Text>
          <Text className="integration-basic-summary__url">
            {destination?.targetUrl ? `${destination.httpMethod || 'POST'} ${destination.targetUrl}` : <Text type="secondary">Needs a URL</Text>}
          </Text>
        </div>
        <div className="integration-basic-summary__row">
          <Text type="secondary" className="integration-basic-summary__label">Message</Text>
          <Text>{message}</Text>
        </div>
      </div>
      {Array.isArray(destination?.stages) && destination.stages.length > 0 && (
        <div className="console-margin-top-3">
          <DeliveryStagesView stages={destination.stages} />
        </div>
      )}
    </ConfigSection>
  );
};

export interface IntegrationSectionsContentProps {
  form: any;
  tenant: any;
  eventTypes: any[];
  uiConfig: any;
  isMultiAction: boolean;
  isCreate: boolean;
  isEditMode: boolean;
  eventTypesLoading: boolean;
  scopeValue?: string;
  excludedOrgUnits?: any[];
  actionsCount: number;
  existingActionsCount: number;
  selectedEventTypeData: any;
  availableFields: any[];
  spacing: Record<string, string>;
  token: any;
  editorTheme: 'vs-dark' | 'light';
  colors: any;
  multiActionValidationErrors: string[];
  formatScriptForDisplay: (script?: string) => string;
  selectedAuthType?: string;
  deliveryModeValue?: 'IMMEDIATE' | 'DELAYED' | 'RECURRING' | 'WAIT_FOR_CONDITION' | 'WAIT_FOR_EVENT';
  samplePayload: string;
  schedulingScriptValidation: { status: 'idle' | 'success' | 'error'; message?: string };
  isValidatingScript: boolean;
  onValidateScript: () => void;
  onCopyExampleScript: (mode: 'DELAYED' | 'RECURRING') => void;
  onValidationClose: () => void;
  selectedEventType?: string;
  scriptValue: string;
  /** The transformation editor, shown in the Transformation tab while editing. */
  transformationEditor: React.ReactNode;
  isReadOnly?: boolean;
  isLoading?: boolean;
  integrationId?: string;
  /** Open another tab of the page by its key (the workflow canvas links its fixed steps to theirs). */
  onOpenTab?: (key: string) => void;
  onSave?: () => void;
  onCancel?: () => void;
  isSaving?: boolean;
  isActiveValue?: boolean;
  hasPersistedFollowUpConfig?: boolean;
  responseTransformEnabled?: boolean;
  responseTransformScript?: string;
  onResponseTransformEnabledChange?: (enabled: boolean) => void;
  onResponseTransformScriptChange?: (script: string) => void;
  onMultiActionChange?: (value: boolean) => void;
  onSingleTransformationChange?: (script: string, definition?: any) => void;
  mappingDefinition?: any;
  confirm: (options: any) => void;
  secretDraftNode?: ReactNode;
}

export const buildIntegrationSectionItems = ({
  form,
  tenant,
  eventTypes,
  uiConfig,
  isMultiAction,
  isCreate,
  isEditMode,
  eventTypesLoading,
  scopeValue,
  excludedOrgUnits,
  actionsCount,
  existingActionsCount,
  selectedEventTypeData,
  availableFields,
  spacing,
  token,
  editorTheme,
  colors,
  multiActionValidationErrors,
  formatScriptForDisplay,
  selectedAuthType,
  deliveryModeValue,
  samplePayload,
  schedulingScriptValidation,
  isValidatingScript,
  onValidateScript,
  onCopyExampleScript,
  onValidationClose,
  selectedEventType,
  scriptValue,
  transformationEditor,
  isReadOnly = false,
  isLoading = false,
  integrationId,
  onOpenTab,
  onSave,
  onCancel,
  isSaving = false,
  isActiveValue,
  hasPersistedFollowUpConfig = false,
  responseTransformEnabled = false,
  responseTransformScript = '',
  onResponseTransformEnabledChange,
  onResponseTransformScriptChange,
  onMultiActionChange,
  onSingleTransformationChange,
  mappingDefinition,
  confirm,
  secretDraftNode,
}: IntegrationSectionsContentProps): IntegrationSectionItem[] => {
  const wrapContent = (content: ReactNode) => (
    <fieldset
      className="integration-tab-content"
      disabled={isReadOnly}
      style={{ border: 'none', padding: 'var(--spacing-0)', margin: `${spacing[2]} 0 0` }}
    >
      {content}
    </fieldset>
  );

  // Read-only summaries — shown instead of the (disabled) edit form when
  // isReadOnly is true, so viewing an integration shows plain data instead
  // of interactive-looking-but-unresponsive controls.
  // getFieldsValue(true) is required here: the edit-mode Form.Items for
  // whichever tab is being summarized are never mounted in read-only mode,
  // and getFieldsValue() with no argument silently omits any field whose
  // Form.Item has never registered — same class of bug as Form.useWatch.
  const values = form.getFieldsValue(true);

  const renderBasicInfoSummary = () => (
    <ConfigSection
      icon={<GatewayIcon name="ApiOutlined" />}
      title="Summary"
      className="integration-basic-summary-card"
    >
      <div className="integration-basic-summary">
        <div className="integration-basic-summary__row">
          <Text type="secondary" className="integration-basic-summary__label">
            Name
          </Text>
          <Text strong>{values.name || <Text type="secondary">Not set</Text>}</Text>
        </div>
        <div className="integration-basic-summary__row">
          <Text type="secondary" className="integration-basic-summary__label">
            When this happens
          </Text>
          <Text strong>
            <code>{values.eventType || <Text type="secondary">Not set</Text>}</code>
          </Text>
        </div>
        <div className="integration-basic-summary__row">
          <Text type="secondary" className="integration-basic-summary__label">
            Sends to
          </Text>
          <Text strong className="integration-basic-summary__url">
            {Array.isArray(values.actions) && values.actions.length > 1
              ? `${values.actions.length} destinations`
              : values.targetUrl || values.actions?.[0]?.targetUrl || <Text type="secondary">Not set</Text>}
          </Text>
        </div>
        {!(Array.isArray(values.actions) && values.actions.length > 1) && (
          <div className="integration-basic-summary__row">
            <Text type="secondary" className="integration-basic-summary__label">
              Method
            </Text>
            <Text>{values.httpMethod || 'POST'}</Text>
          </div>
        )}
        {values.scope && (
          <div className="integration-basic-summary__row">
            <Text type="secondary" className="integration-basic-summary__label">
              Uses events from
            </Text>
            <Text>{values.scope === 'INCLUDE_CHILDREN' ? 'This organization and its branches' : 'This organization'}</Text>
          </div>
        )}
      </div>
    </ConfigSection>
  );

  const renderMultiActionSummary = () => (
    <ConfigSection icon={<GatewayIcon name="ThunderboltOutlined" />} title="Send to several places">
      <div className="console-flex-gap-2">
        <Text type="secondary" className="console-label-min-width">
          Actions Configured:
        </Text>
        <Text strong>
          {actionsCount} action{actionsCount !== 1 ? 's' : ''}
        </Text>
      </div>
    </ConfigSection>
  );

  const renderAuthSummary = () => (
    <ConfigSection icon={<GatewayIcon name="LockOutlined" />} title="Authentication">
      <div className="console-flex-gap-2">
        <Text type="secondary" className="console-label-min-width">
          Auth Type:
        </Text>
        <Text>{values.outgoingAuthType || 'NONE'}</Text>
      </div>
    </ConfigSection>
  );

  const renderDeliveryModeSummary = () => (
    <ConfigSection icon={<GatewayIcon name="ClockCircleOutlined" />} title="Delivery Mode">
      <Space direction="vertical" size="small" className="console-width-full">
        <div className="console-flex-gap-2">
          <Text type="secondary" className="console-label-min-width">
            Mode:
          </Text>
          <Text>{getDeliveryModeChipLabel(deliveryModeValue)}</Text>
        </div>
        {deliveryModeValue === 'DELAYED' && values.schedulingConfig?.script && (
          <div className="console-flex-gap-2">
            <Text type="secondary" className="console-label-min-width">
              Scheduling Script:
            </Text>
            <Text type="secondary">Configured</Text>
          </div>
        )}
        {deliveryModeValue === 'RECURRING' && values.schedulingConfig?.script && (
          <div className="console-flex-gap-2">
            <Text type="secondary" className="console-label-min-width">
              Recurring Script:
            </Text>
            <Text type="secondary">Configured</Text>
          </div>
        )}
      </Space>
    </ConfigSection>
  );

  const renderTransformationSummary = () => (
    <ConfigSection icon={<GatewayIcon name="CodeOutlined" />} title="Message">
      <Space direction="vertical" size="small" className="console-width-full">
        {!scriptValue && <Text type="secondary">No transformation: the event is sent as it is.</Text>}
        {scriptValue && mappingDefinition?.rows?.length ? (
          // A visual mapping reads as the fields it sends, not as the code generated from it.
          <Stack gap={1}>
            <Text type="secondary">
              {mappingDefinition.rows.length} field{mappingDefinition.rows.length === 1 ? '' : 's'} mapped
            </Text>
            {(mappingDefinition.rows as MappingRow[]).slice(0, 12).map((row: MappingRow, rowIndex: number) => (
              <Text key={`${row.output}-${rowIndex}`} code>
                {row.output} ← {row.source || JSON.stringify(row.fixed)}
                {row.helper && row.helper !== 'None' ? ` (${row.helper})` : ''}
              </Text>
            ))}
            {mappingDefinition.rows.length > 12 && (
              <Text type="secondary">and {mappingDefinition.rows.length - 12} more</Text>
            )}
          </Stack>
        ) : null}
        {scriptValue && !mappingDefinition?.rows?.length && (
          <Stack gap={1}>
            <Text type="secondary">Script ({scriptValue.split('\n').length} lines):</Text>
            <Editor
              height={Math.min(scriptValue.split('\n').length * 19 + 16, 400)}
              defaultLanguage="javascript"
              value={scriptValue}
              theme={editorTheme}
              options={{
                readOnly: true,
                minimap: { enabled: false },
                scrollBeyondLastLine: false,
                fontSize: editorFontSize('body'),
                lineNumbers: 'on',
                folding: true,
                wordWrap: 'off',
                scrollbar: { vertical: 'auto', horizontal: 'auto' },
                renderLineHighlight: 'none',
              }}
            />
          </Stack>
        )}
      </Space>
    </ConfigSection>
  );

  const runsOnSteps = form.getFieldValue('stageMigration')?.state === 'SWITCHED';
  const classicSteps = classicFromSteps(form.getFieldValue('stages'));

  const items: IntegrationSectionItem[] = [
    {
      key: 'configuration',
      label: 'Basic Info',
      disabled: false, // First tab always enabled
      children: wrapContent(
        isReadOnly ? (
          renderBasicInfoSummary()
        ) : (
          <ConfigurationPanelContent
            form={form}
            eventTypes={eventTypes}
            uiConfig={uiConfig}
            tenant={tenant}
            isMultiAction={isMultiAction}
            eventTypesLoading={eventTypesLoading}
            scopeValue={scopeValue}
            excludedOrgUnits={excludedOrgUnits}
            spacing={spacing}
            token={token}
            colors={colors}
            isLoading={isLoading}
          />
        )
      ),
    },
  ];

  // Each destination card holds its own steps: "First, get" above the send, the rest after the message.
  const stageContext = () => {
    const current = form.getFieldsValue(true);
    return { direction: current.direction || 'OUTBOUND', actions: current.actions || [], targetUrl: current.targetUrl };
  };
  const parsedSample = (() => {
    try {
      return samplePayload ? JSON.parse(samplePayload) : undefined;
    } catch {
      return undefined;
    }
  })();
  const destinationSteps = (index: number | null, hooks: StageHook[]) => {
    const target = deliveriesOf(form.getFieldsValue(true))[index ?? 0];
    if (!target) return null;
    return (
      <DestinationStages
        form={form}
        integrationId={integrationId}
        target={target}
        context={stageContext}
        samplePayload={parsedSample}
        hooks={hooks}
      />
    );
  };

  const destinations = isMultiAction && !isReadOnly ? (
    <MultiActionList
      form={form}
      isCreate={isCreate}
      isEditMode={isEditMode}
      isMultiAction={isMultiAction}
      actionsCount={actionsCount}
      existingActionsCount={existingActionsCount}
      uiConfig={uiConfig}
      selectedEventTypeData={selectedEventTypeData}
      availableFields={availableFields}
      spacing={spacing}
      token={token}
      colors={colors}
      multiActionValidationErrors={multiActionValidationErrors}
      formatScriptForDisplay={formatScriptForDisplay}
      renderSteps={(index, hooks) => destinationSteps(index, hooks)}
      samplePayload={parsedSample}
    />
  ) : !isReadOnly ? (
    <ConfigSection icon={<GatewayIcon name="ApiOutlined" />} title="Destination 1">
      <Space direction="vertical" size="middle" className="console-width-full">
        {destinationSteps(null, ['before_send'])}
        <Text strong>Send to</Text>
        <Form.Item name="targetUrl" label="URL" rules={[{ required: true, message: 'Target URL is required' }]}>
          <Input placeholder="https://service.example/api" />
        </Form.Item>
        <Form.Item name="httpMethod" label="Method" initialValue="POST">
          <Select options={uiConfig?.httpMethods || [{ value: 'POST', label: 'POST' }]} />
        </Form.Item>
        <AuthenticationPanelContent
          form={form}
          uiConfig={uiConfig}
          selectedAuthType={selectedAuthType}
          isMultiAction={false}
          spacing={spacing}
          colors={colors}
          currentEventType={selectedEventType}
        />
        {secretDraftNode}
        <Text strong>Message</Text>
        {transformationEditor}
        {destinationSteps(null, ['after_response', 'after_delivery', 'on_failure'])}
        <Button
          type="primary"
          onClick={() => {
            const converted = singleToDestinations({
              ...form.getFieldsValue(true),
              transformation: {
                mode: 'SCRIPT',
                script: scriptValue.trim() ? scriptValue : 'return payload;',
                ...(mappingDefinition ? { mappingDefinition } : {}),
              },
            });
            // "Add another destination" means a second card appears right away.
            form.setFieldsValue({
              ...converted,
              actions: [
                ...converted.actions,
                { kind: 'HTTP', name: '', httpMethod: 'POST', transformationMode: 'SCRIPT', transformation: { script: 'return payload;' } },
              ],
            });
            onMultiActionChange?.(true);
          }}
        >
          Add another destination
        </Button>
      </Space>
    </ConfigSection>
  ) : !isMultiAction ? (
    <ReadOnlyDestinationCard title="Destination 1" destination={values} />
  ) : null;

  items.push(
    {
      key: 'authentication',
      label: 'Authentication',
      disabled: !isMultiAction, // Single delivery authentication is edited on its destination card.
      children: wrapContent(
        isReadOnly ? (
          renderAuthSummary()
        ) : (
          <>
            <AuthenticationPanelContent
              form={form}
              uiConfig={uiConfig}
              selectedAuthType={selectedAuthType}
              isMultiAction={isMultiAction}
              spacing={spacing}
              colors={colors}
              isLoading={isLoading}
              currentEventType={selectedEventType}
            />
            {!isMultiAction ? secretDraftNode : null}
          </>
        )
      ),
    },
    {
      key: 'timingFollowUp',
      label: 'Timing & Follow-up',
      disabled: false, // Requires Basic Info to be complete
      children: wrapContent(
        isReadOnly ? (
          renderDeliveryModeSummary()
        ) : (
          <Space direction="vertical" size="middle" className="console-width-full">
            <DeliveryTimingSection
              deliveryModeValue={deliveryModeValue}
              uiConfig={uiConfig}
              schedulingScriptValidation={schedulingScriptValidation}
              isValidatingScript={isValidatingScript}
              onValidateScript={onValidateScript}
              onCopyExampleScript={onCopyExampleScript}
              onValidationClose={onValidationClose}
              spacing={spacing}
              token={token}
              colors={colors}
              form={form}
              currentEventType={selectedEventType}
              isLoading={isLoading}
              integrationId={integrationId}
            />
            <LifecyclePanelContent
              form={form}
              eventTypes={eventTypes}
              hasPersistedConfig={hasPersistedFollowUpConfig}
              deliveryModeValue={deliveryModeValue}
              spacing={spacing}
              token={token}
              colors={colors}
              isLoading={isLoading}
              isReadOnly={isReadOnly}
            />
          </Space>
        )
      ),
    },
    {
      key: 'reliability',
      label: 'Reliability',
      disabled: false,
      children: wrapContent(
        isReadOnly ? (
          <DeliveryReliabilitySummary uiConfig={uiConfig} spacing={spacing} form={form} />
        ) : (
          <DeliveryReliabilitySection uiConfig={uiConfig} spacing={spacing} form={form} isLoading={isLoading} />
        )
      ),
    }
  );

  // The stages around each delivery (checks before sending, response checks,
  // scheduled follow-ups, failure handling), each named by the user: the
  // integration's own, or each action's.
  const stageCount = stageCountOf(form.getFieldsValue(true));
  items.push({
    key: 'whatHappens',
    label: 'What happens',
    disabled: false,
    children: null, // filled in once every section's content exists (below)
  });

  if (!isMultiAction) {
    items.push({
      key: 'transformation',
      label: 'Transformation',
      disabled: true, // Message mapping is edited on the destination card.
      children: wrapContent(
        isReadOnly ? (
          renderTransformationSummary()
        ) : (
          <TransformationPanelContent
            isCreate={isCreate}
            isEditMode={isEditMode}
            selectedEventType={selectedEventType}
            scriptValue={scriptValue}
            spacing={spacing}
            token={token}
            colors={colors}
            editor={transformationEditor}
            formatScriptForDisplay={formatScriptForDisplay}
            isLoading={isLoading}
          />
        )
      ),
    });

    items.push({
      key: 'responseTransform',
      label: 'Response Transform',
      disabled: false,
      children: wrapContent(
        <Space direction="vertical" size="middle" className="console-width-full">
          <InlineHint>
            Inspect or normalize the response with JavaScript. Call <code>skip(reason)</code> for a business failure;
            return a value or <code>undefined</code> to accept it.
          </InlineHint>

          <div className="console-flex-between-center">
            <Text strong>Enable Response Transformation</Text>
            {isReadOnly ? (
              <Text type="secondary">{responseTransformEnabled ? 'Enabled' : 'Disabled'}</Text>
            ) : (
              <Switch
                checked={responseTransformEnabled}
                onChange={onResponseTransformEnabledChange}
                size="small"
                aria-label="Enable response transformation"
              />
            )}
          </div>

          {responseTransformEnabled ? (
            <Space direction="vertical" size="small" className="console-width-full">
              <Text type="secondary" className="console-type-caption">
                Function signature: <code>{'async function transform(responseBody, context) { ... }'}</code>
              </Text>
              <Editor
                height="320px"
                language="javascript"
                theme={editorTheme}
                value={responseTransformScript}
                onChange={(value) => onResponseTransformScriptChange?.(value || '')}
                options={{
                  minimap: { enabled: false },
                  fontSize: editorFontSize('control'),
                  lineNumbers: 'on',
                  scrollBeyondLastLine: false,
                  readOnly: isReadOnly,
                }}
              />
            </Space>
          ) : (
            <InlineHint>Without a response check, any HTTP 2xx response is treated as successful.</InlineHint>
          )}
        </Space>
      ),
    });

    // After a send is accepted, a script asks the provider what became of it (delivered, read, failed...).
    items.push({
      key: 'deliveryFollowUp',
      label: 'Delivery follow-up',
      disabled: false,
      children: wrapContent(
        isReadOnly ? (
          <DeliveryFollowUpView form={form} />
        ) : (
          <>
            {runsOnSteps && !classicSteps.followUp.exists && (
              <InlineHint tone="warning">
                Turn on follow-up and save to create its step. If its script is blank, the provider template is used.
              </InlineHint>
            )}
            <DeliveryFollowUpSection form={form} integrationId={integrationId} />
          </>
        )
      ),
    });
  }

  // Add Review tab for create/edit mode
  if ((isCreate || isEditMode) && onSave && onCancel) {
    items.push({
      key: 'review',
      label: 'Review & Submit',
      disabled: false, // Requires Basic Info to be complete
      children: wrapContent(
        <Space direction="vertical" size="middle" className="console-width-full">
          {renderBasicInfoSummary()}

          {isMultiAction && (
            <>
              <Divider className="console-margin-none" />
              {renderMultiActionSummary()}
            </>
          )}

          <Divider className="console-margin-none" />
          {renderAuthSummary()}

          <Divider className="console-margin-none" />
          {renderDeliveryModeSummary()}

          {!isMultiAction && (
            <>
              <Divider className="console-margin-none" />
              {renderTransformationSummary()}
            </>
          )}
        </Space>
      ),
    });
  }

  // The Delivery tab's diagram edits the fixed steps (the event, the transformation, the send, the retries)
  // in place, with the very sections the other tabs show: no leaving the diagram and finding the way back.
  const sectionOf = (key: string) => items.find((item) => item.key === key)?.children;
  const section = (key: string, title: string) => ({ key, title, node: sectionOf(key) });
  const stepEditors: StepEditors = {
    trigger: [section('configuration', 'Event and target')],
    transform: isMultiAction ? [section('whatHappens', 'Destinations')] : [section('transformation', 'Message')],
    send: [
      section('configuration', 'Target'),
      section('authentication', 'Authentication'),
      section('timingFollowUp', 'Timing and follow-up'),
    ],
    retry: [section('reliability', 'Retries and limits')],
  };
  const current = form.getFieldsValue(true);
  const visible = visibleDeliveryTabs({
    layout: 'steps' as DeliveryLayout,
    isMultiAction,
    stageCount,
    migrationState: current.stageMigration?.state,
    responseCheckOn: responseTransformEnabled,
    followUpOn: current.deliveryFollowUp?.enabled === true,
  });
  // The steps come right after what triggers them: the document reads
  // name → when → steps, and everything else is a detail of one of those.
  const SECTION_ORDER = [
    'configuration',
    'whatHappens',
    'authentication',
    'timingFollowUp',
    'reliability',
    'transformation',
    'responseTransform',
    'deliveryFollowUp',
    'review',
  ];
  const shown = items
    .filter(
      (item) =>
        (item.key !== 'whatHappens' || visible.steps || isMultiAction) &&
        (item.key !== 'responseTransform' || visible.responseTransform) &&
        (item.key !== 'deliveryFollowUp' || visible.followUp)
    )
    .sort((a, b) => SECTION_ORDER.indexOf(a.key) - SECTION_ORDER.indexOf(b.key));
  return shown.map((item) =>
    item.key === 'whatHappens'
      ? {
          ...item,
          // Not inside the page's disabled fieldset: the tab handles read-only itself, and a
          // disabled fieldset would make the diagram's buttons unclickable.
          children: (
            <div className="integration-tab-content console-margin-top-2">
              {visible.stepsShownAnyway && (
                <InlineHint>
                  Response checks and follow-up are steps here and in the classic tabs; both views edit the same
                  settings.
                </InlineHint>
              )}
              <Space direction="vertical" size="large" className="console-width-full">
                <DeliveryTab
                  form={form}
                  integrationId={integrationId}
                  samplePayload={samplePayload}
                  readOnly={isReadOnly}
                  stepsOnCards
                  targets={deliveriesOf(form.getFieldsValue(true))}
                  onOpenTab={onOpenTab}
                  stepEditors={stepEditors}
                  context={() => {
                    const current = form.getFieldsValue(true);
                    return {
                      direction: current.direction || 'OUTBOUND',
                      actions: current.actions || [],
                      targetUrl: current.targetUrl,
                    };
                  }}
                />
                {destinations}
                {isMultiAction && !isReadOnly && (
                  // The pause belongs to this integration, so it is set here, not in organization settings.
                  <Form.Item
                    name="actionDelayMs"
                    label="Wait between destinations"
                    tooltip="Some services need a moment before the next call. Leave empty to send to each destination right after the previous one."
                    getValueProps={(ms) => ({ value: typeof ms === 'number' ? ms / 1000 : undefined })}
                    normalize={(seconds) => (seconds === null || seconds === undefined || seconds === '' ? null : Math.round(Number(seconds) * 1000))}
                  >
                    <InputNumber min={0} max={60} step={1} addonAfter="seconds" placeholder="No wait" />
                  </Form.Item>
                )}
                {isMultiAction && !isReadOnly && (
                  <Button
                    danger
                    onClick={() => confirm({
                      title: 'Keep only the first destination?',
                      content: 'The other destinations will be removed.',
                      okText: 'Keep first destination',
                      okButtonProps: { danger: true },
                      cancelText: 'Cancel',
                      onOk: () => {
                        const current = form.getFieldsValue(true);
                        const firstTransformation = current.actions?.[0]?.transformation;
                        form.setFieldsValue(destinationToSingle(current));
                        onSingleTransformationChange?.(
                          firstTransformation?.script || '',
                          firstTransformation?.mappingDefinition
                        );
                        onMultiActionChange?.(false);
                      },
                    })}
                  >
                    Keep one destination
                  </Button>
                )}
                {isReadOnly && isMultiAction && (
                  <Space direction="vertical" size="middle" className="console-width-full">
                    {(values.actions || []).map((destination: any, index: number) => (
                      <ReadOnlyDestinationCard
                        key={`${destination.name || index}`}
                        title={`${index + 1}. ${destination.name || `Destination ${index + 1}`}`}
                        destination={destination}
                      />
                    ))}
                  </Space>
                )}
              </Space>
            </div>
          ),
        }
      : item
  );
};
