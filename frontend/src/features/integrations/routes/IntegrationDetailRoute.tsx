import { sendLiveTestTo } from '../../testing/testLabels';
import { authConfigToSave } from '../../../utils/auth-config';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Typography } from '@/components/common/LegacyTypography';
import { useParams, useLocation } from 'react-router-dom';
import { useNavigateWithParams } from '../../../utils/navigation';
import { App, Form, Space, Collapse } from '@/components/common/controls';
import { InlineNotice as Notice } from '../../../components/common';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banner } from '@astryxdesign/core/Banner';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import {
  createIntegration,
  enableIntegration,
  rotateIntegrationSecret,
  removeIntegrationSecret,
  getIntegrationCredentials,
  getIntegrationHealth,
  probeIntegrationCredential,
  getLogs,
  getLogById,
  type IntegrationDraftReview,
} from '../../../services/api';
import { fillMaskedValues, hasMaskedValues } from '../../../utils/credentials';
import { DeliveryTab } from '../../stages/components/delivery-tab/DeliveryTab';
import { deliveriesOf } from '../../stages/deliveryTargets';
import type {} from '../../../mocks/types';
import { IntegrationSigningSection } from '../components/IntegrationSigningSection';
import { useDesignTokens, cssVar } from '../../../design-system/utils';
import { useThemeMode } from '../../../app/theme-provider';
import { useTenant } from '../../../app/tenant-context';
import { useAuth } from '../../../app/auth-context';
import { useIntegrationForm } from '../hooks';
import { FormAlerts } from '../components/common';
import { RevealCredentialsContext } from './integrationDetail/components/RevealSavedValues';
import { defaultScript } from './integrationDetail/utils/constants';
import { formatScriptForDisplay } from './integrationDetail/utils/formatting';
import { useAvailableFields } from './integrationDetail/hooks/useAvailableFields';
import { useIntegrationDraft } from './integrationDetail/hooks/useIntegrationDraft';
import { useIntegrationKeyboardShortcuts } from './integrationDetail/hooks/useIntegrationKeyboardShortcuts';
import { useIntegrationQueries } from './integrationDetail/hooks/useIntegrationQueries';
import { useMultiActionValidation } from './integrationDetail/hooks/useMultiActionValidation';
import { useAutoExpandSections } from './integrationDetail/hooks/useAutoExpandSections';
import { useSamplePayload } from './integrationDetail/hooks/useSamplePayload';
import { useIntegrationTest } from './integrationDetail/hooks/useIntegrationTest';
import { FEATURES, OPERATIONS, hasFeatureAccess } from '../../../utils/permissions';
import { useIntegrationImportExport } from './integrationDetail/hooks/useIntegrationImportExport';
import { IntegrationPageHeader } from './integrationDetail/components/IntegrationPageHeader';
import { IntegrationHealthSummary } from './integrationDetail/components/IntegrationHealthSummary';
import { IntegrationDraftBanner } from './integrationDetail/components/IntegrationDraftBanner';
import { PublishReviewDrawer } from './integrationDetail/components/PublishReviewDrawer';
import {
  SaveChangeDialog,
  extractFailureDetails,
  isLabelOnlyChange,
  type SaveFlowOutcome,
  type SaveFlowProgress,
} from './integrationDetail/components/SaveChangeDialog';
import { focusFirstFieldInPanel } from './integrationDetail/utils/focusFirstField';
import { SecretDraftActions } from './integrationDetail/components/SecretDraftActions';
import { EditorStepList } from '../../editors/EditorStepList';
import { buildOutboundSteps } from '../../editors/editorModels';
import { detectUnconvertibleFields } from '../../flowBuilder/state/roundTripGuard';
import { applyServerDraftToIntegration, extractDraftChanges } from './integrationDetail/utils/draftDelta';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { IntegrationContextRail } from '../components/IntegrationContextRail';
import { StatePanel } from '../../../components/common/StatePanel';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { IntegrationHistoryButton } from '../../integration-history';
import { buildIntegrationSectionItems } from './integrationDetail/components/IntegrationSectionsContent';
import { IntegrationFormContainer } from './integrationDetail/components/IntegrationFormContainer';
import { useUnsavedChangesWarning } from '../../../hooks/useUnsavedChangesWarning';
import { IntegrationFormBody } from './integrationDetail/components/IntegrationFormBody';
import { buildFollowUpStep } from '../../../services/stages-api';
import { getAuthUser } from '../../../utils/auth-storage';
import { isFeatureEnabled } from '../../../utils/featureFlags';
import { ActionsToStepsPreview } from './integrationDetail/components/ActionsToStepsPreview';
import { applyClassicToSteps, classicFromSteps } from './integrationDetail/utils/classicSteps';
import type { ClassicSteps } from './integrationDetail/utils/classicSteps';
import type { DeliveryLayout } from './integrationDetail/utils/deliveryLayout';
import { TransformationDesigner } from './integrationDetail/components/TransformationDesigner';
import { buildPreviewContext } from './integrationDetail/utils/previewContext';
import { createTagTone } from './integrationDetail/utils/styles';
import { useSchedulingScripts } from './integrationDetail/hooks/useSchedulingScripts';
import { validateScheduling } from './integrationDetail/utils/validateScheduling';
import { getFormInitialValues } from './integrationDetail/utils/formDefaults';
import { getSectionCompletion } from './integrationDetail/utils/sectionCompletion';
import { buildIntegrationSavePayload } from './integrationDetail/utils/savePayload';
import { buildSubjectExtractionFromForm, subjectExtractionToFormFields } from './integrationDetail/utils/lifecycle';
import { buildConditionConfigFromForm, conditionConfigToFormFields } from './integrationDetail/utils/condition';
import {
  normalizeLifecycleRulesForForm,
  normalizeLifecycleRulesForSave,
} from './integrationDetail/utils/followUpRules';
import { CreateChoices } from './newIntegration/CreateChoices';
import { EasyCreateRoute } from './EasyCreateRoute';
import type { MappingDefinition } from '../components/visual-mapper';

export const IntegrationDetailRoute = () => {
  const { id } = useParams();
  const params = new URLSearchParams(useLocation().search);
  const navigate = useNavigateWithParams();
  const guided = params.get('guided') === '1' || params.has('example') || params.has('template') || params.has('draftId');
  const picker = params.get('start') === 'template' || params.get('start') === 'duplicate';
  if ((!id || id === 'new') && params.get('fullForm') !== '1' && (guided || picker)) {
    return <EasyCreateRoute onOpenFullForm={() => navigate('/integrations/new?fullForm=1')} />;
  }
  return <IntegrationDetailForm key={id} />;
};

const IntegrationDetailForm = () => {
  const { spacing, token } = useDesignTokens();
  const { mode } = useThemeMode();
  const colors = cssVar.legacy;
  const { user } = useAuth();
  const isPortalSession = !!(user as any)?.isPortalSession || user?.role === 'VIEWER';
  const { tenant } = useTenant();
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigateWithParams();
  const queryClient = useQueryClient();
  const createParams = new URLSearchParams(location.search);
  const [maskedCreate, setMaskedCreate] = useState(false);
  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState('');
  const isCreate = !id || id === 'new';
  const [form] = Form.useForm();
  // The script is the transformation; empty means the event is sent as it is.
  const [scriptValue, setScriptValue] = useState('');
  const [mappingDefinition, setMappingDefinition] = useState<MappingDefinition | null>(null);
  const editorBaseline = useRef({ script: '', mapping: null as MappingDefinition | null, responseScript: '', responseEnabled: false });
  // For an integration that runs on steps: what the classic tabs showed when it loaded, to write back only what changes.
  const classicOnLoad = useRef<ClassicSteps | null>(null);
  const [responseTransformEnabled, setResponseTransformEnabled] = useState(false);
  const [responseTransformScript, setResponseTransformScript] = useState(`// Inspect the remote API's response body.
// Call skip(reason) when the reply says the request was rejected.
// The delivery is marked failed with that reason and is not resent automatically.
// Return undefined (or any value) to let the delivery succeed.
//
// Example — Example Diagnostics-style { statusCode: "0" } success envelope:
// if (responseBody?.statusCode !== '0') {
//   return skip(responseBody?.message || 'Remote API returned failure');
// }
`);
  const { message: messageApi, modal } = App.useApp();

  // Watch form fields to trigger re-render and unlock tabs dynamically
  const formName = Form.useWatch('name', form);
  const formEventType = Form.useWatch('eventType', form);
  const formTargetUrl = Form.useWatch('targetUrl', form);

  // Use custom integration form hook for all form state and watches
  const formState = useIntegrationForm(form);

  const [schedulingScriptValidation, setSchedulingScriptValidation] = useState<{
    status: 'idle' | 'success' | 'error';
    message?: string;
  }>({ status: 'idle' });
  const [isValidatingScript, setIsValidatingScript] = useState(false);
  const [multiActionValidationErrors, setMultiActionValidationErrors] = useState<string[]>([]);

  // Track saving state (prevent double-submission)
  const [isSaving, setIsSaving] = useState(false);

  // View/Edit mode state (professional enterprise pattern)
  const [isEditMode, setIsEditMode] = useState(isCreate); // Create mode = always editable, Edit mode = start in view

  // View switch: Form (default) | Steps | Diagram (#82 item 4)
  const [detailView, setDetailView] = useState<'form' | 'steps' | 'diagram'>('form');

  // Pending save delta for SaveChangeDialog (#82 item 6)
  const [pendingSaveDelta, setPendingSaveDelta] = useState<ReturnType<typeof extractDraftChanges> | null>(null);
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);

  // Active tab state
  const [activePanels, setActivePanels] = useState<string[]>(['configuration']);

  // Reset component state when navigating between different integrations or create/edit modes
  useEffect(() => {
    // Reset all state when id changes (e.g., from /integrations/123 to /integrations/new)
    const currentIsCreate = !id || id === 'new';
    setIsEditMode(currentIsCreate);
    setDetailView('form');
    setSaveDialogOpen(false);
    setPendingSaveDelta(null);

    // Reset form and state
    form.resetFields();
    setScriptValue('');
    setMappingDefinition(null);
    setActivePanels(['configuration']);
    setMultiActionMode(false);
    setSchedulingScriptValidation({ status: 'idle' });
    setIsValidatingScript(false);
    setMultiActionValidationErrors([]);
    setSampleInput('');
    setSampleOutput('Awaiting preview…');
    setResponseTransformEnabled(false);
    editorBaseline.current = { script: '', mapping: null, responseScript: '', responseEnabled: false };
  }, [id]);

  const [sampleInput, setSampleInput] = useState<string>('');
  const [sampleOutput, setSampleOutput] = useState<string>('Awaiting preview…');
  const [isSigningModalOpen, setIsSigningModalOpen] = useState(false);
  const [multiActionMode, setMultiActionMode] = useState(false);

  const hasUnsavedChanges = () => form.isFieldsTouched() || scriptValue !== editorBaseline.current.script ||
    JSON.stringify(mappingDefinition) !== JSON.stringify(editorBaseline.current.mapping) ||
    responseTransformEnabled !== editorBaseline.current.responseEnabled ||
    responseTransformScript !== editorBaseline.current.responseScript;


  const {
    existingIntegration,
    integrationLoading,
    integrationLoadFailed,
    refetchIntegration,
    allIntegrations,
    eventTypes,
    eventTypesLoading,
    uiConfig,
    eventOptions,
    selectedEventTypeData,
  } = useIntegrationQueries(id, formState.selectedEventType);

  const {
    clearDraft,
    draftState,
    publishConflict,
    setPublishConflict,
    saveDraftMutation,
    simulateDraftMutation,
    publishDraftMutation,
    rebaseDraftMutation,
    discardDraftMutation,
    fetchReview,
  } = useIntegrationDraft({
    integrationId: id,
    isCreate,
    existingIntegration,
    form,
    messageApi,
  });

  const [clearedSecrets, setClearedSecrets] = useState<string[]>([]);
  const [revertedSecrets, setRevertedSecrets] = useState<string[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewData, setReviewData] = useState<IntegrationDraftReview | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState(false);

  const effectiveIntegration = useMemo(
    () => applyServerDraftToIntegration(existingIntegration, draftState?.draft) as typeof existingIntegration,
    [existingIntegration, draftState?.draft]
  );

  useEffect(() => {
    setClearedSecrets(draftState?.draft?.clearedSecrets || []);
    setRevertedSecrets([]);
  }, [draftState?.draft?.id, draftState?.draft?.version]);

  const hasConfiguredSample = Boolean(sampleInput.trim() || selectedEventTypeData?.samplePayload);
  const { data: recentEventSample } = useQuery({
    queryKey: ['integration-stage-sample', id],
    queryFn: async () => {
      if (!id) return null;
      const recent = await getLogs({ integrationId: id, page: 1, limit: 1, groupBy: 'log' });
      const logId = recent.data[0]?.id;
      if (!logId) return null;
      const log = await getLogById(logId);
      return log?.originalPayload ?? null;
    },
    enabled: Boolean(id && id !== 'new' && !hasConfiguredSample),
    staleTime: 30_000,
  });

  // Compute isActive value with fallback (form value takes precedence, then DB value, then default to true)
  const isActiveValue =
    formState.isActiveWatchValue !== undefined ? formState.isActiveWatchValue : (existingIntegration?.isActive ?? true);
  const isDetailLoading = !isCreate && integrationLoading && !existingIntegration;
  const transformationHasContent = scriptValue.trim().length > 0;

  // Determine if this is a multi-action integration
  const hasActions = Array.isArray(formState.actions) && formState.actions.length > 0;
  const isMultiAction = multiActionMode;

  const { data: healthList, isSuccess: healthAvailable } = useQuery({
    queryKey: ['integration-health'],
    queryFn: getIntegrationHealth,
    enabled: Boolean(!isCreate && id && id !== 'new'),
    staleTime: 30_000,
  });
  const integrationHealth = useMemo(
    () => healthList?.find((h) => h.integrationId === id),
    [healthList, id]
  );

  // Delivery records link to a setting in the current form; switch to Form, enter Edit, select tab, focus first field (#82 item 7).
  useEffect(() => {
    if (!existingIntegration || isCreate) return;
    const tab = new URLSearchParams(location.search).get('tab');
    if (!tab) return;
    const tabMap: Record<string, string> = {
      configuration: 'configuration',
      authentication: 'authentication',
      timingFollowUp: 'timingFollowUp',
      reliability: 'reliability',
      transformation: 'transformation',
      responseTransform: 'responseTransform',
      whatHappens: 'configuration',
    };
    const targetTab = tabMap[tab];
    if (!targetTab) return;
    setDetailView('form');
    setActivePanels([targetTab]);
    focusFirstFieldInPanel(`integration-section-${targetTab}-panel`);
  }, [existingIntegration, isCreate, location.search]);


  // Available fields for transformation (dynamic based on selected event type)
  // Transform backend schema to UI format
  const { availableFields, availableFieldTree } = useAvailableFields(selectedEventTypeData);

  useSamplePayload({
    selectedEventType: formState.selectedEventType,
    selectedEventTypeData,
    setSampleInput,
  });

  // Dynamic form initial values based on server config
  const formInitialValues = useMemo(() => ({
    ...getFormInitialValues(uiConfig),
    ...(isCreate ? { isActive: false } : {}),
  }), [uiConfig, isCreate]);

  const tagTone = createTagTone(spacing);

  useEffect(() => {
    const loadedIntegration = effectiveIntegration || existingIntegration;
    if (!loadedIntegration) return;
    // Never overwrite unsaved in-progress form edits during background/realtime refetches.
    if (isEditMode && hasUnsavedChanges()) return;
    if (loadedIntegration) {
      setMultiActionMode(Boolean(loadedIntegration.actions && loadedIntegration.actions.length > 0));
      // Transform CUSTOM_HEADERS object format to array format for Form.List
      let outgoingAuthConfig = loadedIntegration.outgoingAuthConfig;
      if (
        loadedIntegration.outgoingAuthType === 'CUSTOM_HEADERS' &&
        loadedIntegration.outgoingAuthConfig?.headers
      ) {
        const headersObject = loadedIntegration.outgoingAuthConfig.headers;
        if (typeof headersObject === 'object' && !Array.isArray(headersObject)) {
          const headersArray = Object.entries(headersObject).map(([key, value]) => ({
            key,
            value,
          }));
          outgoingAuthConfig = { headers: headersArray };
        }
      }

      const normalizedTransformation = loadedIntegration.transformation
        ? {
            ...loadedIntegration.transformation,
            script: (loadedIntegration.transformation as any).script,
          }
        : loadedIntegration.transformation;

      const normalizedActions = loadedIntegration.actions?.map((action: any) => ({
        ...action,
        // Restore UI toggle + placeholdersJson from stored providerRef
        useProviderRef: !!(action.providerRef?.providerKey && action.providerRef?.operationKey),
        providerRef: action.providerRef
          ? {
              ...action.providerRef,
              placeholdersJson: action.providerRef.placeholders
                ? JSON.stringify(action.providerRef.placeholders, null, 2)
                : '',
            }
          : action.providerRef,
        transformation: action?.transformation
          ? {
              ...action.transformation,
              script: formatScriptForDisplay((action.transformation as any).script),
            }
          : action.transformation,
      }));

      const subjectExtractionFields = subjectExtractionToFormFields(loadedIntegration.subjectExtraction);
      const conditionFields = conditionConfigToFormFields(loadedIntegration.conditionConfig);
      // Prefer lifecycleRules; fall back to legacy cancelOnEvents so existing integrations display correctly
      const hasLifecycleRules = (loadedIntegration.lifecycleRules?.length ?? 0) > 0;
      const legacyCancelRules =
        !hasLifecycleRules && (loadedIntegration.cancelOnEvents?.length ?? 0) > 0
          ? [
              {
                eventTypes: loadedIntegration.cancelOnEvents as string[],
                action: 'CANCEL_PENDING' as const,
                matchKeys: [] as string[],
                ruleMode: 'SIMPLE' as const,
                script: '',
              },
            ]
          : [];
      const normalizedLifecycleRules = hasLifecycleRules
        ? normalizeLifecycleRulesForForm(loadedIntegration.lifecycleRules)
        : legacyCancelRules;

      const existingCustomHeaders = (loadedIntegration as any).customHeaders;
      const customHeadersJson =
        existingCustomHeaders && typeof existingCustomHeaders === 'object'
          ? JSON.stringify(existingCustomHeaders, null, 2)
          : existingCustomHeaders || undefined;

      form.setFieldsValue({
        ...loadedIntegration,
        ...subjectExtractionFields,
        ...conditionFields,
        lifecycleRules: normalizedLifecycleRules,
        outgoingAuthConfig,
        customHeaders: customHeadersJson,
        auth: {},
        transformationMode: loadedIntegration.transformationMode,
        transformation: normalizedTransformation,
        actions: normalizedActions,
      });
      setScriptValue((loadedIntegration.transformation as any)?.script ?? '');
      const savedMapping = (loadedIntegration.transformation as any)?.mappingDefinition;
      setMappingDefinition(savedMapping?.version === 1 && Array.isArray(savedMapping.rows) ? savedMapping : null);

      // Load response transformation
      const responseScript = (loadedIntegration as any).responseTransformation?.script;
      editorBaseline.current = {
        script: (loadedIntegration.transformation as any)?.script ?? '',
        mapping: savedMapping?.version === 1 && Array.isArray(savedMapping.rows) ? savedMapping : null,
        responseScript: responseScript?.trim() ? responseScript : '',
        responseEnabled: Boolean(responseScript?.trim()),
      };
      setResponseTransformScript(responseScript?.trim() ? responseScript : '');
      setResponseTransformEnabled(Boolean(responseScript?.trim()));

      // On steps already (old settings cleared): the classic tabs show and edit its steps.
      const onSteps =
        (loadedIntegration as any).stageMigration?.state === 'SWITCHED' &&
        !((loadedIntegration.actions?.length ?? 0) > 0);
      if (onSteps) {
        const classic = classicFromSteps((loadedIntegration as any).stages);
        classicOnLoad.current = classic;
        setResponseTransformEnabled(classic.response.on);
        setResponseTransformScript(classic.response.script || '');
        form.setFieldsValue({
          deliveryFollowUp: {
            enabled: classic.followUp.on,
            script: classic.followUp.script,
            checkAfterSeconds: classic.followUp.checkAfterSeconds,
          },
        });
      } else {
        classicOnLoad.current = null;
      }
    }
  }, [effectiveIntegration, existingIntegration, form, isEditMode]);

  useEffect(() => {
    if (hasActions) {
      setMultiActionMode(true);
    }
  }, [hasActions]);

  // Pre-fill eventType from URL query parameter when creating new integration
  useEffect(() => {
    if (isCreate && location.search) {
      const params = new URLSearchParams(location.search);
      const eventTypeParam = params.get('eventType');

      if (eventTypeParam) {
        form.setFieldsValue({
          eventType: eventTypeParam,
        });
      }
    }
  }, [isCreate, location.search, form]);

  // Auto-fill valid scheduling scripts when delivery mode changes
  useEffect(() => {
    const currentScript = form.getFieldValue(['schedulingConfig', 'script']);

    // Only set default if script is empty or undefined
    if ((formState.deliveryModeValue === 'DELAYED' || formState.deliveryModeValue === 'RECURRING') && !currentScript) {
      const defaultScript =
        formState.deliveryModeValue === 'DELAYED'
          ? `// Example: Send 24 hours before appointment
const appointmentTime = parseDate(event.appointmentDateTime);
const scheduledTime = subtractHours(appointmentTime, 24);
toTimestamp(scheduledTime);`
          : `// Example: Send every 6 hours, 3 times starting 1 hour from now
const firstTime = addHours(now(), 1);
({
  firstOccurrence: toTimestamp(firstTime),
  intervalMs: 6 * 60 * 60 * 1000,
  maxOccurrences: 3
});`;

      form.setFieldsValue({
        schedulingConfig: {
          ...form.getFieldValue('schedulingConfig'),
          script: defaultScript,
        },
      });
    }
  }, [formState.deliveryModeValue, form]);

  useMultiActionValidation({
    form,
    actions: formState.actions,
    setErrors: setMultiActionValidationErrors,
  });

  const { handleCopyExampleScript } = useSchedulingScripts(messageApi);

  const handleValidateSchedulingScript = async () => {
    await validateScheduling({
      script: form.getFieldValue(['schedulingConfig', 'script']),
      deliveryMode: form.getFieldValue('deliveryMode'),
      timezone: form.getFieldValue(['schedulingConfig', 'timezone']) || 'UTC',
      eventType: form.getFieldValue('eventType'),
      setSchedulingScriptValidation,
      setIsValidatingScript,
      messageApi,
    });
  };

  const handleSubmit = async (submittedValues: any) => {
    if (isCreate && isPortalSession) return;
    setIsSaving(true);
    try {
      // Tabs may preserve fields that are not currently mounted. Read the
      // complete store so a collapsed or unvisited section is still saved.
      // Actions always come from the store: fields of an action registered on
      // another tab (its stages, on the Delivery tab) would submit as partial actions.
      const store = form.getFieldsValue(true);
      const values = {
        ...store,
        ...submittedValues,
        actions: store.actions ?? submittedValues.actions,
        outgoingAuthConfig: authConfigToSave(
          (submittedValues.outgoingAuthType ?? store.outgoingAuthType) === (effectiveIntegration || existingIntegration)?.outgoingAuthType,
          store.outgoingAuthConfig,
          submittedValues.outgoingAuthConfig
        ),
      };
      const urlPattern = /^https?:\/\/.+/i;
      const isMultiActionSubmit = isMultiAction;
      const formActions = form.getFieldValue('actions');
      const resolvedActions =
        Array.isArray(values.actions) && values.actions.length > 0
          ? values.actions
          : Array.isArray(formActions)
            ? formActions
            : [];

      // Validate single-action integration
      if (!isMultiActionSubmit) {
        if (!values.targetUrl || !urlPattern.test(values.targetUrl)) {
          messageApi.error('Enter a valid HTTP/HTTPS target URL.');
          return;
        }
      }

      // Validate multi-action integration
      if (isMultiActionSubmit) {
        if (!resolvedActions || !Array.isArray(resolvedActions) || resolvedActions.length === 0) {
          messageApi.error('Add an extra action or choose to send to one place.');
          return;
        }
        // Check if all actions have required fields
        for (let i = 0; i < resolvedActions.length; i++) {
          const action = resolvedActions[i];

          // Validate action name
          if (!action.name || !action.name.trim()) {
            messageApi.error(`Action ${i + 1}: Name is required`);
            return;
          }

          const actionKind = action.kind || 'HTTP';
          if (actionKind === 'HL7_MLLP') {
            const host = String(action.hl7Config?.host || '').trim();
            const port = Number(action.hl7Config?.port);
            if (!host) {
              messageApi.error(`Action ${i + 1} (${action.name}): MLLP host is required`);
              return;
            }
            if (!Number.isInteger(port) || port < 1 || port > 65535) {
              messageApi.error(`Action ${i + 1} (${action.name}): MLLP port must be between 1 and 65535`);
              return;
            }
          } else if (action.useProviderRef) {
            // Provider template — validate required keys
            if (!action.providerRef?.providerKey?.trim()) {
              messageApi.error(
                `Action ${i + 1} (${action.name}): Provider key is required when using a provider template`
              );
              return;
            }
            if (!action.providerRef?.operationKey?.trim()) {
              messageApi.error(
                `Action ${i + 1} (${action.name}): Operation key is required when using a provider template`
              );
              return;
            }
            // Validate placeholdersJson if provided
            if (action.providerRef?.placeholdersJson?.trim()) {
              try {
                JSON.parse(action.providerRef.placeholdersJson);
              } catch {
                messageApi.error(`Action ${i + 1} (${action.name}): Placeholders must be valid JSON`);
                return;
              }
            }
          } else if (!action.targetUrl || !urlPattern.test(action.targetUrl)) {
            messageApi.error(`Action ${i + 1} (${action.name}): Valid target URL is required`);
            return;
          }

          // Validate transformation mode
          const actionMode = action.transformationMode || 'SCRIPT';

          if (actionMode === 'SCRIPT') {
            // Validate SCRIPT mode has script
            if (!action.transformation || !action.transformation.script || !action.transformation.script.trim()) {
              messageApi.error(`Action ${i + 1} (${action.name}): Transformation script is required`);
              return;
            }
          }
        }
      }

      if (values.timeoutMs < 500 || values.timeoutMs > 60000) {
        messageApi.error('Use a request timeout from 0.5 to 60 seconds.');
        return;
      }
      if (values.retryCount < 0 || values.retryCount > 10) {
        messageApi.error('Retry count must be between 0 and 10.');
        return;
      }
      try {
        // Transform CUSTOM_HEADERS array format to object format
        let outgoingAuthConfig = values.outgoingAuthConfig;
        if (values.outgoingAuthType === 'CUSTOM_HEADERS' && Array.isArray(values.outgoingAuthConfig?.headers)) {
          const headersObject: Record<string, string> = {};
          values.outgoingAuthConfig.headers.forEach((header: any) => {
            if (header.key && header.value) {
              headersObject[header.key] = header.value;
            }
          });
          outgoingAuthConfig = { headers: headersObject };
        }

        // Build the payload based on single-action or multi-action mode
        const subjectExtraction = buildSubjectExtractionFromForm(values);
        const lifecycleRules = normalizeLifecycleRulesForSave(values.lifecycleRules);
        const conditionConfig = buildConditionConfigFromForm(values);
        const hasFollowUpConfig =
          lifecycleRules.length > 0 ||
          Boolean(conditionConfig?.releaseRules?.length) ||
          Boolean(conditionConfig?.discardRules?.length);

        if (hasFollowUpConfig && (!values.resourceType || !String(values.resourceType).trim() || !subjectExtraction)) {
          messageApi.error(
            'Follow-up rules need a specific event schema. Select a concrete event type so matching can be prepared automatically.'
          );
          return;
        }

        const payload = buildIntegrationSavePayload({
          values,
          existingIntegration,
          outgoingAuthConfig,
          subjectExtraction,
          lifecycleRules,
          conditionConfig,
          transformationMode: transformationHasContent ? 'SCRIPT' : 'NONE',
        });

        const normalizedActions = (resolvedActions ?? []).map((action: any) => {
          const actionKind = action.kind || 'HTTP';
          if (actionKind === 'HL7_MLLP') {
            const tls = action.hl7Config?.tls || {};
            return {
              ...action,
              kind: 'HL7_MLLP',
              hl7Config: {
                ...(action.hl7Config || {}),
                host: String(action.hl7Config?.host || '').trim(),
                port: Number(action.hl7Config?.port),
                connectTimeoutMs: Number(action.hl7Config?.connectTimeoutMs || 5000),
                ackTimeoutMs: Number(action.hl7Config?.ackTimeoutMs || 15000),
                ackRequired: action.hl7Config?.ackRequired !== false,
                keepAlive: Boolean(action.hl7Config?.keepAlive),
                idleTimeoutMs: Number(action.hl7Config?.idleTimeoutMs || 60000),
                tls: {
                  ...tls,
                  enabled: Boolean(tls.enabled),
                  requestCert: Boolean(tls.requestCert),
                  rejectUnauthorized: tls.rejectUnauthorized !== false,
                },
              },
            };
          }
          // HTTP action — handle providerRef conversion
          if (action.useProviderRef && action.providerRef) {
            let placeholders: Record<string, string> = {};
            try {
              placeholders = action.providerRef.placeholdersJson?.trim()
                ? JSON.parse(action.providerRef.placeholdersJson)
                : {};
            } catch {
              /* already validated above — safe to ignore */
            }
            // eslint-disable-next-line @typescript-eslint/no-unused-vars
            const { useProviderRef: _upr, providerRef: _pref, ...actionRest } = action;
            return {
              ...actionRest,
              kind: 'HTTP',
              providerRef: {
                providerKey: action.providerRef.providerKey,
                operationKey: action.providerRef.operationKey,
                placeholders,
              },
            };
          }
          // Plain HTTP action — strip UI-only fields
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { useProviderRef: _upr2, ...plainAction } = action;
          return {
            ...plainAction,
            kind: 'HTTP',
          };
        });

        // Add fields based on mode
        // Parse customHeaders JSON string → object
        if (values.customHeaders) {
          try {
            (payload as any).customHeaders = JSON.parse(values.customHeaders);
          } catch {
            // invalid JSON — form validator already caught this, skip
          }
        } else {
          (payload as any).customHeaders = {};
        }

        if (isMultiActionSubmit) {
          // Multi-action integration: include actions array
          payload.actions = normalizedActions;
          // targetUrl is optional for multi-action but backend might still expect it
          payload.targetUrl =
            normalizedActions.find((action: any) => action.kind !== 'HL7_MLLP')?.targetUrl || 'https://placeholder.com';
        } else {
          // Single-action integration: include targetUrl and transformation
          payload.targetUrl = values.targetUrl;
          payload.transformation = {
            mode: transformationHasContent ? 'SCRIPT' : 'NONE',
            script: scriptValue,
            ...(mappingDefinition ? { mappingDefinition } : {}),
          };
          (payload as any).responseTransformation = {
            mode: 'SCRIPT',
            script: responseTransformEnabled ? responseTransformScript : '',
          };
          if (classicOnLoad.current) {
            // The classic tabs edited its steps: write what changed into them, and keep the old settings switched
            // off (a follow-up or response check on both paths would run twice).
            // The whole form store, not `values`: a tab that was never opened has no registered fields.
            const loaded = classicOnLoad.current;
            const followUp = form.getFieldValue('deliveryFollowUp');
            // Switched on with no step yet: the server builds it (the provider's script and schedule, the hosts it may call).
            const newFollowUp =
              !loaded.followUp.exists && followUp?.enabled === true
                ? await buildFollowUpStep({
                    integrationId: existingIntegration?.id,
                    integration: { targetUrl: values.targetUrl },
                    script: followUp.script || '',
                    checkAfterSeconds: followUp.checkAfterSeconds,
                  })
                : undefined;
            payload.stages = applyClassicToSteps(
              (form.getFieldValue('stages') || []) as any[],
              {
                response: { exists: true, on: responseTransformEnabled, script: responseTransformScript },
                followUp: followUp
                  ? {
                      exists: true,
                      on: followUp.enabled === true,
                      script: followUp.script || '',
                      checkAfterSeconds: followUp.checkAfterSeconds,
                    }
                  : loaded.followUp,
              },
              loaded,
              newFollowUp
            );
            (payload as any).deliveryFollowUp = { enabled: false, script: '' };
            (payload as any).responseTransformation = { mode: 'SCRIPT', script: '' };
          }
        }

        if (isCreate) {
          const masked = hasMaskedValues(payload);
          setMaskedCreate(masked);
          if (masked) return;
          const created = await createIntegration({ ...payload, isActive: false });
          const createdId = created.id || (created as { _id?: string })._id;
          clearDraft(); // clears the legacy draft key left by older builds
          messageApi.success('Integration created');
          queryClient.invalidateQueries({ queryKey: ['integrations'] });
          navigate(createdId ? `/integrations/${encodeURIComponent(createdId)}?created=1` : '/integrations');
        } else if (existingIntegration) {
          const delta = extractDraftChanges(existingIntegration as Record<string, any>, payload as Record<string, any>, {
            clearedSecrets,
            revertedSecrets,
            keepReplacedSecrets: draftState?.draft?.replacedSecrets || [],
          });

          // Label-only changes publish at once — no dialog, no test needed (#82 item 6).
          if (isLabelOnlyChange(delta)) {
            const draftRes = await saveDraftMutation.mutateAsync({
              ...delta,
              replacePatch: true,
              expectedDraftVersion: draftState?.draft?.version ?? 0,
              expectedBaseRevision: draftState?.liveRevision,
              expectedBaseUpdatedAt: existingIntegration.updatedAt,
            });
            if (draftRes.conflict) {
              setReviewOpen(true);
              return;
            }
            const pubRes = await publishDraftMutation.mutateAsync({
              expectedRevision: draftState?.liveRevision,
              expectedUpdatedAt: existingIntegration.updatedAt,
              expectedDraftVersion: draftRes.draft.version,
            });
            if (pubRes.conflict) {
              setReviewOpen(true);
              return;
            }
            messageApi.success(`Saved (v${pubRes.revision})`);
            setIsEditMode(false);
            setClearedSecrets([]);
            setRevertedSecrets([]);
            return;
          }

          // Behaviour changes open one short confirmation dialog (#82 item 6).
          setPendingSaveDelta(delta);
          setSaveDialogOpen(true);
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Failed to save integration';
        messageApi.error(errorMessage);
      }
    } catch (validationError) {
      // Validation errors (early returns) will hit this catch
      // Error message already shown by validation logic
    } finally {
      setIsSaving(false);
    }
  };

  const { handleTest } = useIntegrationTest({
    existingIntegration,
    messageApi,
    confirm: (options) => modal.confirm(options),
  });

  // View/Edit mode handlers — turns the same tabs into fields in place (#82 item 1).
  const handleEnterEditMode = () => {
    setDetailView('form');
    setIsEditMode(true);
  };

  const jumpToTabAndFocus = (tabKey: string) => {
    setDetailView('form');
    setActivePanels([tabKey]);
    setIsEditMode(true);
    focusFirstFieldInPanel(`integration-section-${tabKey}-panel`);
  };

  // A long form that silently loses everything on refresh is the most
  // expensive failure this screen has. Cancel already confirms; this covers
  // closing or reloading the tab. Asked of the form at unload time rather than
  // tracked in state — see the hook for why a flag latches on here.
  useUnsavedChangesWarning(() => isEditMode && hasUnsavedChanges());

  const handleCancelEdit = () => {
    if (hasUnsavedChanges()) {
      modal.confirm({
        title: 'Discard unsaved changes?',
        content: 'You have unsaved changes. Discarding will reset all fields to their last saved values.',
        okText: 'Discard changes',
        okButtonProps: { danger: true },
        cancelText: 'Keep editing',
        onOk: () => {
          form.resetFields();
          setScriptValue((existingIntegration?.transformation as any)?.script ?? '');
          setMappingDefinition((existingIntegration?.transformation as any)?.mappingDefinition ?? null);
          setResponseTransformScript((existingIntegration as any)?.responseTransformation?.script ?? '');
          setResponseTransformEnabled(Boolean((existingIntegration as any)?.responseTransformation?.script?.trim()));
          setClearedSecrets(draftState?.draft?.clearedSecrets || []);
          setRevertedSecrets([]);
          setIsEditMode(false);
        },
      });
    } else {
      form.resetFields();
      setClearedSecrets(draftState?.draft?.clearedSecrets || []);
      setRevertedSecrets([]);
      setIsEditMode(false);
    }
  };

  // Collapse/Expand all handlers
  const handleExpandAll = () => {
    const allPanels = ['configuration', 'authentication', 'delivery'];
    if (isMultiAction) {
      allPanels.splice(1, 0, 'multiAction');
    } else {
      allPanels.push('transformation');
    }
    allPanels.splice(allPanels.indexOf('delivery') + 1, 0, 'lifecycle');
    setActivePanels(allPanels);
  };

  const handleCollapseAll = () => {
    setActivePanels([]);
  };

  const handlePrimarySave = () => {
    form.submit();
  };

  const { handleDuplicate, handleExport, handleImport } = useIntegrationImportExport({
    existingIntegration,
    form,
    messageApi,
    isCreate,
    navigate,
    allIntegrations,
    modal,
    queryClient,
  });

  // Calculate section completion for collapsible panels
  const sectionCompletion = useMemo(
    () =>
      getSectionCompletion({
        nameValue: formState.nameValue,
        eventTypeValue: formState.eventTypeValue,
        targetUrlValue: formState.targetUrlValue,
        httpMethodValue: formState.httpMethodValue,
        scopeValue: formState.scopeValue,
        authTypeValue: formState.authTypeValue,
        timeoutValue: formState.timeoutValue,
        retryValue: formState.retryValue,
        isMultiAction,
        hasActions,
        multiActionValidationErrors,
        transformationHasContent,
      }),
    [
      formState.nameValue,
      formState.eventTypeValue,
      formState.targetUrlValue,
      formState.httpMethodValue,
      formState.scopeValue,
      formState.authTypeValue,
      formState.timeoutValue,
      formState.retryValue,
      isMultiAction,
      hasActions,
      multiActionValidationErrors,
      transformationHasContent,
    ]
  );

  const transformationEditor = (
    <TransformationDesigner
      scriptValue={scriptValue}
      onScriptChange={setScriptValue}
      sampleInput={sampleInput}
      onSampleInputChange={setSampleInput}
      sampleOutput={sampleOutput}
      onSampleOutputChange={setSampleOutput}
      availableFields={availableFields as any[]}
      eventPayload={selectedEventTypeData?.samplePayload}
      onUseEventPayload={(payloadText) => setSampleInput(payloadText)}
      getPreviewContext={() => buildPreviewContext(form)}
      onValidateScript={() => messageApi.success('Script validated')}
      eventTypes={eventTypes.map((et) => et.eventType)}
      currentEventType={form.getFieldValue('eventType')}
      mappingDefinition={mappingDefinition}
      onMappingDefinitionChange={setMappingDefinition}
    />
  );

  useAutoExpandSections({
    isCreate,
    activePanels,
    isMultiAction,
    sectionCompletion,
    setActivePanels,
  });

  const loadReview = async () => {
    if (!id || isCreate) return;
    setReviewLoading(true);
    setReviewError(false);
    try {
      const review = await fetchReview();
      setReviewData(review);
    } catch {
      setReviewError(true);
    } finally {
      setReviewLoading(false);
    }
  };

  const handleOpenPublishReview = () => {
    setPublishConflict(null);
    setReviewOpen(true);
    void loadReview();
  };

  const handleSimulateDraft = async () => {
    let parsedSample: Record<string, unknown> = {};
    if (sampleInput.trim()) {
      try {
        parsedSample = JSON.parse(sampleInput);
      } catch {
        messageApi.error('Sample data is not valid JSON. Fix it before testing.');
        return;
      }
    }
    try {
      const result = await simulateDraftMutation.mutateAsync(parsedSample);
      if (result.passed) {
        messageApi.success('Simulation passed — no live partner requests sent.');
      } else {
        messageApi.error(result.check?.summary || 'Simulation failed');
      }
      if (reviewOpen) void loadReview();
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Simulation failed');
    }
  };

  const handlePublishDraft = async () => {
    if (!existingIntegration) return;
    try {
      const res = await publishDraftMutation.mutateAsync({
        expectedRevision: draftState?.liveRevision,
        expectedUpdatedAt: existingIntegration.updatedAt,
        expectedDraftVersion: draftState?.draft?.version,
      });
      if (res.conflict) {
        return;
      }
      messageApi.success(`Published revision v${res.revision}`);
      setReviewOpen(false);
      setIsEditMode(false);
      setClearedSecrets([]);
      setRevertedSecrets([]);
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Publish failed');
      void loadReview();
    }
  };

  const parseSampleForSim = (): Record<string, unknown> => {
    if (!sampleInput.trim()) return {};
    try {
      const parsed = JSON.parse(sampleInput);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      return parsed;
    } catch {
      throw new Error('Sample data is not valid JSON. Fix it before testing.');
    }
  };

  const savedDraftVersionRef = useRef<number | undefined>(undefined);

  const runSaveDraftOnly = async () => {
    if (!existingIntegration || !pendingSaveDelta) return { conflict: true as const };
    const draftRes = await saveDraftMutation.mutateAsync({
      ...pendingSaveDelta,
      replacePatch: true,
      expectedDraftVersion: draftState?.draft?.version ?? 0,
      expectedBaseRevision: draftState?.liveRevision,
      expectedBaseUpdatedAt: existingIntegration.updatedAt,
    });
    if (draftRes.conflict) {
      setReviewOpen(true);
      return { conflict: true as const };
    }
    savedDraftVersionRef.current = draftRes.draft.version;
    return { conflict: false as const, version: draftRes.draft.version };
  };

  const handleDialogTestFirst = async (onProgress: (step: SaveFlowProgress) => void): Promise<SaveFlowOutcome> => {
    try {
      onProgress('saving');
      const saved = await runSaveDraftOnly();
      if (saved.conflict) return { ok: false, conflict: true };
      onProgress('testing');
      const sim = await simulateDraftMutation.mutateAsync(parseSampleForSim());
      if (!sim.passed) {
        return { ok: false, failure: extractFailureDetails(sim) };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        failure: {
          step: 'Test without sending',
          reason: err instanceof Error ? err.message : 'The test could not run.',
          fix: 'Check your changes and try again.',
        },
      };
    }
  };

  const handleDialogPublishTested = async (onProgress: (step: SaveFlowProgress) => void): Promise<SaveFlowOutcome> => {
    if (!existingIntegration) return { ok: false };
    try {
      onProgress('publishing');
      const pub = await publishDraftMutation.mutateAsync({
        expectedRevision: draftState?.liveRevision,
        expectedUpdatedAt: existingIntegration.updatedAt,
        expectedDraftVersion: savedDraftVersionRef.current ?? draftState?.draft?.version,
      });
      if (pub.conflict) {
        setReviewOpen(true);
        return { ok: false, conflict: true };
      }
      messageApi.success(`Published revision v${pub.revision}`);
      setSaveDialogOpen(false);
      setPendingSaveDelta(null);
      setIsEditMode(false);
      setClearedSecrets([]);
      setRevertedSecrets([]);
      return { ok: true, revision: pub.revision };
    } catch (err) {
      return {
        ok: false,
        failure: {
          step: 'Publish',
          reason: err instanceof Error ? err.message : 'Publish failed.',
          fix: 'Review the draft and try publishing again.',
        },
      };
    }
  };

  const handleDialogSaveAndPublish = async (onProgress: (step: SaveFlowProgress) => void): Promise<SaveFlowOutcome> => {
    if (!existingIntegration) return { ok: false };
    try {
      onProgress('saving');
      const saved = await runSaveDraftOnly();
      if (saved.conflict) return { ok: false, conflict: true };
      onProgress('testing');
      const sim = await simulateDraftMutation.mutateAsync(parseSampleForSim());
      if (!sim.passed) {
        return { ok: false, failure: extractFailureDetails(sim) };
      }
      onProgress('publishing');
      const pub = await publishDraftMutation.mutateAsync({
        expectedRevision: draftState?.liveRevision,
        expectedUpdatedAt: existingIntegration.updatedAt,
        expectedDraftVersion: saved.version,
      });
      if (pub.conflict) {
        setReviewOpen(true);
        return { ok: false, conflict: true };
      }
      messageApi.success(`Published revision v${pub.revision}`);
      setSaveDialogOpen(false);
      setPendingSaveDelta(null);
      setIsEditMode(false);
      setClearedSecrets([]);
      setRevertedSecrets([]);
      return { ok: true, revision: pub.revision };
    } catch (err) {
      return {
        ok: false,
        failure: {
          step: 'Save and publish',
          reason: err instanceof Error ? err.message : 'Could not publish changes.',
          fix: 'Your change is saved as a draft. Review it and try again.',
        },
      };
    }
  };

  const handleRevealCredentialsFromMenu = async () => {
    if (!id || isCreate) return;
    const current = form.getFieldsValue(true);
    if (!hasMaskedValues(current)) {
      messageApi.info('There are no hidden credentials on this integration.');
      return;
    }
    try {
      const document = await getIntegrationCredentials(id);
      form.setFieldsValue(
        fillMaskedValues(current, {
          outgoingAuthConfig: document.outgoingAuthConfig,
          actions: document.actions,
          customHeaders: document.customHeaders,
        })
      );
      messageApi.success('Credentials revealed. This view has been recorded in the audit log.');
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : 'Could not reveal credentials');
    }
  };

  const handleCheckCredentialFromMenu = async () => {
    if (!id || isCreate) return;
    try {
      const result = await probeIntegrationCredential(String(id));
      if (result.outcome === 'ok') {
        messageApi.success(`Credential accepted (${result.durationMs} ms)`);
      } else {
        messageApi.warning(result.message || `Credential check: ${result.outcome}`);
      }
    } catch (err) {
      messageApi.error(err instanceof Error ? err.message : 'Credential check failed');
    }
  };

  const handleRebaseDraft = async () => {
    try {
      const res = await rebaseDraftMutation.mutateAsync(draftState?.draft?.version);
      if (res.conflict) {
        messageApi.error(res.error);
        return;
      }
      setClearedSecrets([]);
      setRevertedSecrets([]);
      messageApi.info(
        res.droppedSensitivePaths?.length
          ? 'Reloaded live configuration keeping non-sensitive edits. Re-enter replaced secrets and re-run simulation.'
          : 'Reloaded live configuration keeping your edits. Re-run simulation before publishing.'
      );
      void loadReview();
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Failed to reload live configuration');
    }
  };

  const handleDiscardDraft = async () => {
    try {
      await discardDraftMutation.mutateAsync(draftState?.draft?.version);
      setClearedSecrets([]);
      setRevertedSecrets([]);
      setReviewOpen(false);
      setIsEditMode(false);
      setActivePanels([]);
      messageApi.info('Draft discarded');
    } catch (error) {
      messageApi.error(error instanceof Error ? error.message : 'Could not discard draft');
    }
  };

  useIntegrationKeyboardShortcuts({
    isCreate,
    isEditMode,
    form,
    onCancelEdit: handleCancelEdit,
  });

  const flowIssues = useMemo(
    () => (effectiveIntegration ? detectUnconvertibleFields(effectiveIntegration as Record<string, any>) : []),
    [effectiveIntegration]
  );

  const draft = draftState?.draft;
  const guidedDraft = draft && !draft.staleBase && draft.version === Number(createParams.get('guidedDraft'));
  const canActivate = existingIntegration?.isActive === false && !existingIntegration.holdPaused &&
    !isPortalSession && hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) &&
    hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.EXECUTE) &&
    !isEditMode && draftState && (!draft || guidedDraft);
  const activateCreated = async () => {
    if (!id || !canActivate || activating) return;
    setActivating(true);
    setActivationError('');
    try {
      const result = await simulateDraftMutation.mutateAsync(parseSampleForSim());
      if (!result.passed) throw new Error(result.check?.summary || 'The test failed.');
      // The simulation endpoint prefers a draft when one exists. Only enable the saved version we tested.
      const revision = draftState.liveRevision;
      const target = draft ? `draft:v${draft.baseRevision}` : `v${revision}`;
      const { declaration } = result;
      if (declaration.kind !== 'simulation' || declaration.networkEffects !== 'none' ||
          declaration.target !== target || !existingIntegration.updatedAt) {
        throw new Error('Review the latest saved version and test it again.');
      }
      let updatedAt = existingIntegration.updatedAt;
      if (draft) {
        const published = await publishDraftMutation.mutateAsync({
          expectedRevision: revision,
          expectedUpdatedAt: updatedAt,
          expectedDraftVersion: draft.version,
        });
        if (published.conflict) throw new Error('The draft changed. Review the latest version.');
        updatedAt = published.integration?.updatedAt;
        if (!updatedAt) throw new Error('Reload the published version before activating.');
      }
      await enableIntegration(id, updatedAt);
      await queryClient.invalidateQueries({ queryKey: ['integration', id] });
      void queryClient.invalidateQueries({ queryKey: ['integrations'] });
      messageApi.success('Integration activated');
    } catch (error) {
      setActivationError(error instanceof Error ? error.message : 'Try again.');
    } finally {
      setActivating(false);
    }
  };

  if (!isCreate && !integrationLoading && !existingIntegration) {
    const loadFailed = integrationLoadFailed;
    return (
      <PageTemplate
        className="integration-detail-template"
        contentClassName="integration-detail-template__content"
        title={loadFailed ? 'Integration unavailable' : 'Integration not found'}
        breadcrumb={[{ label: 'Outbound integrations', path: '/integrations' }]}
        compact
      >
        <div className="ui-extracted-d77a9b9b67">
          <StatePanel
            glyph={loadFailed ? 'disrupted' : 'searching'}
            tone={loadFailed ? 'critical' : 'neutral'}
            title={loadFailed ? 'Could not load integration' : 'Integration not found'}
            description={loadFailed ? 'The request failed.' : 'This integration may have been removed.'}
            actions={
              loadFailed ? (
                <AstryxButton label="Retry" variant="secondary" onClick={() => void refetchIntegration()} />
              ) : (
                <AstryxButton
                  label="Back to integrations"
                  variant="primary"
                  onClick={() => navigate('/integrations')}
                />
              )
            }
          />
        </div>
      </PageTemplate>
    );
  }

  const handleOpenFlowBuilder = () => {
    if (!id) return;
    if (flowIssues.length > 0) {
      messageApi.info(flowIssues[0].reason);
      return;
    }
    navigate(`/flow-builder/${encodeURIComponent(String(id))}?mode=OUTBOUND_EVENT`);
  };

  return (
      <div className="ui-extracted-d77a9b9b67">
        <IntegrationFormContainer
          form={form}
          initialValues={formInitialValues}
          onFinish={handleSubmit}
          onValidationFailed={(errorFields) =>
            messageApi.error(
              errorFields.length === 1
                ? 'One field needs attention before this can be saved.'
                : `${errorFields.length} fields need attention before this can be saved.`
            )
          }
        >
          <IntegrationPageHeader
              loading={isDetailLoading}
              isCreate={isCreate}
              isEditMode={isEditMode}
              existingIntegration={existingIntegration}
              isMultiAction={isMultiAction}
              deliveryModeValue={formState.deliveryModeValue}
              isActiveValue={isActiveValue}
              isSaving={isSaving}
              spacing={spacing}
              colors={colors}
              onSave={handlePrimarySave}
              onTest={handleTest}
              onTestWithoutSending={handleSimulateDraft}
              isTestingWithoutSending={simulateDraftMutation.isPending}
              onCancelEdit={handleCancelEdit}
              onEnterEditMode={handleEnterEditMode}
              onDuplicate={handleDuplicate}
              onExport={handleExport}
              onImport={handleImport}
              onOpenFlowBuilder={!isCreate && id && hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && isFeatureEnabled('integrationFlowBuilderEnabled') ? handleOpenFlowBuilder : undefined}
              flowBuilderBlocked={flowIssues.length > 0}
              canRevealCredentials={!isCreate && user?.role === 'SUPER_ADMIN'}
              onRevealCredentials={!isCreate && user?.role === 'SUPER_ADMIN' ? () => void handleRevealCredentialsFromMenu() : undefined}
              onCheckCredential={!isCreate && id && hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && !isPortalSession ? () => void handleCheckCredentialFromMenu() : undefined}
              isPortalSession={isPortalSession}
              canEdit={hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && !isPortalSession}
              canExecute={hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.EXECUTE) && !isPortalSession}
              canExport={hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.READ) && !isPortalSession}
              liveRevision={draftState?.liveRevision ?? (existingIntegration as any)?.liveRevision ?? undefined}
              draft={draftState?.draft ?? null}
              historyButton={
                ['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN', 'INTEGRATION_EDITOR'].includes(user?.role || '') && !isPortalSession ? (
                  <IntegrationHistoryButton
                    integrationId={isCreate ? undefined : id}
                    openOnLoad={createParams.get('history') === '1'}
                    onRestored={() => {
                      queryClient.invalidateQueries({ queryKey: ['integration', id] });
                      queryClient.invalidateQueries({ queryKey: ['integration-draft', id] });
                      queryClient.invalidateQueries({ queryKey: ['integration-draft-review', id] });
                    }}
                  />
                ) : null
              }
              healthSummary={
                !isCreate && existingIntegration ? (
                  <IntegrationHealthSummary
                    integrationId={existingIntegration.id}
                    isActive={isActiveValue !== false}
                    holdPaused={existingIntegration.holdPaused}
                    heldWaiting={existingIntegration.heldWaiting}
                    health={integrationHealth}
                    available={healthAvailable}
                  />
                ) : undefined
              }
              extraActions={
                isMultiAction && getAuthUser()?.role === 'SUPER_ADMIN' ? (
                  <ActionsToStepsPreview
                    integrationId={isCreate ? undefined : id}
                    enabled={existingIntegration?.useStepsForActions === true}
                    isReadOnly={isPortalSession}
                  />
                ) : undefined
              }
          >
          <div className={isCreate ? undefined : 'integration-detail-layout'}>
            <div className="integration-detail-main">
              {isCreate && <CreateChoices onEvent={() => setActivePanels(['configuration'])} />}
              {isCreate && maskedCreate && (
                <Banner status="error" title="Replace masked credentials before creating this integration." />
              )}
              {!isCreate && existingIntegration && !isDetailLoading && createParams.get('created') === '1' && (
                <div style={{ marginBottom: 'var(--space-3)' }}>
                  <Banner
                    status="success"
                    title={
                      !existingIntegration.isActive && createParams.get('duplicated') === '1'
                        ? 'Duplicated as inactive'
                        : existingIntegration.isActive
                          ? 'Integration is On'
                          : 'Integration created Off'
                    }
                    description={
                      !existingIntegration.isActive && createParams.get('duplicated') === '1'
                        ? 'Secrets, recipients, and active status were not copied, and fresh destination IDs were assigned.'
                        : existingIntegration.isActive
                          ? 'Watching for matching events.'
                          : guidedDraft
                            ? 'Activate tests this draft without sending, then publishes it and turns it on.'
                            : 'Activate tests the saved version without sending before turning it on.'
                    }
                    endContent={
                      canActivate ? (
                        <AstryxButton
                          size="sm"
                          variant="primary"
                        label="Turn on"
                          isLoading={activating}
                          isDisabled={activating}
                          onClick={activateCreated}
                        />
                      ) : id && existingIntegration.isActive ? (
                        <AstryxButton
                          size="sm"
                          variant="secondary"
                          label="View first matching run"
                          onClick={() => navigate(`/logs?integrationId=${encodeURIComponent(String(id))}`)}
                        />
                      ) : undefined
                    }
                  />
                  {activationError && <Banner status="error" title="Could not activate" description={activationError} />}
                </div>
              )}
              {!isCreate && existingIntegration && !isDetailLoading && (
                <>
                  <IntegrationDraftBanner
                    liveRevision={draftState?.liveRevision ?? (existingIntegration as any)?.liveRevision ?? 1}
                    draft={draftState?.draft ?? null}
                    isEditMode={isEditMode}
                    isReadOnly={isPortalSession || !hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE)}
                    canEdit={hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && !isPortalSession}
                    isSimulating={simulateDraftMutation.isPending}
                    isDiscarding={discardDraftMutation.isPending}
                    onSimulate={handleSimulateDraft}
                    onReviewPublish={handleOpenPublishReview}
                    onDiscard={handleDiscardDraft}
                    onContinueEdit={handleEnterEditMode}
                  />
                  <div style={{ marginBottom: 'var(--spacing-3)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <SegmentedControl
                      label="Integration view"
                      size="sm"
                      value={detailView}
                      onChange={(val) => setDetailView(val as 'form' | 'steps' | 'diagram')}
                    >
                      <SegmentedControlItem value="form" label="Form" />
                      <SegmentedControlItem value="steps" label="Steps" />
                      <SegmentedControlItem value="diagram" label="Diagram" />
                    </SegmentedControl>
                  </div>
                </>
              )}
              {isDetailLoading ? (
                <StatePanel glyph="connecting" tone="busy" title="Loading configuration" size="regular" />
              ) : !isCreate && existingIntegration && detailView === 'steps' ? (
                <EditorStepList
                  ariaLabel="Outbound integration steps"
                  steps={buildOutboundSteps(effectiveIntegration as Record<string, any>, {
                    resultSource: draftState?.draft?.lastCheck ? 'simulation' : 'none',
                  })}
                  onStepAction={(stepId) => {
                    const tabMap: Record<string, string> = {
                      'event-scope': 'configuration',
                      'conditions-lookups': 'timingFollowUp',
                      shape: 'transformation',
                      'destination-auth': 'authentication',
                      send: 'configuration',
                      'after-sending': 'responseTransform',
                    };
                    if (stepId === 'send' && !isEditMode) {
                      void handleSimulateDraft();
                      return;
                    }
                    jumpToTabAndFocus(tabMap[stepId] || 'configuration');
                  }}
                />
              ) : !isCreate && existingIntegration && detailView === 'diagram' ? (
                <div className="integration-tab-content">
                  <DeliveryTab
                    form={form}
                    integrationId={existingIntegration.id}
                    samplePayload={
                      sampleInput || JSON.stringify(selectedEventTypeData?.samplePayload ?? recentEventSample ?? {})
                    }
                    readOnly={!isEditMode}
                    stepsOnCards
                    targets={deliveriesOf(form.getFieldsValue(true))}
                    onOpenTab={(key) => jumpToTabAndFocus(key)}
                    context={() => {
                      const current = form.getFieldsValue(true);
                      return {
                        direction: current.direction || 'OUTBOUND',
                        actions: current.actions || [],
                        targetUrl: current.targetUrl,
                      };
                    }}
                  />
                </div>
              ) : (
                <RevealCredentialsContext.Provider
                  value={!isCreate && user?.role === 'SUPER_ADMIN' ? () => void handleRevealCredentialsFromMenu() : undefined}
                >
                <IntegrationFormBody
                  isCreate={isCreate}
                  isEditMode={isEditMode}
                  isMultiAction={isMultiAction}
                  isSaving={isSaving}
                  isTesting={simulateDraftMutation.isPending}
                  isActiveValue={isActiveValue}
                  canTest={!isCreate && hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.EXECUTE) && !isPortalSession}
                  canSave={!(isCreate && isPortalSession) && (!isMultiAction || (multiActionValidationErrors.length === 0 && hasActions))}
                  spacing={spacing}
                  token={token}
                  colors={colors}
                  onExpandAll={handleExpandAll}
                  onCollapseAll={handleCollapseAll}
                  activePanels={activePanels}
                  onPanelsChange={(keys) => setActivePanels(keys)}
                  onSave={handlePrimarySave}
                  onTest={handleSimulateDraft}
                  onCancel={() => {
                    if (form.isFieldsTouched()) {
                      modal.confirm({
                        title: isCreate ? 'Discard draft?' : 'Discard unsaved changes?',
                        content: isCreate
                          ? 'Your draft will be lost. Are you sure you want to leave?'
                          : 'You have unsaved changes. Discarding will reset all fields to their last saved values.',
                        okText: isCreate ? 'Discard draft' : 'Discard changes',
                        okButtonProps: { danger: true },
                        cancelText: 'Keep editing',
                        onOk: () => {
                          if (isEditMode && !isCreate) {
                            form.resetFields();
                            setClearedSecrets(draftState?.draft?.clearedSecrets || []);
                            setRevertedSecrets([]);
                            setIsEditMode(false);
                          } else {
                            navigate('/integrations');
                          }
                        },
                      });
                    } else {
                      if (isEditMode && !isCreate) {
                        form.resetFields();
                        setClearedSecrets(draftState?.draft?.clearedSecrets || []);
                        setRevertedSecrets([]);
                        setIsEditMode(false);
                      } else {
                        navigate('/integrations');
                      }
                    }
                  }}
                  saveText={isCreate ? 'Create' : 'Save'}
                  testText="Test without sending"
                  formAlerts={
                    <FormAlerts
                      isDisabled={!isCreate && isActiveValue === false}
                      disabledReason="This integration is off. New events are dropped. Turn it on to process them."
                      spacing={spacing}
                    />
                  }
                  validationErrors={multiActionValidationErrors}
                  onActivate={createParams.get('created') === '1' ? undefined : () => {
                    form.setFieldsValue({ isActive: true });
                    form.submit();
                  }}
                  sectionItems={buildIntegrationSectionItems({
                    form,
                    tenant,
                    eventTypes,
                    uiConfig,
                    isMultiAction,
                    isCreate,
                    isEditMode,
                    eventTypesLoading,
                    scopeValue: formState.scopeValue,
                    excludedOrgUnits: formState.excludedOrgUnits,
                    actionsCount: formState.actions?.length ?? 0,
                    existingActionsCount: existingIntegration?.actions?.length ?? 0,
                    selectedEventTypeData,
                    availableFields,
                    spacing,
                    token,
                    editorTheme: mode === 'dark' ? 'vs-dark' : 'light',
                    colors,
                    multiActionValidationErrors,
                    formatScriptForDisplay,
                    selectedAuthType: formState.selectedAuthType,
                    deliveryModeValue: formState.deliveryModeValue,
                    samplePayload:
                      sampleInput || JSON.stringify(selectedEventTypeData?.samplePayload ?? recentEventSample ?? {}),
                    schedulingScriptValidation,
                    isValidatingScript,
                    onValidateScript: handleValidateSchedulingScript,
                    onCopyExampleScript: handleCopyExampleScript,
                    onValidationClose: () => setSchedulingScriptValidation({ status: 'idle' }),
                    selectedEventType: formState.selectedEventType || existingIntegration?.eventType,
                    scriptValue,
                    transformationEditor,
                    onMultiActionChange: setMultiActionMode,
                    mappingDefinition,
                    onSingleTransformationChange: (script, definition) => {
                      setScriptValue(script);
                      setMappingDefinition(definition?.version === 1 ? definition : null);
                    },
                    confirm: (options) => modal.confirm(options),
                    isReadOnly: !isCreate && !isEditMode,
                    isLoading: isDetailLoading,
                    integrationId: existingIntegration?.id,
                    onOpenTab: (key: string) => setActivePanels([key]),
                    hasPersistedFollowUpConfig: Boolean(
                      existingIntegration?.resourceType ||
                        existingIntegration?.subjectExtraction ||
                        (existingIntegration?.lifecycleRules?.length ?? 0) > 0 ||
                        (existingIntegration?.cancelOnEvents?.length ?? 0) > 0 ||
                        (existingIntegration as any)?.conditionConfig
                    ),
                    onSave: handlePrimarySave,
                    onCancel: isCreate ? () => navigate('/integrations') : handleCancelEdit,
                    isSaving,
                    isActiveValue,
                    responseTransformEnabled,
                    responseTransformScript,
                    onResponseTransformEnabledChange: setResponseTransformEnabled,
                    onResponseTransformScriptChange: setResponseTransformScript,
                    secretDraftNode: !isCreate ? (
                      <SecretDraftActions
                        authType={formState.selectedAuthType}
                        clearedSecrets={clearedSecrets}
                        replacedSecrets={draftState?.draft?.replacedSecrets || []}
                        isReadOnly={!isEditMode || isPortalSession}
                        onClearSecret={(path) => {
                          setClearedSecrets((prev) => [...new Set([...prev, path])]);
                          setRevertedSecrets((prev) => prev.filter((p) => p !== path));
                        }}
                        onUndoSecretChange={(path) => {
                          setClearedSecrets((prev) => prev.filter((p) => p !== path));
                          setRevertedSecrets((prev) => [...new Set([...prev, path])]);
                        }}
                      />
                    ) : null,
                  })}
                />
                </RevealCredentialsContext.Provider>
              )}
            </div>
            {!isCreate && existingIntegration && (
              <IntegrationContextRail integration={existingIntegration} />
            )}
          </div>
          </IntegrationPageHeader>
        </IntegrationFormContainer>

        {!isCreate && existingIntegration && (
          <>
            <SaveChangeDialog
              open={saveDialogOpen}
              onClose={() => setSaveDialogOpen(false)}
              onTestFirst={handleDialogTestFirst}
              onSaveAndPublish={handleDialogSaveAndPublish}
              onPublishTested={handleDialogPublishTested}
            />
            <PublishReviewDrawer
              open={reviewOpen}
              onClose={() => setReviewOpen(false)}
              review={reviewData}
              reviewLoading={reviewLoading}
              reviewError={reviewError}
              conflict={publishConflict}
              isPublishing={publishDraftMutation.isPending}
              isRebasing={rebaseDraftMutation.isPending}
              isSimulating={simulateDraftMutation.isPending}
              onPublish={handlePublishDraft}
              onRebase={handleRebaseDraft}
              onSimulate={handleSimulateDraft}
              onDiscard={handleDiscardDraft}
            />
          </>
        )}

        {/* Integration Signing Modal - TEMPORARILY HIDDEN */}
        {/*
        <Modal
          title={
            <Space>
              <LockOutlined />
              <span>Manage Signing Secrets & Configuration</span>
              {!isCreate && !isEditMode && (
                <StatusBadge status="VIEW_ONLY" label="View only" variant="neutral" />
              )}
            </Space>
          }
          open={isSigningModalOpen}
          onCancel={() => setIsSigningModalOpen(false)}
          footer={
            !isCreate && !isEditMode ? (
              <Button onClick={() => setIsSigningModalOpen(false)}>Close</Button>
            ) : null
          }
          width={900}
          style={{ top: 20 }}
        >
          {!isCreate && !isEditMode && (
            <Notice
              type="info"
              message="View Only Mode"
              description="Click the Edit button in the top right to modify integration signing configuration."
              style={{ marginBottom: spacing[4] }}
            />
          )}
          <fieldset disabled={!isCreate && !isEditMode} style={{ border: 'none', padding: 0, margin: 0 }}>
            <IntegrationSigningSection
              integration={existingIntegration}
              form={form}
              isCreate={isCreate}
              spacing={spacing}
              colors={colors}
              token={token}
              hideToggle={true}
              showConfigAlways={true}
              onRotateSecret={async () => {
                if (!existingIntegration?.id) return;
                try {
                  const result = await rotateIntegrationSecret(existingIntegration.id);
                  form.setFieldsValue({
                    signingSecret: result.newSecret,
                    signingSecrets: result.signingSecrets
                  });
                  messageApi.success('New signing secret generated successfully!');
                  queryClient.invalidateQueries({ queryKey: ['integration', id] });
                } catch (error: any) {
                  messageApi.error(error.message || 'Failed to rotate secret');
                }
              }}
              onRemoveSecret={async (secret) => {
                if (!existingIntegration?.id) return;
                try {
                  const result = await removeIntegrationSecret(existingIntegration.id, secret);
                  form.setFieldsValue({
                    signingSecrets: result.signingSecrets
                  });
                  messageApi.success('Secret removed successfully!');
                  queryClient.invalidateQueries({ queryKey: ['integration', id] });
                } catch (error: any) {
                  messageApi.error(error.message || 'Failed to remove secret');
                }
              }}
            />
          </fieldset>
        </Modal>
        */}
      </div>
  );
};
