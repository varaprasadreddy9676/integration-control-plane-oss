import { useMemo, useState, useEffect } from 'react';
import { useRealtimeIsConnected } from '../../../hooks/useRealtimeInvalidation';
import { Typography } from '@/components/common/LegacyTypography';
import { useUnsavedChangesWarning } from '../../../hooks/useUnsavedChangesWarning';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Form,
  Input,
  Select,
  Card,
  Space,
  Radio,
  Divider,
  message,
  Collapse,
  Modal,
  Spin,
  Segmented,
} from '@/components/common/LegacyAntdControls';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import Editor from '@monaco-editor/react';
import { IntegrationHistoryButton } from '../../integration-history';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { RetainedTabs, type RetainedTabItem } from '../../../components/common/RetainedTabs';
import { InlineHint } from '../../../components/common/InlineHint';
import { CronBuilder } from '../components/CronBuilder';
import { cssVar, editorFontSize, useDesignTokens, withAlpha } from '../../../design-system/utils';
import { useThemeMode } from '../../../app/theme-provider';
import {
  getScheduledJobById,
  createScheduledJob,
  executeScheduledJob,
  installScheduledJobDependencies,
  revealScheduledJobEnvVar,
  getScheduledJobLogs,
  getUIConfig,
  testDataSource,
  validateScheduledJob,
  type IntegrationDraftReview,
} from '../../../services/api';
import { useIntegrationDraft } from '../../integrations/routes/integrationDetail/hooks/useIntegrationDraft';
import { IntegrationDraftBanner } from '../../integrations/routes/integrationDetail/components/IntegrationDraftBanner';
import { PublishReviewDrawer } from '../../integrations/routes/integrationDetail/components/PublishReviewDrawer';
import {
  SaveChangeDialog,
  extractFailureDetails,
  isLabelOnlyChange,
  type SaveFlowOutcome,
  type SaveFlowProgress,
} from '../../integrations/routes/integrationDetail/components/SaveChangeDialog';
import { focusFirstFieldInPanel } from '../../integrations/routes/integrationDetail/utils/focusFirstField';
import { extractDraftChanges } from '../../integrations/routes/integrationDetail/utils/draftDelta';
import { EditorStepList } from '../../editors/EditorStepList';
import { buildScheduledDataSteps, buildScheduledScriptSteps } from '../../editors/editorModels';
import { buildScriptVarRows, buildEnvVarDraftPayload, scriptVarStateLabel } from '../../editors/scriptJobVariables';
import { formatDateTime } from '../../../utils/format';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { AuthenticationFields } from '../../../shared/integration-forms';
import { useAuth } from '../../../app/auth-context';
import { ModernTable } from '../../../components/common/ModernTable';
import { Button } from '../../../components/common/LegacyButton';
import { StatusBadge, type StatusBadgeVariant } from '../../../components/common/StatusBadge';
import { Banner } from '@astryxdesign/core/Banner';
import { SegmentedControl, SegmentedControlItem } from '@astryxdesign/core/SegmentedControl';
import { ScheduledGuidedCreateRoute } from './ScheduledGuidedCreateRoute';
import { TEST_LABELS } from '../../testing/testLabels';

const { TextArea } = Input;
const { Text } = Typography;

const DATA_SOURCE_TYPES = [
  { value: 'SQL', label: 'SQL Query', icon: <GatewayIcon name="DatabaseOutlined" /> },
  { value: 'MONGODB', label: 'MongoDB Aggregation', icon: <GatewayIcon name="DatabaseOutlined" /> },
  { value: 'API', label: 'Internal API', icon: <GatewayIcon name="ApiOutlined" /> },
];

type DestinationType = 'HTTP_API' | 'INTERNAL_EVENT' | 'SQL_WRITE' | 'MONGODB_WRITE';
type JobMode = 'SCHEDULED' | 'SCRIPT_JOB';

const DESTINATION_TYPES: { value: DestinationType; label: string; description: string }[] = [
  { value: 'HTTP_API', label: 'HTTP API', description: 'POST transformed data to an external HTTP endpoint' },
  {
    value: 'INTERNAL_EVENT',
    label: 'Internal Event',
    description: 'Push as an internal event (triggers other integrations)',
  },
  { value: 'SQL_WRITE', label: 'SQL Write', description: 'Execute a SQL INSERT / UPDATE with the payload' },
  {
    value: 'MONGODB_WRITE',
    label: 'MongoDB Write',
    description: 'Insert or upsert a document into a MongoDB collection',
  },
];

const SQL_EXAMPLE = `SELECT
  b.billId,
  b.entityId,
  b.totalAmount,
  b.createdDate
FROM bills b
WHERE DATE(b.createdDate) = CURDATE()
  AND b.entityRid = {{config.tenantId}}
ORDER BY b.createdDate DESC`;

const MONGODB_EXAMPLE = `[
  {
    "$match": {
      "tenantId": "{{config.tenantId}}",
      "appointmentDate": {
        "$gte": "{{date.todayStart()}}",
        "$lt": "{{date.todayEnd()}}"
      },
      "status": "CONFIRMED"
    }
  },
  {
    "$project": {
      "entityId": 1,
      "name": 1,
      "appointmentDate": 1,
      "doctorName": 1,
      "status": 1
    }
  }
]`;

const API_EXAMPLE = `// Example for GET request
{
  "url": "http://localhost:4000/api/v1/analytics/summary",
  "method": "GET",
  "headers": {
    "X-API-Key": "{{env.API_KEY}}"
  }
}

// Example for POST request with body
{
  "url": "http://localhost:4000/api/v1/reports/generate",
  "method": "POST",
  "headers": {
    "X-API-Key": "{{env.API_KEY}}",
    "Content-Type": "application/json"
  },
  "body": {
    "reportType": "daily_summary",
    "date": "{{date.today()}}"
  }
}`;

/** Suggested groupings for a scheduled job; anything a tenant already stored stays valid. */
const JOB_CATEGORY_OPTIONS = [
  { value: 'REPORT', label: 'Report' },
  { value: 'EXPORT', label: 'Export' },
  { value: 'BILLING', label: 'Billing' },
  { value: 'SYNC', label: 'Sync' },
  { value: 'CLEANUP', label: 'Cleanup' },
  { value: 'MAINTENANCE', label: 'Maintenance' },
  { value: 'SCRIPT_JOB', label: 'Script job' },
  { value: 'OTHER', label: 'Other' },
];

const ScheduledJobFullForm = () => {
  const realtimeConnected = useRealtimeIsConnected();
  // The name the list passed along, shown until the record loads (title morph target).
  const passedTitle = (useLocation().state as { title?: string } | null)?.title;
  const navigate = useNavigate();
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { spacing, token } = useDesignTokens();
  const { mode } = useThemeMode();
  const colors = cssVar.legacy;
  const [form] = Form.useForm();
  // Script jobs in particular hold a lot of typed-in work (the script body,
  // env vars, cron) — losing it to a refresh or a mis-clicked Cancel is costly.
  const hasUnsavedChanges = () => form.isFieldsTouched();
  const { user } = useAuth();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const readOnly = user?.role === 'VIEWER';

  const orgId = searchParams.get('orgId');
  const isCreate = id === 'new';

  const [dataSourceType, setDataSourceType] = useState<'SQL' | 'MONGODB' | 'API'>('SQL');
  const [scheduleType, setScheduleType] = useState<'CRON' | 'INTERVAL'>('CRON');
  const [sqlConnectionMode, setSqlConnectionMode] = useState<'STRING' | 'FIELDS'>('FIELDS');
  const [destinationType, setDestinationType] = useState<DestinationType>('HTTP_API');
  const [jobMode, setJobMode] = useState<JobMode>('SCHEDULED');

  // Editor values (needed for Monaco Editor to work with Ant Design Form)
  const [sqlQuery, setSqlQuery] = useState('');
  const [mongoPipeline, setMongoPipeline] = useState('');
  const [apiHeaders, setApiHeaders] = useState('');
  const [apiBody, setApiBody] = useState('');
  const [transformScript, setTransformScript] = useState('');

  // Test data source modal state
  const [testModalOpen, setTestModalOpen] = useState(false);
  const [testResult, setTestResult] = useState<any>(null);

  // Watch auth type from form
  const authType = Form.useWatch('outgoingAuthType', form) || 'NONE';

  // Watch form fields to trigger re-render and unlock tabs dynamically
  const formName = Form.useWatch('name', form);
  const formType = Form.useWatch('type', form);
  const formCronExpression = Form.useWatch('cronExpression', form);
  const formIntervalMs = Form.useWatch('intervalMs', form);
  const formSqlQuery = Form.useWatch('sqlQuery', form);
  const formSqlConnectionString = Form.useWatch('sqlConnectionString', form);
  const formSqlHost = Form.useWatch('sqlHost', form);
  const formSqlPort = Form.useWatch('sqlPort', form);
  const formSqlUsername = Form.useWatch('sqlUsername', form);
  const formSqlPassword = Form.useWatch('sqlPassword', form);
  const formSqlDatabase = Form.useWatch('sqlDatabase', form);
  const formMongoQuery = Form.useWatch('mongoQuery', form);
  const formApiUrl = Form.useWatch('apiUrl', form);
  const formTransformScript = Form.useWatch('transformScript', form);
  const formRuntime = Form.useWatch('runtime', form) || 'VM_SANDBOX';
  const isNodeProcess = formRuntime === 'NODE_PROCESS';
  const formTargetUrl = Form.useWatch('targetUrl', form);
  // Destination field watchers — needed so tab-unlock re-evaluates when these change
  const formDestSqlQuery = Form.useWatch('destSqlQuery', form);
  const formDestCollection = Form.useWatch('destCollection', form);

  // Fetch UI config for auth types
  const { data: uiConfig } = useQuery({
    queryKey: ['ui-config'],
    queryFn: getUIConfig,
    staleTime: 5 * 60 * 1000,
  });

  // Fetch job details
  const { data: job, isLoading } = useQuery({
    queryKey: ['scheduled-job', id],
    queryFn: () => getScheduledJobById(id!, orgId!),
    enabled: !isCreate && !!id,
    staleTime: 30_000,
  });

  const {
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
    kind: 'scheduled',
    existingIntegration: job,
    form,
    messageApi: message,
  });
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewData, setReviewData] = useState<IntegrationDraftReview | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState(false);
  const [isValidatingScriptJob, setIsValidatingScriptJob] = useState(false);
  const [detailView, setDetailView] = useState<'form' | 'steps'>('form');
  const [activeTabKey, setActiveTabKey] = useState<string>('basic');
  const [saveDialogOpen, setSaveDialogOpen] = useState(false);
  const [pendingSavePayload, setPendingSavePayload] = useState<{
    changes: Record<string, unknown>;
    clearedSecrets: string[];
    envVarChanges?: Array<{ key: string; action: 'replace' | 'remove' | 'keep'; value?: string }>;
  } | null>(null);
  const [pendingDraftVersion, setPendingDraftVersion] = useState<number | undefined>(undefined);

  const handleOpenScheduledReview = async () => {
    if (!id) return;
    setReviewOpen(true);
    setReviewLoading(true);
    setReviewError(false);
    try {
      setReviewData(await fetchReview());
    } catch {
      setReviewError(true);
    } finally {
      setReviewLoading(false);
    }
  };

  const handleSimulateScheduledDraft = async () => {
    if (!id) return;
    try {
      await simulateDraftMutation.mutateAsync({});
      if (reviewOpen) setReviewData(await fetchReview());
      message.success('Simulation completed with no live request sent');
    } catch {
      message.error('Could not simulate draft');
    }
  };

  const handlePublishScheduledDraft = async () => {
    if (!id || !draftState?.draft) return;
    try {
      const res = await publishDraftMutation.mutateAsync({
        expectedRevision: draftState.liveRevision,
        expectedDraftVersion: draftState.draft.version,
      });
      if (!res.conflict) {
        setReviewOpen(false);
        setReviewData(null);
        message.success('Draft published');
      }
    } catch (err: any) {
      message.error(err?.message || 'Could not publish draft');
    }
  };

  const handleRebaseScheduledDraft = async () => {
    if (!id || !draftState?.draft) return;
    try {
      const res = await rebaseDraftMutation.mutateAsync(draftState.draft.version);
      if (!res.conflict) {
        setPublishConflict(null);
        setReviewData(await fetchReview());
        message.success('Reloaded onto latest live revision');
      }
    } catch {
      message.error('Could not reload draft');
    }
  };

  const handleDiscardScheduledDraft = async () => {
    if (!id || !draftState?.draft) return;
    try {
      await discardDraftMutation.mutateAsync(draftState.draft.version);
      setReviewOpen(false);
      setReviewData(null);
      message.success('Draft discarded');
    } catch {
      message.error('Could not discard draft');
    }
  };

  const handleValidateScriptJob = async () => {
    if (!id) return;
    setIsValidatingScriptJob(true);
    try {
      const res = await validateScheduledJob(id);
      if (res.valid) {
        message.success('Validation passed (no job was run)');
      } else {
        message.error(res.errors[0]?.message || 'Validation failed');
      }
    } catch (err: any) {
      message.error(err?.message || 'Validation failed');
    } finally {
      setIsValidatingScriptJob(false);
    }
  };

  // Execution history. Previously this tab rendered `job.lastExecution`, a field
  // the backend never writes — so it always claimed "No executions yet" even for
  // jobs that had run hundreds of times. The /logs endpoint is the real source.
  const {
    data: executions,
    isLoading: executionsLoading,
    refetch: refetchExecutions,
  } = useQuery({
    queryKey: ['scheduled-job-logs', id],
    queryFn: () => getScheduledJobLogs(id!, { limit: 20 }, orgId),
    enabled: !isCreate && !!id,
    staleTime: 10_000,
    // A run triggered from this page takes a few seconds; poll briefly so the
    // result appears without the user reloading.
  });

  // Create/Update mutation
  const saveMutation = useMutation({
    mutationFn: async (values: any) => {
      const schedule = {
        type: scheduleType,
        ...(scheduleType === 'CRON'
          ? {
              expression: values.cronExpression,
              timezone: values.timezone || 'UTC',
            }
          : {
              intervalMs: values.intervalMs,
            }),
      };

      const environmentVariables = (values.environmentVariables || [])
        .filter((row: any) => row?.key || row?.value || row?.secretKey)
        .map((row: any) => ({
          key: String(row.key || '')
            .trim()
            .toUpperCase(),
          value: row.value || undefined,
          secretKey: row.secretKey,
        }));

      const dependencies = (values.dependencies || [])
        .filter((row: any) => row?.name)
        .map((row: any) => ({ name: String(row.name).trim(), version: String(row.version || 'latest').trim() }));

      const payload =
        jobMode === 'SCRIPT_JOB'
          ? {
              name: values.name,
              type: values.type,
              description: values.description,
              isActive: values.isActive !== false,
              direction: 'SCRIPT_JOB',
              schedule,
              script: values.transformScript,
              environmentVariables,
              runtime: values.runtime || 'VM_SANDBOX',
              ...(values.runtime === 'NODE_PROCESS' ? { dependencies } : {}),
            }
          : {
              ...values,
              direction: 'SCHEDULED',
              schedule,
              dataSource: {
                type: dataSourceType,
                ...(dataSourceType === 'SQL'
                  ? {
                      query: values.sqlQuery,
                      ...(sqlConnectionMode === 'STRING' && values.sqlConnectionString?.trim()
                        ? { connectionString: values.sqlConnectionString.trim() }
                        : {}),
                      ...(sqlConnectionMode === 'FIELDS' && values.sqlHost?.trim()
                        ? { host: values.sqlHost.trim() }
                        : {}),
                      ...(sqlConnectionMode === 'FIELDS' && values.sqlPort ? { port: Number(values.sqlPort) } : {}),
                      ...(sqlConnectionMode === 'FIELDS' && values.sqlUsername?.trim()
                        ? { username: values.sqlUsername.trim() }
                        : {}),
                      ...(sqlConnectionMode === 'FIELDS' && values.sqlPassword ? { password: values.sqlPassword } : {}),
                      ...(sqlConnectionMode === 'FIELDS' && values.sqlDatabase?.trim()
                        ? { database: values.sqlDatabase.trim() }
                        : {}),
                    }
                  : dataSourceType === 'MONGODB'
                    ? {
                        connectionString: values.mongoConnectionString,
                        database: values.mongoDatabase,
                        collection: values.mongoCollection,
                        pipeline: JSON.parse(values.mongoPipeline),
                      }
                    : {
                        url: values.apiUrl,
                        method: values.apiMethod || 'GET',
                        headers: values.apiHeaders ? JSON.parse(values.apiHeaders) : {},
                        body: values.apiBody ? JSON.parse(values.apiBody) : undefined,
                      }),
              },
              transformation: {
                mode: 'SCRIPT',
                script: values.transformScript,
              },
              outgoingAuthType: values.outgoingAuthType || 'NONE',
              outgoingAuthConfig: values.outgoingAuthConfig || undefined,
              destinationType: destinationType || 'HTTP_API',
              // Build destination config for non-HTTP delivery types
              ...(destinationType === 'INTERNAL_EVENT'
                ? { destination: { eventType: values.destEventType || '' } }
                : destinationType === 'SQL_WRITE'
                  ? { destination: { query: values.destSqlQuery || '' } }
                  : destinationType === 'MONGODB_WRITE'
                    ? {
                        destination: {
                          collection: values.destCollection || '',
                          operation: values.destOperation || 'insert',
                          ...(values.destOperation === 'upsert' && values.destFilter?.trim()
                            ? { filter: JSON.parse(values.destFilter) }
                            : {}),
                        },
                      }
                    : {}),
              // targetUrl only relevant for HTTP_API
              targetUrl: destinationType === 'HTTP_API' ? values.targetUrl : undefined,
              httpMethod: destinationType === 'HTTP_API' ? values.httpMethod || 'POST' : undefined,
            };

      if (isCreate) {
        return createScheduledJob(payload, orgId!);
      } else {
        const { changes, clearedSecrets } = extractDraftChanges(job || {}, payload);
        const envVarChanges =
          jobMode === 'SCRIPT_JOB'
            ? (() => {
                delete changes.environmentVariables;
                const varRows = (values.environmentVariables || []).map((row: any) => ({
                  key: String(row?.key || '').trim().toUpperCase(),
                  state:
                    row?.value && row.value !== '********'
                      ? ('replaced' as const)
                      : row?.hasValue
                        ? ('stored' as const)
                        : ('unset' as const),
                  pendingValue: row?.value && row.value !== '********' ? String(row.value) : undefined,
                }));
                return buildEnvVarDraftPayload(varRows);
              })()
            : undefined;

        const savePayload = { changes, clearedSecrets, ...(envVarChanges ? { envVarChanges } : {}) };
        if (isLabelOnlyChange(savePayload)) {
          const saved = await saveDraftMutation.mutateAsync({
            ...savePayload,
            expectedDraftVersion: draftState?.draft?.version,
            expectedBaseRevision: draftState?.liveRevision,
          });
          if (saved.conflict) {
            setReviewOpen(true);
            return saved;
          }
          const pub = await publishDraftMutation.mutateAsync({
            expectedRevision: draftState?.liveRevision,
            expectedDraftVersion: saved.draft.version,
          });
          if (pub.conflict) {
            setReviewOpen(true);
            return pub;
          }
          return { ...pub, labelOnlyPublished: true };
        }
        setPendingSavePayload(savePayload);
        setSaveDialogOpen(true);
        return { deferredToDialog: true };
      }
    },
    onSuccess: (res: any) => {
      if (isCreate) {
        message.success('Scheduled job created successfully');
        queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] });
        navigate(`/scheduled-jobs?orgId=${orgId}`);
      } else if (res?.labelOnlyPublished) {
        message.success(`Saved (v${res.revision})`);
      }
    },
    onError: (error: any) => {
      message.error(error.message || `Failed to ${isCreate ? 'create' : 'update'} scheduled job`);
    },
  });

  // Execute mutation
  const executeMutation = useMutation({
    mutationFn: (options?: { dryRun?: boolean; reason?: string }) => executeScheduledJob(id!, orgId!, options),
    onSuccess: (result) => {
      message.success(
        result.dryRun
          ? 'Preview started: it queries and transforms, and does not dispatch or run the script'
          : 'Job execution triggered'
      );
      queryClient.invalidateQueries({ queryKey: ['scheduled-job', id] });
    },
    onError: () => {
      message.error('Failed to trigger job execution');
    },
  });

  const installDepsMutation = useMutation({
    mutationFn: () => installScheduledJobDependencies(id!, orgId!),
    onSuccess: () => {
      message.success('Dependency install started');
      queryClient.invalidateQueries({ queryKey: ['scheduled-job', id] });
    },
    onError: () => {
      message.error('Failed to start dependency install');
    },
  });

  // Indexed by the env var row's form field name, not its key, so both survive
  // reordering while editing. `fetchedEnvVars` tracks whether we've pulled the
  // real value into the form field at all (button becomes unnecessary after);
  // `visibleEnvVars` is just the show/hide state of that same masked input,
  // toggled via its normal eye icon like any other password-style field.
  const [fetchedEnvVars, setFetchedEnvVars] = useState<Record<number, boolean>>({});
  const [visibleEnvVars, setVisibleEnvVars] = useState<Record<number, boolean>>({});
  const [revealingEnvVar, setRevealingEnvVar] = useState<number | null>(null);

  const handleRevealEnvVar = async (fieldName: number, envKey: string) => {
    if (!id || !envKey) return;
    setRevealingEnvVar(fieldName);
    try {
      const { value } = await revealScheduledJobEnvVar(id, envKey, orgId);
      form.setFieldValue(['environmentVariables', fieldName, 'value'], value);
      setFetchedEnvVars((prev) => ({ ...prev, [fieldName]: true }));
      setVisibleEnvVars((prev) => ({ ...prev, [fieldName]: true }));
    } catch (error: any) {
      message.error(error?.message || 'Failed to reveal value');
    } finally {
      setRevealingEnvVar(null);
    }
  };

  // Test data source mutation
  const testDataSourceMutation = useMutation({
    mutationFn: async () => {
      const values = form.getFieldsValue();

      // Build data source config based on type
      let dataSourceConfig: any = { type: dataSourceType };

      if (dataSourceType === 'SQL') {
        dataSourceConfig.query = values.sqlQuery;
        if (sqlConnectionMode === 'STRING' && values.sqlConnectionString && values.sqlConnectionString.trim()) {
          dataSourceConfig.connectionString = values.sqlConnectionString.trim();
        }
        if (sqlConnectionMode === 'FIELDS' && values.sqlHost && values.sqlHost.trim()) {
          dataSourceConfig.host = values.sqlHost.trim();
        }
        if (sqlConnectionMode === 'FIELDS' && values.sqlPort) {
          dataSourceConfig.port = Number(values.sqlPort);
        }
        if (sqlConnectionMode === 'FIELDS' && values.sqlUsername && values.sqlUsername.trim()) {
          dataSourceConfig.username = values.sqlUsername.trim();
        }
        if (sqlConnectionMode === 'FIELDS' && values.sqlPassword) {
          dataSourceConfig.password = values.sqlPassword;
        }
        if (sqlConnectionMode === 'FIELDS' && values.sqlDatabase && values.sqlDatabase.trim()) {
          dataSourceConfig.database = values.sqlDatabase.trim();
        }
      } else if (dataSourceType === 'MONGODB') {
        dataSourceConfig.connectionString = values.mongoConnectionString;
        dataSourceConfig.database = values.mongoDatabase;
        dataSourceConfig.collection = values.mongoCollection;

        // Validate and parse MongoDB pipeline
        try {
          dataSourceConfig.pipeline = JSON.parse(values.mongoPipeline || '[]');
          if (!Array.isArray(dataSourceConfig.pipeline)) {
            throw new Error('MongoDB pipeline must be an array');
          }
        } catch (e) {
          throw new Error(`Invalid MongoDB Pipeline JSON: ${e instanceof Error ? e.message : 'Invalid format'}`);
        }
      } else if (dataSourceType === 'API') {
        dataSourceConfig.url = values.apiUrl;
        dataSourceConfig.method = values.apiMethod || 'GET';

        // Validate and parse API headers
        if (values.apiHeaders && values.apiHeaders.trim()) {
          try {
            dataSourceConfig.headers = JSON.parse(values.apiHeaders);
          } catch (e) {
            throw new Error(`Invalid API Headers JSON: ${e instanceof Error ? e.message : 'Invalid format'}`);
          }
        } else {
          dataSourceConfig.headers = {};
        }

        // Validate and parse API body
        if (values.apiBody && values.apiBody.trim()) {
          try {
            dataSourceConfig.body = JSON.parse(values.apiBody);
          } catch (e) {
            throw new Error(`Invalid API Body JSON: ${e instanceof Error ? e.message : 'Invalid format'}`);
          }
        }
      }

      return await testDataSource(dataSourceConfig, orgId, isCreate ? undefined : id);
    },
    onSuccess: (result) => {
      setTestResult(result);
      setTestModalOpen(true);
      if (result.success) {
        message.success('Data source test successful');
      }
    },
    onError: (error: any) => {
      setTestResult({
        success: false,
        error: error.message || 'Failed to test data source',
        details: error,
      });
      setTestModalOpen(true);
      message.error(error.message || 'Failed to test data source');
    },
  });

  // Initialize default values for new jobs
  useEffect(() => {
    if (isCreate) {
      const defaultTransformScript =
        '// Transform the data\nreturn {\n  date: new Date().toISOString(),\n  data: payload.data\n};';
      setTransformScript(defaultTransformScript);
    }
  }, [isCreate]);

  // Populate form with existing job data
  useEffect(() => {
    if (job) {
      const loadedJobMode: JobMode = job.direction === 'SCRIPT_JOB' ? 'SCRIPT_JOB' : 'SCHEDULED';
      setJobMode(loadedJobMode);
      setDataSourceType(job.dataSource?.type || 'SQL');
      setScheduleType(job.schedule?.type || 'CRON');
      setDestinationType((job as any).destinationType || 'HTTP_API');

      // Set editor states
      setSqlQuery(job.dataSource?.query || '');
      setMongoPipeline(job.dataSource?.pipeline ? JSON.stringify(job.dataSource.pipeline, null, 2) : '');
      setApiHeaders(job.dataSource?.headers ? JSON.stringify(job.dataSource.headers, null, 2) : '');
      setApiBody(job.dataSource?.body ? JSON.stringify(job.dataSource.body, null, 2) : '');
      setTransformScript(loadedJobMode === 'SCRIPT_JOB' ? job.script || '' : job.transformation?.script || '');

      form.setFieldsValue({
        name: job.name,
        type: job.type,
        direction: loadedJobMode,
        description: job.description,
        targetUrl: job.targetUrl,
        httpMethod: job.httpMethod || 'POST',
        isActive: job.isActive !== false,
        cronExpression: job.schedule?.expression,
        timezone: job.schedule?.timezone || 'UTC',
        intervalMs: job.schedule?.intervalMs,
        sqlQuery: job.dataSource?.query,
        sqlConnectionString: job.dataSource?.connectionString || '',
        sqlHost: job.dataSource?.host || job.dataSource?.hostname || '',
        sqlPort: job.dataSource?.port,
        sqlUsername: job.dataSource?.username || job.dataSource?.user || '',
        sqlPassword: job.dataSource?.password || '',
        sqlDatabase: job.dataSource?.database || '',
        mongoConnectionString: job.dataSource?.connectionString || '',
        mongoDatabase: job.dataSource?.database || '',
        mongoCollection: job.dataSource?.collection || '',
        mongoPipeline: job.dataSource?.pipeline ? JSON.stringify(job.dataSource.pipeline, null, 2) : '',
        apiUrl: job.dataSource?.url,
        apiMethod: job.dataSource?.method,
        apiHeaders: job.dataSource?.headers ? JSON.stringify(job.dataSource.headers, null, 2) : '',
        apiBody: job.dataSource?.body ? JSON.stringify(job.dataSource.body, null, 2) : '',
        transformScript: loadedJobMode === 'SCRIPT_JOB' ? job.script || '' : job.transformation?.script || '',
        environmentVariables: (job.environmentVariables || []).map((row: any) => ({
          key: row.key,
          secretKey: row.secretKey,
          hasValue: row.hasValue,
        })),
        runtime: (job as any).runtime || 'VM_SANDBOX',
        dependencies: ((job as any).dependencies || []).map((row: any) => ({
          name: row.name,
          version: row.version,
        })),
        outgoingAuthType: job.outgoingAuthType || 'NONE',
        outgoingAuthConfig: job.outgoingAuthConfig || {},
        // Destination fields
        destEventType: (job as any).destination?.eventType || '',
        destSqlQuery: (job as any).destination?.query || '',
        destCollection: (job as any).destination?.collection || '',
        destOperation: (job as any).destination?.operation || 'insert',
        destFilter: (job as any).destination?.filter ? JSON.stringify((job as any).destination.filter, null, 2) : '',
      });
      const hasFieldConfig = !!(
        job.dataSource?.host ||
        job.dataSource?.hostname ||
        job.dataSource?.port ||
        job.dataSource?.username ||
        job.dataSource?.user ||
        job.dataSource?.database
      );
      if (hasFieldConfig) {
        setSqlConnectionMode('FIELDS');
      } else if (job.dataSource?.connectionString) {
        setSqlConnectionMode('STRING');
      } else {
        setSqlConnectionMode('FIELDS');
      }
    }
  }, [job, form]);

  // Auto-build SQL connection string when fields are provided
  useEffect(() => {
    if (dataSourceType !== 'SQL') return;
    if (sqlConnectionMode !== 'FIELDS') return;
    if (!formSqlHost || !formSqlDatabase) return;

    const portPart = formSqlPort ? `:${formSqlPort}` : '';
    const userPart = formSqlUsername ? encodeURIComponent(formSqlUsername) : '';
    const passPart = formSqlPassword ? `:${encodeURIComponent(formSqlPassword)}` : '';
    const authPart = formSqlUsername ? `${userPart}${passPart}@` : '';
    const connectionString = `mysql://${authPart}${formSqlHost}${portPart}/${formSqlDatabase}`;

    if (formSqlConnectionString !== connectionString) {
      form.setFieldValue('sqlConnectionString', connectionString);
    }
  }, [
    dataSourceType,
    sqlConnectionMode,
    formSqlConnectionString,
    formSqlHost,
    formSqlPort,
    formSqlUsername,
    formSqlPassword,
    formSqlDatabase,
    form,
  ]);

  useUnsavedChangesWarning(hasUnsavedChanges);

  const handleCancel = () => {
    if (!hasUnsavedChanges()) {
      navigate('/scheduled-jobs');
      return;
    }
    Modal.confirm({
      title: 'Discard unsaved changes?',
      content: 'Your edits to this scheduled job have not been saved. Leaving now discards them.',
      okText: 'Discard changes',
      okButtonProps: { danger: true },
      cancelText: 'Keep editing',
      onOk: () => navigate('/scheduled-jobs'),
    });
  };

  const handleSubmit = (values: any) => {
    saveMutation.mutate(values);
  };

  const canTestDataSource = () => {
    const values = form.getFieldsValue();

    if (dataSourceType === 'SQL') {
      return !!values.sqlQuery;
    } else if (dataSourceType === 'MONGODB') {
      return !!(values.mongoConnectionString && values.mongoDatabase && values.mongoCollection && values.mongoPipeline);
    } else if (dataSourceType === 'API') {
      return !!values.apiUrl;
    }

    return false;
  };

  const renderEnvironmentVariables = () => (
    <div>
      <div className="console-row-between-center-spaced">
        <div>
          <Text strong>Environment Variables</Text>
          <Text type="secondary" className="console-caption-block">
            Saved values are encrypted and exposed to the script as {isNodeProcess ? 'process.env.KEY' : 'env.KEY'}.
            Click the eye icon to see and edit a saved value (Super Admin only).
          </Text>
        </div>
      </div>

      <Form.List name="environmentVariables">
        {(fields, { add, remove }) => (
          <Space direction="vertical" size="small" className="console-width-full">
            {fields.map(({ key, name, ...restField }) => {
              const row = form.getFieldValue(['environmentVariables', name]) || {};
              const isFetched = fetchedEnvVars[name];
              const isRevealing = revealingEnvVar === name;
              const draftVar = draftState?.draft?.envVarStates?.find((v) => v.key === String(row.key || '').trim().toUpperCase());
              const varState =
                row.value && row.value !== '********'
                  ? 'replaced'
                  : draftVar?.state || (row.hasValue ? 'stored' : 'unset');
              return (
                <div key={key} className="script-env-var-row">
                  <div style={{ gridColumn: '1 / -1', marginBottom: 4 }}>
                    <StatusBadge
                      label={scriptVarStateLabel(varState)}
                      variant={varState === 'replaced' ? 'warning' : varState === 'stored' ? 'success' : 'neutral'}
                      size="small"
                      showIcon={false}
                    />
                  </div>
                  <Form.Item {...restField} name={[name, 'secretKey']} hidden>
                    <Input />
                  </Form.Item>
                  <Form.Item
                    {...restField}
                    name={[name, 'key']}
                    rules={[
                      { required: true, message: 'Key is required' },
                      {
                        pattern: /^[A-Z_][A-Z0-9_]*$/,
                        message: 'Use env-style keys, e.g. NOVA_DB_PASSWORD',
                      },
                    ]}
                    normalize={(value) =>
                      String(value || '')
                        .trim()
                        .toUpperCase()
                    }
                  >
                    <Input placeholder="NOVA_DB_PASSWORD" />
                  </Form.Item>
                  <Form.Item {...restField} name={[name, 'value']}>
                    <Input.Password
                      autoComplete="new-password"
                      placeholder={row.hasValue ? 'Saved, leave blank to keep' : 'Value'}
                      // Same eye icon does both jobs, so there's never a second,
                      // differently-styled icon next to it: for an unrevealed saved
                      // row, the first click fetches the real value (aria-label says
                      // "Reveal current value" until then); every click after that —
                      // and every click on a value the user is actively typing — is
                      // just the normal password show/hide toggle.
                      iconRender={(visible) =>
                        isRevealing ? (
                          <GatewayIcon name="LoadingOutlined" />
                        ) : visible ? (
                          <GatewayIcon name="EyeOutlined" />
                        ) : (
                          <GatewayIcon name="EyeInvisibleOutlined" />
                        )
                      }
                      visibilityToggle={{
                        visible: !!visibleEnvVars[name],
                        onVisibleChange: (visible) => {
                          if (visible && row.hasValue && !isFetched) {
                            if (!isSuperAdmin) {
                              message.error('Only a Super Admin can reveal saved environment variable values');
                              return;
                            }
                            handleRevealEnvVar(name, row.key);
                            return;
                          }
                          setVisibleEnvVars((prev) => ({ ...prev, [name]: visible }));
                        },
                      }}
                    />
                  </Form.Item>
                  <Button
                    aria-label="Remove environment variable"
                    icon={<GatewayIcon name="DeleteOutlined" />}
                    onClick={() => remove(name)}
                    danger
                  />
                </div>
              );
            })}

            <Button
              type="dashed"
              icon={<GatewayIcon name="PlusOutlined" />}
              onClick={() => add({ key: '', value: '' })}
            >
              Add Variable
            </Button>
          </Space>
        )}
      </Form.List>
    </div>
  );

  const depsStatusTag: Record<string, { variant: StatusBadgeVariant; label: string }> = {
    pending: { variant: 'neutral', label: 'Not installed yet' },
    installing: { variant: 'info', label: 'Installing' },
    installed: { variant: 'success', label: 'Installed' },
    failed: { variant: 'error', label: 'Failed' },
  };

  const renderExecutionMode = () => (
    <Form.Item name="runtime" label="Execution Mode">
      <Segmented
        value={formRuntime}
        onChange={(value) => form.setFieldValue('runtime', value)}
        options={[
          { label: 'Managed Sandbox', value: 'VM_SANDBOX' },
          { label: 'Node.js Process', value: 'NODE_PROCESS' },
        ]}
      />
      <Text type="secondary" className="console-display-block console-type-caption console-margin-top-2">
        {isNodeProcess
          ? 'No code-level restrictions — full require() access, filesystem, and network, and SQL writes if you use your own driver. Only isolated at the OS-process level (a crash or timeout only kills this job, not the gateway). Use for scripts you trust with real write access.'
          : 'Runs inside a restricted JS sandbox with managed helpers (mysql, email, http) — no require(), no filesystem, no shell access, and the mysql helper only allows read-only SELECT/WITH queries. Safer default for report-style scripts.'}
      </Text>
    </Form.Item>
  );

  const renderDependencies = () => {
    const status = job ? depsStatusTag[(job as any).depsStatus] : null;

    return (
      <div>
        <div className="console-row-between-center-spaced">
          <div>
            <Text strong>npm Dependencies</Text>
            <Text type="secondary" className="console-caption-block">
              Declared packages are installed once and available via require() in your script.
            </Text>
          </div>
          {!isCreate && (
            <Space>
              {status && <StatusBadge status={(job as any).depsStatus} label={status.label} variant={status.variant} />}
              <Button
                size="small"
                onClick={() => void handleValidateScriptJob()}
                loading={isValidatingScriptJob}
              >
                Validate
              </Button>
              <Button
                size="small"
                icon={
                  <GatewayIcon
                    name="SyncOutlined"
                    spin={installDepsMutation.isPending || (job as any)?.depsStatus === 'installing'}
                  />
                }
                onClick={() => installDepsMutation.mutate()}
                loading={installDepsMutation.isPending}
              >
                {(job as any)?.depsStatus === 'installed' ? 'Reinstall' : 'Install'}
              </Button>
            </Space>
          )}
        </div>

        {isCreate && <InlineHint>Dependencies install automatically the first time you save this job.</InlineHint>}

        {Array.isArray((job as any)?.depsValidation) && (job as any).depsValidation.length > 0 && (
          <div className="console-margin-bottom-2">
            <Text type="secondary" className="console-caption-block-margin-bottom-1">
              Checked against this server's Node.js runtime
              {(job as any)?.depsNodeVersion ? ` (${(job as any).depsNodeVersion})` : ''}:
            </Text>
            <Space direction="vertical" size={2} className="console-width-full">
              {(job as any).depsValidation.map((dep: { name: string; ok: boolean; error: string | null }) => (
                <Space key={dep.name} size={6} align="start">
                  {dep.ok ? (
                    <GatewayIcon name="CheckCircleOutlined" className="console-text-success" />
                  ) : (
                    <GatewayIcon name="CloseCircleOutlined" className="console-text-error" />
                  )}
                  <Text code className="console-type-caption">
                    {dep.name}
                  </Text>
                  {!dep.ok && dep.error && (
                    <Text type="danger" className="console-type-caption">
                      {dep.error}
                    </Text>
                  )}
                </Space>
              ))}
            </Space>
          </div>
        )}

        {(job as any)?.depsStatus === 'failed' && (job as any)?.depsInstallLog && (
          <Collapse size="small" className="console-margin-bottom-2">
            <Collapse.Panel header={<Text type="danger">View install log</Text>} key="install-log">
              <pre className="console-script-dependency-error-log">{(job as any).depsInstallLog}</pre>
            </Collapse.Panel>
          </Collapse>
        )}

        <Form.List name="dependencies">
          {(fields, { add, remove }) => (
            <Space direction="vertical" size="small" className="console-width-full">
              {fields.map(({ key, name, ...restField }) => (
                <div key={key} className="script-dependency-row">
                  <Form.Item
                    {...restField}
                    name={[name, 'name']}
                    rules={[{ required: true, message: 'Package name is required' }]}
                  >
                    <Input placeholder="axios" />
                  </Form.Item>
                  <Form.Item {...restField} name={[name, 'version']}>
                    <Input placeholder="latest" />
                  </Form.Item>
                  <Button
                    aria-label="Remove dependency"
                    icon={<GatewayIcon name="DeleteOutlined" />}
                    onClick={() => remove(name)}
                    danger
                  />
                </div>
              ))}

              <Button
                type="dashed"
                icon={<GatewayIcon name="PlusOutlined" />}
                onClick={() => add({ name: '', version: 'latest' })}
              >
                Add Package
              </Button>
            </Space>
          )}
        </Form.List>
      </div>
    );
  };

  const renderDataSourceConfig = () => {
    switch (dataSourceType) {
      case 'SQL': {
        const portPart = formSqlPort ? `:${formSqlPort}` : '';
        const userPart = formSqlUsername ? encodeURIComponent(formSqlUsername) : '';
        const passPart = formSqlPassword ? `:${encodeURIComponent(formSqlPassword)}` : '';
        const authPart = formSqlUsername ? `${userPart}${passPart}@` : '';
        const generatedConnectionString =
          formSqlHost && formSqlDatabase ? `mysql://${authPart}${formSqlHost}${portPart}/${formSqlDatabase}` : '';

        return (
          <>
            <div>
              <Text strong className="console-block-margin-bottom-2">
                Connection Method
              </Text>
              <Radio.Group
                value={sqlConnectionMode}
                onChange={(e) => setSqlConnectionMode(e.target.value)}
                buttonStyle="solid"
              >
                <Radio.Button value="STRING">Connection String</Radio.Button>
                <Radio.Button value="FIELDS">Host / Port / Credentials</Radio.Button>
              </Radio.Group>
            </div>

            {sqlConnectionMode === 'STRING' ? (
              <Form.Item
                label="Connection String (optional)"
                name="sqlConnectionString"
                extra="Leave blank to use the platform database."
              >
                <Input size="middle" placeholder="mysql://user:password@host:3306/dbname" />
              </Form.Item>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: spacing[3] }}>
                  <Form.Item label="Host" name="sqlHost">
                    <Input size="middle" placeholder="db.mycompany.com" />
                  </Form.Item>
                  <Form.Item label="Port" name="sqlPort">
                    <Input size="middle" placeholder="3306" type="number" />
                  </Form.Item>
                </div>
                <div className="console-grid-two-gap-3">
                  <Form.Item label="Username" name="sqlUsername">
                    <Input size="middle" placeholder="db_user" />
                  </Form.Item>
                  <Form.Item label="Password" name="sqlPassword">
                    <Input.Password size="middle" placeholder="••••••••" />
                  </Form.Item>
                </div>
                <Form.Item label="Database" name="sqlDatabase">
                  <Input size="middle" placeholder="your_database" />
                </Form.Item>
                <Form.Item label="Generated Connection String">
                  <Input
                    size="middle"
                    value={generatedConnectionString || ''}
                    placeholder="Fill Host and Database to generate"
                    readOnly
                  />
                </Form.Item>
              </>
            )}

            <Form.Item
              label="SQL Query"
              name="sqlQuery"
              rules={[{ required: true, message: 'SQL query is required' }]}
              extra="Use variables: {{config.tenantId}}, {{date.today()}}, {{date.yesterday()}}"
            >
              <Editor
                height="200px"
                language="sql"
                theme={mode === 'dark' ? 'vs-dark' : 'light'}
                value={sqlQuery}
                onChange={(value) => {
                  setSqlQuery(value || '');
                  form.setFieldValue('sqlQuery', value || '');
                }}
                options={{
                  minimap: { enabled: false },
                  fontSize: editorFontSize('body'),
                  lineNumbers: 'on',
                  wordWrap: 'on',
                  automaticLayout: true,
                }}
              />
            </Form.Item>
          </>
        );
      }

      case 'MONGODB':
        return (
          <>
            <Form.Item
              label="Connection String"
              name="mongoConnectionString"
              rules={[{ required: true, message: 'MongoDB connection string is required' }]}
              extra="MongoDB connection string (e.g., mongodb://mongodb:27017/integration_gateway"
            >
              <Input size="middle" placeholder="mongodb://localhost:27017" />
            </Form.Item>
            <div className="console-grid-two-gap-3">
              <Form.Item
                label="Database Name"
                name="mongoDatabase"
                rules={[{ required: true, message: 'Database name is required' }]}
              >
                <Input size="middle" placeholder="your_database" />
              </Form.Item>
              <Form.Item
                label="Collection Name"
                name="mongoCollection"
                rules={[{ required: true, message: 'Collection name is required' }]}
              >
                <Input size="middle" placeholder="orders" />
              </Form.Item>
            </div>
            <Form.Item
              label="Aggregation Pipeline (JSON)"
              name="mongoPipeline"
              rules={[
                { required: true, message: 'Pipeline is required' },
                {
                  validator: (_, value) => {
                    try {
                      if (value) JSON.parse(value);
                      return Promise.resolve();
                    } catch {
                      return Promise.reject('Invalid JSON');
                    }
                  },
                },
              ]}
              extra="Array of aggregation stages with variable support"
            >
              <Editor
                height="200px"
                language="json"
                theme={mode === 'dark' ? 'vs-dark' : 'light'}
                value={mongoPipeline}
                onChange={(value) => {
                  setMongoPipeline(value || '');
                  form.setFieldValue('mongoPipeline', value || '');
                }}
                options={{
                  minimap: { enabled: false },
                  fontSize: editorFontSize('body'),
                  automaticLayout: true,
                }}
              />
            </Form.Item>
          </>
        );

      case 'API':
        return (
          <>
            <Form.Item label="API URL" name="apiUrl" rules={[{ required: true, message: 'API URL is required' }]}>
              <Input size="middle" placeholder="http://localhost:4000/api/v1/analytics" />
            </Form.Item>
            <div className="console-grid-two-gap-3">
              <Form.Item label="HTTP Method" name="apiMethod" initialValue="GET">
                <Select size="middle">
                  <Select.Option value="GET">GET</Select.Option>
                  <Select.Option value="POST">POST</Select.Option>
                  <Select.Option value="PUT">PUT</Select.Option>
                </Select>
              </Form.Item>
            </div>
            <Form.Item
              label="Headers (JSON)"
              name="apiHeaders"
              rules={[
                {
                  validator: (_, value) => {
                    if (!value || value.trim() === '') return Promise.resolve();
                    try {
                      JSON.parse(value);
                      return Promise.resolve();
                    } catch {
                      return Promise.reject('Invalid JSON');
                    }
                  },
                },
              ]}
              extra="Optional request headers"
            >
              <Editor
                height="100px"
                language="json"
                theme={mode === 'dark' ? 'vs-dark' : 'light'}
                value={apiHeaders}
                onChange={(value) => {
                  setApiHeaders(value || '');
                  form.setFieldValue('apiHeaders', value || '');
                }}
                options={{
                  minimap: { enabled: false },
                  fontSize: editorFontSize('body'),
                  automaticLayout: true,
                }}
              />
            </Form.Item>
            <Form.Item
              label="Body (JSON)"
              name="apiBody"
              rules={[
                {
                  validator: (_, value) => {
                    if (!value || value.trim() === '') return Promise.resolve();
                    try {
                      JSON.parse(value);
                      return Promise.resolve();
                    } catch {
                      return Promise.reject('Invalid JSON');
                    }
                  },
                },
              ]}
              extra="Optional request body for POST/PUT requests"
            >
              <Editor
                height="150px"
                language="json"
                theme={mode === 'dark' ? 'vs-dark' : 'light'}
                value={apiBody}
                onChange={(value) => {
                  setApiBody(value || '');
                  form.setFieldValue('apiBody', value || '');
                }}
                options={{
                  minimap: { enabled: false },
                  fontSize: editorFontSize('body'),
                  automaticLayout: true,
                }}
              />
            </Form.Item>
          </>
        );
    }
  };

  return (
    <PageTemplate
      className="scheduled-job-detail-template"
      title={isCreate ? 'Create Scheduled Job' : job?.name || passedTitle || 'Scheduled Job'}
      morphTitle={!isCreate}
      breadcrumb={[
        { label: 'Configuration', path: '/integrations' },
        { label: 'Scheduled Jobs', path: `/scheduled-jobs?orgId=${orgId}` },
        { label: isCreate ? 'New' : job?.name || 'Details' },
      ]}
      dense
      actions={
        <IntegrationHistoryButton
          integrationId={isCreate ? undefined : id}
          label="Change history"
          onRestored={() => queryClient.invalidateQueries({ queryKey: ['scheduled-job', id] })}
        />
      }
    >
      {!isCreate && job && (
        <>
          <IntegrationDraftBanner
            liveRevision={draftState?.liveRevision ?? (job as any)?.liveRevision ?? 1}
            draft={draftState?.draft ?? null}
            isEditMode
            isReadOnly={readOnly}
            isSimulating={simulateDraftMutation.isPending}
            isDiscarding={discardDraftMutation.isPending}
            onSimulate={() => void handleSimulateScheduledDraft()}
            onReviewPublish={() => void handleOpenScheduledReview()}
            onDiscard={() => void handleDiscardScheduledDraft()}
          />
          <div style={{ marginBottom: 'var(--spacing-3)' }}>
            <SegmentedControl
              label="Scheduled job view"
              size="sm"
              value={detailView}
              onChange={(val) => setDetailView(val as 'form' | 'steps')}
            >
              <SegmentedControlItem value="form" label="Form" />
              <SegmentedControlItem value="steps" label="Steps" />
            </SegmentedControl>
          </div>
          {detailView === 'steps' && (
            <EditorStepList
              ariaLabel={jobMode === 'SCRIPT_JOB' ? 'Script job steps' : 'Scheduled data job steps'}
              steps={
                jobMode === 'SCRIPT_JOB'
                  ? buildScheduledScriptSteps(
                      job as Record<string, any>,
                      buildScriptVarRows((job as any)?.environmentVariables || [], draftState?.draft?.envVarStates || []),
                      Array.isArray(executions) && executions[0]
                        ? { status: executions[0].status, elapsedMs: executions[0].durationMs ?? null }
                        : null
                    )
                  : buildScheduledDataSteps(job as Record<string, any>, {
                      durationMs: testResult?.durationMs ?? null,
                      rowsRead: testResult?.rowsRead ?? testResult?.recordsFetched ?? null,
                      rowsPreviewed: testResult?.rowsPreviewed ?? null,
                    })
              }
              onStepAction={(stepId) => {
                if (stepId === 'runtime' && !isCreate) {
                  installDepsMutation.mutate();
                } else if (stepId === 'script' && !isCreate) {
                  void handleValidateScriptJob();
                } else if (stepId === 'run-output' && !isCreate) {
                  executeMutation.mutate({});
                } else {
                  const tabMap: Record<string, string> = {
                    source: 'source',
                    query: 'source',
                    'sample-rows': 'source',
                    shape: 'transformation',
                    destination: 'destination',
                    schedule: 'schedule',
                    'connections-variables': 'transformation',
                  };
                  const target = tabMap[stepId] || 'basic';
                  setDetailView('form');
                  setActiveTabKey(target);
                  focusFirstFieldInPanel(`scheduled-job-panel-${target}`);
                }
              }}
            />
          )}
        </>
      )}
      <Form
        form={form}
        layout="vertical"
        disabled={readOnly}
        onFinish={handleSubmit}
        // The form runs well past one screen; without this a failed required
        // field just turns red somewhere out of sight.
        scrollToFirstError={{ behavior: 'smooth', block: 'center' }}
        onFinishFailed={({ errorFields }) =>
          message.error(
            errorFields.length === 1
              ? 'One field needs attention before this can be saved.'
              : `${errorFields.length} fields need attention before this can be saved.`
          )
        }
        initialValues={{
          direction: 'SCHEDULED',
          httpMethod: 'POST',
          isActive: true,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          apiMethod: 'GET',
          transformScript:
            '// Transform the data\nreturn {\n  date: new Date().toISOString(),\n  data: payload.data\n};',
          outgoingAuthType: 'NONE',
          runtime: 'NODE_PROCESS',
        }}
      >
        <RetainedTabs
          key={id || 'new'}
          ariaLabel="Scheduled job configuration"
          idPrefix="scheduled-job"
          initialKey="basic"
          value={activeTabKey}
          onChange={setActiveTabKey}
          wrap
          items={(() => {
            // Check completion status for progressive disclosure
            const values = form.getFieldsValue();
            const isScriptJob = jobMode === 'SCRIPT_JOB';
            const basicComplete = !!values.name;
            const scheduleComplete = scheduleType === 'CRON' ? !!values.cronExpression : !!values.intervalMs;
            const datasourceComplete = isScriptJob
              ? true
              : dataSourceType === 'SQL'
                ? !!values.sqlQuery
                : dataSourceType === 'MONGODB'
                  ? !!(
                      values.mongoConnectionString &&
                      values.mongoDatabase &&
                      values.mongoCollection &&
                      values.mongoPipeline
                    )
                  : !!values.apiUrl;
            const transformComplete = !!values.transformScript;
            const targetComplete = isScriptJob
              ? true
              : destinationType === 'HTTP_API'
                ? !!values.targetUrl
                : destinationType === 'SQL_WRITE'
                  ? !!values.destSqlQuery
                  : destinationType === 'MONGODB_WRITE'
                    ? !!values.destCollection
                    : true; // INTERNAL_EVENT has no required fields

            return [
              {
                key: 'basic',
                label: 'Basic Info',
                icon: <GatewayIcon name="ThunderboltOutlined" />,
                disabled: false, // First tab always enabled
                children: (
                  <Card className="console-margin-top-2" size="small">
                    <Space direction="vertical" size="middle" className="console-width-full scheduled-job-form">
                      <Form.Item
                        label="Job Name"
                        name="name"
                        rules={[{ required: true, message: 'Job name is required' }]}
                      >
                        <Input size="middle" placeholder="Daily Bills Export" />
                      </Form.Item>

                      {/* A category, not a raw enum: the Runtime control next to it
                          is the real model, so this is the grouping label only. */}
                      <Form.Item label="Category" name="type" extra="Optional. Groups this job in lists.">
                        <Select
                          size="middle"
                          allowClear
                          showSearch
                          placeholder="Choose a category"
                          options={JOB_CATEGORY_OPTIONS}
                        />
                      </Form.Item>

                      <Form.Item
                        label="How it runs"
                        name="direction"
                        extra="Choose whether this job runs a configured pipeline or a full managed script"
                      >
                        <Radio.Group
                          value={jobMode}
                          onChange={(e) => {
                            setJobMode(e.target.value);
                            form.setFieldValue('direction', e.target.value);
                          }}
                          buttonStyle="solid"
                        >
                          <Radio.Button value="SCHEDULED">Scheduled job</Radio.Button>
                          <Radio.Button value="SCRIPT_JOB">Script Job</Radio.Button>
                        </Radio.Group>
                      </Form.Item>

                      <Form.Item label="Description" name="description">
                        <TextArea rows={3} placeholder="Export daily bills to finance system" />
                      </Form.Item>

                      <Form.Item label="Status" name="isActive">
                        <Radio.Group buttonStyle="solid">
                          <Radio.Button value={true}>Active</Radio.Button>
                          <Radio.Button value={false}>Paused</Radio.Button>
                        </Radio.Group>
                      </Form.Item>
                    </Space>
                  </Card>
                ),
              },
              {
                key: 'schedule',
                label: 'Schedule',
                icon: <GatewayIcon name="ClockCircleOutlined" />,
                disabled: !basicComplete, // Requires Basic Info to be complete
                // Force this pane's Form.Items (cronExpression/intervalMs) to mount immediately so
                // form.getFieldsValue() reflects loaded data right away — otherwise editing an existing
                // job keeps Script/Review disabled until the user manually visits this tab once.
                forceRender: true,
                children: (
                  <Card className="console-margin-top-2" size="small">
                    <Space direction="vertical" size="middle" className="console-width-full">
                      <div>
                        <Text strong className="console-block-margin-bottom-2">
                          Schedule Type
                        </Text>
                        <Radio.Group
                          value={scheduleType}
                          onChange={(e) => setScheduleType(e.target.value)}
                          buttonStyle="solid"
                        >
                          <Radio.Button value="CRON">Cron Expression</Radio.Button>
                          <Radio.Button value="INTERVAL">Fixed Interval</Radio.Button>
                        </Radio.Group>
                      </div>

                      {scheduleType === 'CRON' ? (
                        <>
                          <Form.Item name="cronExpression" hidden />
                          <Form.Item name="timezone" hidden />
                          <CronBuilder
                            value={form.getFieldValue('cronExpression')}
                            timezone={form.getFieldValue('timezone')}
                            onChange={(cron) => form.setFieldValue('cronExpression', cron)}
                            onTimezoneChange={(tz) => form.setFieldValue('timezone', tz)}
                          />
                        </>
                      ) : (
                        <Form.Item
                          label="Interval (milliseconds)"
                          name="intervalMs"
                          rules={[
                            { required: scheduleType === 'INTERVAL', message: 'Interval is required' },
                            {
                              type: 'number',
                              min: 60000,
                              message: 'Minimum interval is 60000ms (1 minute)',
                            },
                          ]}
                          extra="Minimum: 60000ms (1 minute)"
                        >
                          <Input type="number" size="middle" placeholder="3600000" addonAfter="ms" />
                        </Form.Item>
                      )}
                    </Space>
                  </Card>
                ),
              },
              ...(!isScriptJob
                ? [
                    {
                      key: 'datasource',
                      label: 'Data Source',
                      icon: <GatewayIcon name="DatabaseOutlined" />,
                      disabled: !basicComplete || !scheduleComplete,
                      children: (
                        <Card className="console-margin-top-2" size="small">
                          <Space direction="vertical" size="middle" className="console-width-full">
                            <div>
                              <Text strong className="console-block-margin-bottom-2">
                                Data Source Type
                              </Text>
                              <Radio.Group
                                value={dataSourceType}
                                onChange={(e) => setDataSourceType(e.target.value)}
                                buttonStyle="solid"
                              >
                                {DATA_SOURCE_TYPES.map((type) => (
                                  <Radio.Button key={type.value} value={type.value}>
                                    <Space>
                                      {type.icon}
                                      {type.label}
                                    </Space>
                                  </Radio.Button>
                                ))}
                              </Radio.Group>
                            </div>

                            {renderDataSourceConfig()}

                            <div className="console-padding-top-2">
                              <InlineHint>
                                Test with the current configuration. Variables are substituted, complex queries may take
                                up to 30 seconds, and the preview returns up to 10 records.
                              </InlineHint>
                              <div className="console-flex-justify-end">
                                <Button
                                  icon={<GatewayIcon name="ExperimentOutlined" />}
                                  onClick={() => testDataSourceMutation.mutate()}
                                  loading={testDataSourceMutation.isPending}
                                  disabled={!canTestDataSource()}
                                  size="middle"
                                >
                                  {testDataSourceMutation.isPending ? 'Testing Connection...' : 'Test Data Source'}
                                </Button>
                              </div>
                            </div>

                            <div>
                              <Text strong>Available variables</Text>
                              <Text type="secondary" className="console-display-block">
                                Use in connection strings, queries, and pipelines.
                              </Text>
                              <ul className="console-margin-top-2-reset-bottom">
                                <li>
                                  <code>{'{{config.tenantId}}'}</code> - Current tenant ID
                                </li>
                                <li>
                                  <code>{'{{date.today()}}'}</code> - Today's date (YYYY-MM-DD)
                                </li>
                                <li>
                                  <code>{'{{date.yesterday()}}'}</code> - Yesterday's date
                                </li>
                                <li>
                                  <code>{'{{date.todayStart()}}'}</code> - Today at 00:00:00 (ISO)
                                </li>
                                <li>
                                  <code>{'{{date.todayEnd()}}'}</code> - Today at 23:59:59 (ISO)
                                </li>
                                <li>
                                  <code>{'{{date.now()}}'}</code> - Current timestamp (ISO)
                                </li>
                                <li>
                                  <code>{'{{env.VAR_NAME}}'}</code> - Environment variable
                                </li>
                              </ul>
                            </div>
                          </Space>
                        </Card>
                      ),
                    },
                  ]
                : []),
              {
                key: 'transformation',
                label: isScriptJob ? 'Script' : 'Transformation',
                icon: <GatewayIcon name="CodeOutlined" />,
                disabled: !basicComplete || !scheduleComplete || !datasourceComplete, // Requires Basic Info, Schedule, and Data Source to be complete
                // Force this pane's transformScript Form.Item to mount immediately so Review & Submit's
                // transformComplete check reflects loaded data right away instead of requiring a manual visit.
                forceRender: true,
                children: (
                  <Card className="console-margin-top-2" size="small">
                    <Space direction="vertical" size="middle" className="console-width-full">
                      {isScriptJob && renderExecutionMode()}

                      <Form.Item
                        label={isScriptJob ? 'Script' : 'Transformation Script'}
                        name="transformScript"
                        rules={[
                          {
                            required: true,
                            message: isScriptJob ? 'Script is required' : 'Transformation script is required',
                          },
                        ]}
                        extra={
                          isScriptJob
                            ? isNodeProcess
                              ? 'Plain Node.js script. Use process.env.KEY for secrets, console.log/console.error for logging, and require() for any package declared below.'
                              : 'JavaScript to run on schedule. Use env.KEY for environment variables.'
                            : 'JavaScript function to transform the query results. Return value will be sent to target URL.'
                        }
                      >
                        <Editor
                          height="300px"
                          language="javascript"
                          theme={mode === 'dark' ? 'vs-dark' : 'light'}
                          value={transformScript}
                          onChange={(value) => {
                            setTransformScript(value || '');
                            form.setFieldValue('transformScript', value || '');
                          }}
                          options={{
                            minimap: { enabled: false },
                            fontSize: editorFontSize('body'),
                            lineNumbers: 'on',
                            wordWrap: 'on',
                            automaticLayout: true,
                          }}
                        />
                      </Form.Item>

                      {isScriptJob && renderEnvironmentVariables()}

                      {isScriptJob && isNodeProcess && renderDependencies()}

                      <div>
                        <Text strong>{isScriptJob ? 'Available helpers' : 'Available context'}</Text>
                        <ul className="console-margin-top-2-reset-bottom">
                          {isScriptJob ? (
                            isNodeProcess ? (
                              <>
                                <li>
                                  <code>require('package')</code> - Any package declared under npm Dependencies
                                </li>
                                <li>
                                  <code>process.env.KEY</code> - Job environment variables and connection credentials
                                </li>
                                <li>
                                  <code>console.log</code>, <code>console.error</code> - Captured into execution logs
                                </li>
                              </>
                            ) : (
                              <>
                                <li>
                                  <code>env.KEY</code> - Job environment variables
                                </li>
                                <li>
                                  <code>http</code>, <code>mysql</code>, <code>email</code> - Managed I/O helpers
                                </li>
                                <li>
                                  <code>date</code>, <code>report</code>, <code>log</code> - Utility helpers
                                </li>
                              </>
                            )
                          ) : (
                            <>
                              <li>
                                <code>payload.data</code> - Query results (array or object)
                              </li>
                              <li>
                                <code>payload.metadata</code> - Job execution metadata
                              </li>
                            </>
                          )}
                        </ul>
                      </div>
                    </Space>
                  </Card>
                ),
              },
              ...(!isScriptJob
                ? [
                    {
                      key: 'target',
                      label: 'Destination',
                      icon: <GatewayIcon name="ApiOutlined" />,
                      disabled: !basicComplete || !scheduleComplete || !datasourceComplete || !transformComplete,
                      children: (
                        <Card className="console-margin-top-2" size="small">
                          <Space direction="vertical" size="middle" className="console-width-full">
                            {/* Destination type selector — matches Data Source Type pattern */}
                            <div>
                              <Text strong className="console-block-margin-bottom-2">
                                Delivery Destination
                              </Text>
                              <Radio.Group
                                value={destinationType}
                                onChange={(e) => setDestinationType(e.target.value as DestinationType)}
                                buttonStyle="solid"
                              >
                                {DESTINATION_TYPES.map((d) => (
                                  <Radio.Button key={d.value} value={d.value}>
                                    {d.label}
                                  </Radio.Button>
                                ))}
                              </Radio.Group>
                              <Text
                                type="secondary"
                                style={{
                                  display: 'block',
                                  marginTop: spacing[2],
                                  fontSize: 'var(--console-type-caption)',
                                }}
                              >
                                {DESTINATION_TYPES.find((d) => d.value === destinationType)?.description}
                              </Text>
                            </div>

                            {/* HTTP_API fields */}
                            {destinationType === 'HTTP_API' && (
                              <>
                                <Form.Item
                                  label="Target URL"
                                  name="targetUrl"
                                  validateTrigger="onBlur"
                                  rules={[
                                    { required: true, message: 'Target URL is required' },
                                    { type: 'url', message: 'Must be a valid URL' },
                                  ]}
                                >
                                  <Input size="middle" placeholder="https://api.finance.com/v1/import" />
                                </Form.Item>
                                <Form.Item label="HTTP Method" name="httpMethod">
                                  <Radio.Group buttonStyle="solid">
                                    <Radio.Button value="POST">POST</Radio.Button>
                                    <Radio.Button value="PUT">PUT</Radio.Button>
                                  </Radio.Group>
                                </Form.Item>
                              </>
                            )}

                            {/* INTERNAL_EVENT fields */}
                            {destinationType === 'INTERNAL_EVENT' && (
                              <>
                                <InlineHint>
                                  The transformed payload will be pushed to the in-process event queue. Other active
                                  integrations subscribed to this event type will receive it.
                                </InlineHint>
                                <Form.Item
                                  label="Event Type"
                                  name="destEventType"
                                  extra="Leave blank to auto-generate (SCHEDULED_JOB_<id>)"
                                >
                                  <Input size="middle" placeholder="PATIENT_QUEUE_SYNC" />
                                </Form.Item>
                              </>
                            )}

                            {/* SQL_WRITE fields */}
                            {destinationType === 'SQL_WRITE' && (
                              <>
                                <InlineHint>
                                  The destination query is executed using the platform SQL connection. Use ?
                                  placeholders for parameterised values.
                                </InlineHint>
                                <Form.Item
                                  label="Destination SQL Query"
                                  name="destSqlQuery"
                                  rules={[{ required: true, message: 'Destination query is required for SQL_WRITE' }]}
                                  extra="e.g. INSERT INTO sync_log (org_id, payload) VALUES (?, ?)"
                                >
                                  <Input.TextArea rows={4} size="middle" placeholder="INSERT INTO sync_log ..." />
                                </Form.Item>
                              </>
                            )}

                            {/* MONGODB_WRITE fields */}
                            {destinationType === 'MONGODB_WRITE' && (
                              <>
                                <InlineHint>
                                  The transformed payload is inserted or upserted into the specified MongoDB collection
                                  using the platform connection.
                                </InlineHint>
                                <Form.Item
                                  label="Collection"
                                  name="destCollection"
                                  rules={[{ required: true, message: 'Collection name is required' }]}
                                >
                                  <Input size="middle" placeholder="partnerhub_queue" />
                                </Form.Item>
                                <Form.Item label="Operation" name="destOperation" initialValue="insert">
                                  <Radio.Group buttonStyle="solid">
                                    <Radio.Button value="insert">Insert</Radio.Button>
                                    <Radio.Button value="upsert">Upsert</Radio.Button>
                                  </Radio.Group>
                                </Form.Item>
                                <Form.Item
                                  noStyle
                                  shouldUpdate={(prev, cur) => prev.destOperation !== cur.destOperation}
                                >
                                  {() =>
                                    form.getFieldValue('destOperation') === 'upsert' ? (
                                      <Form.Item
                                        label="Upsert Filter (JSON)"
                                        name="destFilter"
                                        rules={[
                                          { required: true, message: 'Filter is required for upsert' },
                                          {
                                            validator: (_, v) => {
                                              if (!v) return Promise.resolve();
                                              try {
                                                JSON.parse(v);
                                                return Promise.resolve();
                                              } catch {
                                                return Promise.reject('Invalid JSON');
                                              }
                                            },
                                          },
                                        ]}
                                        extra='e.g. {"patientId": "{{patientId}}"}'
                                      >
                                        <Input.TextArea rows={2} size="middle" placeholder='{"customerId": "..."}' />
                                      </Form.Item>
                                    ) : null
                                  }
                                </Form.Item>
                              </>
                            )}
                          </Space>
                        </Card>
                      ),
                    },
                    {
                      key: 'auth',
                      label: 'Authentication',
                      icon: <GatewayIcon name="LockOutlined" />,
                      disabled:
                        !basicComplete ||
                        !scheduleComplete ||
                        !datasourceComplete ||
                        !transformComplete ||
                        !targetComplete,
                      children: (
                        <Card className="console-margin-top-2" size="small">
                          {destinationType !== 'HTTP_API' ? (
                            <InlineHint>
                              Authentication not required — the selected destination type (
                              {DESTINATION_TYPES.find((d) => d.value === destinationType)?.label}) does not make
                              outbound HTTP requests.
                            </InlineHint>
                          ) : (
                            <AuthenticationFields
                              form={form}
                              uiConfig={uiConfig}
                              selectedAuthType={authType}
                              fieldPrefix={['outgoingAuthConfig']}
                              mode="scheduled"
                              spacing={spacing}
                              authTypeFieldName="outgoingAuthType"
                            />
                          )}
                        </Card>
                      ),
                    },
                  ]
                : []),
              {
                key: 'review',
                label: 'Review & Submit',
                icon: <GatewayIcon name="EyeOutlined" />,
                disabled:
                  !basicComplete || !scheduleComplete || !datasourceComplete || !transformComplete || !targetComplete, // Requires all previous tabs to be complete
                children: (
                  <Card className="console-margin-top-2" size="small">
                    <Space direction="vertical" size="middle" className="console-width-full">
                      <Text type="secondary">
                        Please review all settings before {isCreate ? 'creating' : 'saving'} the scheduled job. You can
                        click on any tab above to make changes.
                      </Text>

                      {/* Basic Info Summary */}
                      <div>
                        <div className="console-flex-center-gap-2-margin-bottom-3">
                          <GatewayIcon name="ThunderboltOutlined" className="console-title-accent" />
                          <Text strong className="console-type-section">
                            Basic Information
                          </Text>
                        </div>
                        <Space direction="vertical" size="small" className="console-width-full-indent-4">
                          <div className="console-flex-gap-2">
                            <Text type="secondary" className="console-label-min-width">
                              Job Name:
                            </Text>
                            <Text strong>{form.getFieldValue('name') || <Text type="secondary">Not set</Text>}</Text>
                          </div>
                          <div className="console-flex-gap-2">
                            <Text type="secondary" className="console-label-min-width">
                              Job Type:
                            </Text>
                            <Text strong>{form.getFieldValue('type') || <Text type="secondary">Not set</Text>}</Text>
                          </div>
                          <div className="console-flex-gap-2">
                            <Text type="secondary" className="console-label-min-width">
                              Status:
                            </Text>
                            <StatusBadge
                              status={form.getFieldValue('isActive') ? 'ACTIVE' : 'PAUSED'}
                              label={form.getFieldValue('isActive') ? 'Active' : 'Paused'}
                              variant={form.getFieldValue('isActive') ? 'success' : 'neutral'}
                            />
                          </div>
                          {form.getFieldValue('description') && (
                            <div className="console-flex-gap-2">
                              <Text type="secondary" className="console-label-min-width">
                                Description:
                              </Text>
                              <Text>{form.getFieldValue('description')}</Text>
                            </div>
                          )}
                        </Space>
                      </div>

                      <Divider className="console-margin-none" />

                      {/* Schedule Summary */}
                      <div>
                        <div className="console-flex-center-gap-2-margin-bottom-3">
                          <GatewayIcon name="ClockCircleOutlined" className="console-title-accent" />
                          <Text strong className="console-type-section">
                            Schedule
                          </Text>
                        </div>
                        <Space direction="vertical" size="small" className="console-width-full-indent-4">
                          <div className="console-flex-gap-2">
                            <Text type="secondary" className="console-label-min-width">
                              Schedule Type:
                            </Text>
                            <Text code>{scheduleType}</Text>
                          </div>
                          {scheduleType === 'CRON' && form.getFieldValue('cronExpression') && (
                            <div className="console-flex-gap-2">
                              <Text type="secondary" className="console-label-min-width">
                                Cron Expression:
                              </Text>
                              <Text strong>
                                <code>{form.getFieldValue('cronExpression')}</code>
                              </Text>
                            </div>
                          )}
                          {scheduleType === 'INTERVAL' && form.getFieldValue('intervalMs') && (
                            <div className="console-flex-gap-2">
                              <Text type="secondary" className="console-label-min-width">
                                Interval:
                              </Text>
                              <Text strong>{form.getFieldValue('intervalMs')}ms</Text>
                            </div>
                          )}
                          {form.getFieldValue('timezone') && (
                            <div className="console-flex-gap-2">
                              <Text type="secondary" className="console-label-min-width">
                                Timezone:
                              </Text>
                              <Text>{form.getFieldValue('timezone')}</Text>
                            </div>
                          )}
                        </Space>
                      </div>

                      {!isScriptJob && (
                        <>
                          <Divider className="console-margin-none" />

                          {/* Data Source Summary */}
                          <div>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: spacing[2],
                                marginBottom: spacing[3],
                              }}
                            >
                              <GatewayIcon name="DatabaseOutlined" className="console-title-accent" />
                              <Text strong className="console-type-section">
                                Data Source
                              </Text>
                            </div>
                            <Space direction="vertical" size="small" className="console-width-full-indent-4">
                              <div className="console-flex-gap-2">
                                <Text type="secondary" className="console-label-min-width">
                                  Source Type:
                                </Text>
                                <Text>{dataSourceType}</Text>
                              </div>
                              {dataSourceType === 'SQL' && (
                                <>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      Connection:
                                    </Text>
                                    {sqlConnectionMode === 'FIELDS' &&
                                    (form.getFieldValue('sqlHost') || form.getFieldValue('sqlDatabase')) ? (
                                      <Text type="secondary">
                                        {form.getFieldValue('sqlHost') || 'host'}
                                        {form.getFieldValue('sqlPort') ? `:${form.getFieldValue('sqlPort')}` : ''} /{' '}
                                        {form.getFieldValue('sqlDatabase') || 'database'}
                                      </Text>
                                    ) : form.getFieldValue('sqlConnectionString') ? (
                                      <Text code className="console-type-caption">
                                        {form.getFieldValue('sqlConnectionString')?.substring(0, 30)}...
                                      </Text>
                                    ) : (
                                      <Text type="secondary">Platform database (default)</Text>
                                    )}
                                  </div>
                                  {form.getFieldValue('sqlQuery') && (
                                    <div className="console-flex-gap-2">
                                      <Text type="secondary" className="console-label-min-width">
                                        SQL Query:
                                      </Text>
                                      <Text type="secondary">
                                        Configured ({form.getFieldValue('sqlQuery').split('\n').length} lines)
                                      </Text>
                                    </div>
                                  )}
                                </>
                              )}
                              {dataSourceType === 'MONGODB' && form.getFieldValue('mongoCollection') && (
                                <>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      Connection:
                                    </Text>
                                    <Text code className="console-type-caption">
                                      {form.getFieldValue('mongoConnectionString')?.substring(0, 30)}...
                                    </Text>
                                  </div>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      Database:
                                    </Text>
                                    <Text strong>{form.getFieldValue('mongoDatabase')}</Text>
                                  </div>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      Collection:
                                    </Text>
                                    <Text strong>{form.getFieldValue('mongoCollection')}</Text>
                                  </div>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      Aggregation:
                                    </Text>
                                    <Text type="secondary">
                                      Configured ({form.getFieldValue('mongoPipeline')?.split('\n').length || 0} lines)
                                    </Text>
                                  </div>
                                </>
                              )}
                              {dataSourceType === 'API' && form.getFieldValue('apiUrl') && (
                                <div className="console-flex-gap-2">
                                  <Text type="secondary" className="console-label-min-width">
                                    API URL:
                                  </Text>
                                  <Text strong>{form.getFieldValue('apiUrl')}</Text>
                                </div>
                              )}
                            </Space>
                          </div>
                        </>
                      )}

                      <Divider className="console-margin-none" />

                      {/* Transformation Summary */}
                      <div>
                        <div className="console-flex-center-gap-2-margin-bottom-3">
                          <GatewayIcon name="CodeOutlined" className="console-title-accent" />
                          <Text strong className="console-type-section">
                            {isScriptJob ? 'Script' : 'Transformation'}
                          </Text>
                        </div>
                        <Space direction="vertical" size="small" className="console-width-full-indent-4">
                          <div className="console-flex-gap-2">
                            <Text type="secondary" className="console-label-min-width">
                              {isScriptJob ? 'Script:' : 'Transform Script:'}
                            </Text>
                            {form.getFieldValue('transformScript') ? (
                              <Text type="secondary">
                                Configured ({form.getFieldValue('transformScript').split('\n').length} lines)
                              </Text>
                            ) : (
                              <Text type="secondary">Not set</Text>
                            )}
                          </div>
                          {isScriptJob && (
                            <div className="console-flex-gap-2">
                              <Text type="secondary" className="console-label-min-width">
                                Env Variables:
                              </Text>
                              <Text type="secondary">
                                {(form.getFieldValue('environmentVariables') || []).filter((row: any) => row?.key)
                                  .length || 0}{' '}
                                configured
                              </Text>
                            </div>
                          )}
                          {isScriptJob && (
                            <div className="console-flex-gap-2">
                              <Text type="secondary" className="console-label-min-width">
                                Execution Mode:
                              </Text>
                              <Text strong>
                                {formRuntime === 'NODE_PROCESS' ? 'Node.js Process' : 'Managed Sandbox'}
                              </Text>
                            </div>
                          )}
                          {isScriptJob && isNodeProcess && (
                            <div className="console-flex-gap-2">
                              <Text type="secondary" className="console-label-min-width">
                                npm Dependencies:
                              </Text>
                              <Text type="secondary">
                                {(form.getFieldValue('dependencies') || []).filter((row: any) => row?.name).length || 0}{' '}
                                configured
                              </Text>
                            </div>
                          )}
                        </Space>
                      </div>

                      {!isScriptJob && (
                        <>
                          <Divider className="console-margin-none" />

                          {/* Destination Summary */}
                          <div>
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: spacing[2],
                                marginBottom: spacing[3],
                              }}
                            >
                              <GatewayIcon name="ApiOutlined" className="console-title-accent" />
                              <Text strong className="console-type-section">
                                Destination
                              </Text>
                            </div>
                            <Space direction="vertical" size="small" className="console-width-full-indent-4">
                              <div className="console-flex-gap-2">
                                <Text type="secondary" className="console-label-min-width">
                                  Delivery Type:
                                </Text>
                                <Text>
                                  {DESTINATION_TYPES.find((d) => d.value === destinationType)?.label || destinationType}
                                </Text>
                              </div>
                              {destinationType === 'HTTP_API' && (
                                <>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      Target URL:
                                    </Text>
                                    <Text strong>
                                      {form.getFieldValue('targetUrl') || <Text type="secondary">Not set</Text>}
                                    </Text>
                                  </div>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      HTTP Method:
                                    </Text>
                                    <Text code>{form.getFieldValue('httpMethod') || 'POST'}</Text>
                                  </div>
                                </>
                              )}
                              {destinationType === 'INTERNAL_EVENT' && (
                                <div className="console-flex-gap-2">
                                  <Text type="secondary" className="console-label-min-width">
                                    Event Type:
                                  </Text>
                                  <Text strong>
                                    {form.getFieldValue('destEventType') || (
                                      <Text type="secondary">Auto-generated</Text>
                                    )}
                                  </Text>
                                </div>
                              )}
                              {destinationType === 'SQL_WRITE' && (
                                <div className="console-flex-gap-2">
                                  <Text type="secondary" className="console-label-min-width">
                                    Destination Query:
                                  </Text>
                                  <Text type="secondary">
                                    {form.getFieldValue('destSqlQuery') ? (
                                      `Configured (${String(form.getFieldValue('destSqlQuery')).split('\n').length} lines)`
                                    ) : (
                                      <Text type="secondary">Not set</Text>
                                    )}
                                  </Text>
                                </div>
                              )}
                              {destinationType === 'MONGODB_WRITE' && (
                                <>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      Collection:
                                    </Text>
                                    <Text strong>
                                      {form.getFieldValue('destCollection') || <Text type="secondary">Not set</Text>}
                                    </Text>
                                  </div>
                                  <div className="console-flex-gap-2">
                                    <Text type="secondary" className="console-label-min-width">
                                      Operation:
                                    </Text>
                                    <Text code>{form.getFieldValue('destOperation') || 'insert'}</Text>
                                  </div>
                                </>
                              )}
                            </Space>
                          </div>

                          <Divider className="console-margin-none" />

                          {/* Authentication Summary — only relevant for HTTP_API */}
                          {destinationType === 'HTTP_API' && (
                            <div>
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: spacing[2],
                                  marginBottom: spacing[3],
                                }}
                              >
                                <GatewayIcon name="LockOutlined" className="console-title-accent" />
                                <Text strong className="console-type-section">
                                  Authentication
                                </Text>
                              </div>
                              <Space direction="vertical" size="small" className="console-width-full-indent-4">
                                <div className="console-flex-gap-2">
                                  <Text type="secondary" className="console-label-min-width">
                                    Auth Type:
                                  </Text>
                                  <Text>{authType || 'NONE'}</Text>
                                </div>
                              </Space>
                            </div>
                          )}
                        </>
                      )}
                    </Space>
                  </Card>
                ),
              },
              ...(!isCreate && job
                ? [
                    {
                      key: 'history',
                      label: 'Execution History',
                      icon: <GatewayIcon name="HistoryOutlined" />,
                      disabled: false, // History tab always enabled when viewing existing job
                      children: (
                        <Card
                          className="console-margin-top-2"
                          size="small"
                          extra={
                            <Button
                              size="small"
                              icon={<GatewayIcon name="ReloadOutlined" />}
                              loading={executionsLoading}
                              onClick={() => refetchExecutions()}
                            >
                              Refresh
                            </Button>
                          }
                        >
                          <ModernTable
                            dataSource={(executions || []).map((log: any, index: number) => ({
                              ...log,
                              key: log._id || log.id || `execution-${index}`,
                            }))}
                            rowKey="key"
                            loading={executionsLoading}
                            size="small"
                            pagination={false}
                            scroll={{ x: 'max-content' }}
                            emptyState={{
                              title: 'No executions yet',
                              description:
                                'Runs appear here once the schedule fires, or immediately after you use Execute Now.',
                            }}
                            columns={[
                              {
                                title: 'Status',
                                dataIndex: 'status',
                                key: 'status',
                                width: 110,
                                render: (status: string) =>
                                  status === 'RUNNING' ? (
                                    <StatusBadge status={status} label="Running" variant="info" />
                                  ) : (
                                    <StatusBadge status={status} />
                                  ),
                              },
                              {
                                title: 'Started',
                                dataIndex: 'startedAt',
                                key: 'startedAt',
                                width: 190,
                                render: (value: string) => (value ? formatDateTime(value) : '—'),
                              },
                              {
                                title: 'Duration',
                                dataIndex: 'durationMs',
                                key: 'durationMs',
                                width: 110,
                                align: 'right' as const,
                                render: (ms: number) =>
                                  typeof ms === 'number'
                                    ? ms >= 1000
                                      ? `${(ms / 1000).toFixed(1)}s`
                                      : `${ms}ms`
                                    : '—',
                              },
                              {
                                title: 'Trigger',
                                dataIndex: 'trigger',
                                key: 'trigger',
                                width: 110,
                                render: (trigger: string) => <Text code>{trigger || 'SCHEDULE'}</Text>,
                              },
                              {
                                title: 'Result',
                                key: 'result',
                                render: (_: unknown, log: any) => {
                                  // Surface the failure reason inline — the whole
                                  // point of this tab is answering "did it work?"
                                  // without a trip to Delivery Logs.
                                  const detail = log?.error?.message || log?.errorMessage || log?.message || null;
                                  if (detail) {
                                    return <Text className="console-type-caption">{String(detail).slice(0, 200)}</Text>;
                                  }
                                  if (typeof log?.recordsFetched === 'number') {
                                    return (
                                      <Text type="secondary" className="console-type-caption">
                                        {log.recordsFetched} record(s) fetched
                                      </Text>
                                    );
                                  }
                                  return (
                                    <Text type="secondary" className="console-type-caption">
                                      —
                                    </Text>
                                  );
                                },
                              },
                            ]}
                          />
                          <Text
                            type="secondary"
                            className="console-type-caption console-display-block console-margin-top-2"
                          >
                            Showing the {Math.min((executions || []).length, 20)} most recent run(s). Full console
                            output for each run is available in Delivery Logs.
                          </Text>
                        </Card>
                      ),
                    },
                  ]
                : []),
            ] as RetainedTabItem[];
          })()}
        />

        {/* Persistent sticky footer — always visible regardless of active tab */}
        <div
          style={{
            position: 'sticky',
            bottom: 0,
            zIndex: 10,
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: spacing[2],
            padding: `${spacing[3]} 0`,
            marginTop: spacing[2],
            borderTop: `1px solid ${cssVar.border.default}`,
            background: cssVar.bg.base,
            boxShadow: token.boxShadowSecondary,
          }}
        >
          <Space direction="vertical" size={4}>
            {!isCreate && !readOnly && (
              <>
                <Text type="secondary" className="console-type-caption">
                  Testing tools
                </Text>
                <Space wrap>
                  <Button
                    size="middle"
                    icon={<GatewayIcon name="PlayCircleOutlined" />}
                    onClick={() => executeMutation.mutate(undefined)}
                    loading={executeMutation.isPending}
                    disabled={!job?.isActive}
                  >
                    Execute Now
                  </Button>
                  <Button
                    size="middle"
                    icon={<GatewayIcon name="ExperimentOutlined" />}
                    onClick={() =>
                      executeMutation.mutate({
                        dryRun: true,
                        reason: 'Manual dry-run from scheduled job detail',
                      })
                    }
                    loading={executeMutation.isPending}
                    disabled={!job?.isActive}
                  >
                    {jobMode === 'SCRIPT_JOB' ? 'Preview run' : TEST_LABELS.previewQueryAndTransform}
                  </Button>
                  {jobMode === 'SCRIPT_JOB' && (
                    <Text type="secondary" className="console-type-caption">
                      {TEST_LABELS.scriptNotExecuted}
                    </Text>
                  )}
                </Space>
              </>
            )}
          </Space>
          <Space wrap>
            <Button size="middle" onClick={handleCancel} disabled={saveMutation.isPending}>
              Cancel
            </Button>
            {!readOnly && (
              <Button
                type="primary"
                size="middle"
                icon={<GatewayIcon name="SaveOutlined" />}
                onClick={() => form.submit()}
                loading={saveMutation.isPending}
                disabled={
                  !form.getFieldValue('name') ||
                  !form.getFieldValue('transformScript') ||
                  (jobMode !== 'SCRIPT_JOB' &&
                    ((destinationType === 'HTTP_API' && !form.getFieldValue('targetUrl')) ||
                      (destinationType === 'SQL_WRITE' && !form.getFieldValue('destSqlQuery')) ||
                      (destinationType === 'MONGODB_WRITE' && !form.getFieldValue('destCollection'))))
                }
              >
                {isCreate ? (jobMode === 'SCRIPT_JOB' ? 'Create Script Job' : 'Create Scheduled Job') : 'Save Changes'}
              </Button>
            )}
          </Space>
        </div>
      </Form>

      {/* Test Data Source Modal */}
      <Modal
        title={
          <Space>
            {testResult?.success ? (
              <GatewayIcon name="CheckCircleOutlined" className="console-text-success" />
            ) : (
              <GatewayIcon name="CloseCircleOutlined" className="console-text-error" />
            )}
            <span>Data Source Test Result</span>
          </Space>
        }
        open={testModalOpen}
        onCancel={() => setTestModalOpen(false)}
        footer={[
          testResult?.success && testResult?.sampleData && (
            <Button
              key="copy"
              icon={<GatewayIcon name="CopyOutlined" />}
              onClick={async () => {
                const copied = await copyTextToClipboard(JSON.stringify(testResult.sampleData, null, 2));
                if (copied) {
                  message.success('Sample data copied to clipboard');
                } else {
                  message.error('Failed to copy to clipboard');
                }
              }}
            >
              Copy Sample Data
            </Button>
          ),
          <Button
            key="retest"
            icon={<GatewayIcon name="ExperimentOutlined" />}
            onClick={() => {
              setTestModalOpen(false);
              testDataSourceMutation.mutate();
            }}
            loading={testDataSourceMutation.isPending}
          >
            Test Again
          </Button>,
          <Button key="close" type="primary" onClick={() => setTestModalOpen(false)}>
            Close
          </Button>,
        ]}
        width={900}
      >
        {testResult && (
          <Space direction="vertical" size="middle" className="console-width-full">
            {testResult.success ? (
              <>
                <div>
                  <StatusBadge status="SUCCESS" label="Connection successful" />
                  {testResult.message && <Text className="console-margin-left-2">{testResult.message}</Text>}
                </div>

                <div>
                  <Text strong>Records Fetched: </Text>
                  <Text code>{testResult.recordsFetched}</Text>
                  {testResult.limitedRecords && <Text type="secondary"> (first 10 records shown)</Text>}
                </div>

                {testResult.sampleData && (
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: spacing[2],
                      }}
                    >
                      <Text strong>Sample Data:</Text>
                      <Button
                        size="small"
                        icon={<GatewayIcon name="CopyOutlined" />}
                        onClick={async () => {
                          const copied = await copyTextToClipboard(JSON.stringify(testResult.sampleData, null, 2));
                          if (copied) {
                            message.success('Copied to clipboard');
                          } else {
                            message.error('Failed to copy to clipboard');
                          }
                        }}
                      >
                        Copy
                      </Button>
                    </div>
                    {Array.isArray(testResult.sampleData) ? (
                      testResult.sampleData.length > 0 ? (
                        <>
                          {/* Try to render as table if records have consistent structure */}
                          {(() => {
                            const firstRecord = testResult.sampleData[0];
                            if (firstRecord && typeof firstRecord === 'object' && !Array.isArray(firstRecord)) {
                              const keys = Object.keys(firstRecord);
                              const allRecordsHaveSameKeys = testResult.sampleData.every(
                                (record: any) =>
                                  record && typeof record === 'object' && Object.keys(record).length === keys.length
                              );

                              if (allRecordsHaveSameKeys && keys.length <= 10) {
                                // Render as table for better readability
                                const columns = keys.slice(0, 8).map((key) => ({
                                  title: key,
                                  dataIndex: key,
                                  key: key,
                                  ellipsis: true,
                                  render: (value: any) => {
                                    if (value === null) return <Text type="secondary">null</Text>;
                                    if (value === undefined) return <Text type="secondary">undefined</Text>;
                                    if (typeof value === 'object') {
                                      return (
                                        <Text code className="console-type-caption">
                                          {JSON.stringify(value)}
                                        </Text>
                                      );
                                    }
                                    return String(value);
                                  },
                                }));

                                return (
                                  <div className="console-margin-top-2">
                                    <ModernTable
                                      dataSource={testResult.sampleData.map((item: any, idx: number) => ({
                                        ...item,
                                        key: idx,
                                      }))}
                                      columns={columns}
                                      size="small"
                                      pagination={false}
                                      scroll={{ x: 'max-content', y: 300 }}
                                      bordered
                                    />
                                    {keys.length > 8 && (
                                      <Text type="secondary" className="console-display-block console-margin-top-2">
                                        Showing the first 8 of {keys.length} columns.
                                      </Text>
                                    )}
                                  </div>
                                );
                              }
                            }

                            // Fall back to JSON view
                            return (
                              <div className="scheduled-test-result-json-frame">
                                <pre className="scheduled-test-result-json">
                                  {JSON.stringify(testResult.sampleData, null, 2)}
                                </pre>
                              </div>
                            );
                          })()}
                        </>
                      ) : (
                        <InlineHint>The query completed successfully but returned no records.</InlineHint>
                      )
                    ) : (
                      <div className="scheduled-test-result-json-frame">
                        <pre className="scheduled-test-result-json">
                          {JSON.stringify(testResult.sampleData, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </>
            ) : (
              <>
                <Banner
                  status="error"
                  title="Connection failed"
                  description={testResult.error || 'An error occurred while testing the data source.'}
                />

                {/* Common error hints */}
                <div className="console-warning-hint">
                  <Text strong className="console-block-margin-bottom-2 console-inline-flex-center-gap-1">
                    <GatewayIcon name="BulbOutlined" /> Common issues
                  </Text>
                  <ul className="console-list-reset-indent-4">
                    {dataSourceType === 'SQL' && (
                      <>
                        <li>Check SQL syntax and table/column names</li>
                        <li>Verify database connection and credentials</li>
                        <li>Ensure query doesn't have syntax errors</li>
                      </>
                    )}
                    {dataSourceType === 'MONGODB' && (
                      <>
                        <li>
                          Verify MongoDB connection string format: <code>mongodb://host:port</code>
                        </li>
                        <li>Check database and collection names are correct</li>
                        <li>Ensure aggregation pipeline is valid JSON array</li>
                        <li>Verify authentication credentials if required</li>
                      </>
                    )}
                    {dataSourceType === 'API' && (
                      <>
                        <li>Verify API endpoint URL is correct and accessible</li>
                        <li>Check headers JSON format is valid</li>
                        <li>Ensure authentication headers are correct</li>
                        <li>Verify the API is responding (not timeout/down)</li>
                      </>
                    )}
                  </ul>
                </div>

                {testResult.details && (
                  <Collapse
                    ghost
                    items={[
                      {
                        key: '1',
                        label: <Text strong>View Technical Details</Text>,
                        children: (
                          <div
                            style={{
                              padding: spacing[2],
                              backgroundColor: cssVar.table.codeBg,
                              border: `1px solid ${colors.neutral[200]}`,
                              borderRadius: token.borderRadius,
                              maxHeight: '200px',
                              overflow: 'auto',
                            }}
                          >
                            <pre className="console-code-caption-reset-wrap">
                              {typeof testResult.details === 'string'
                                ? testResult.details
                                : JSON.stringify(testResult.details, null, 2)}
                            </pre>
                          </div>
                        ),
                      },
                    ]}
                  />
                )}
              </>
            )}
          </Space>
        )}
      </Modal>
      {!isCreate && id && (
        <>
          <SaveChangeDialog
            open={saveDialogOpen}
            onClose={() => setSaveDialogOpen(false)}
            onTestFirst={async (onProgress: (step: SaveFlowProgress) => void): Promise<SaveFlowOutcome> => {
              if (!pendingSavePayload) return { ok: false };
              try {
                onProgress('saving');
                const saved = await saveDraftMutation.mutateAsync({
                  ...pendingSavePayload,
                  expectedDraftVersion: draftState?.draft?.version,
                  expectedBaseRevision: draftState?.liveRevision,
                });
                if (saved.conflict) {
                  setReviewOpen(true);
                  return { ok: false, conflict: true };
                }
                setPendingDraftVersion(saved.draft.version);
                onProgress('testing');
                const sim = await simulateDraftMutation.mutateAsync({});
                if (!sim.passed) return { ok: false, failure: extractFailureDetails(sim) };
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
            }}
            onPublishTested={async (onProgress: (step: SaveFlowProgress) => void): Promise<SaveFlowOutcome> => {
              try {
                onProgress('publishing');
                const pub = await publishDraftMutation.mutateAsync({
                  expectedRevision: draftState?.liveRevision,
                  expectedDraftVersion: pendingDraftVersion ?? draftState?.draft?.version,
                });
                if (pub.conflict) {
                  setReviewOpen(true);
                  return { ok: false, conflict: true };
                }
                message.success(`Published revision v${pub.revision}`);
                setSaveDialogOpen(false);
                setPendingSavePayload(null);
                return { ok: true, revision: pub.revision };
              } catch (err) {
                return {
                  ok: false,
                  failure: {
                    step: 'Publish',
                    reason: err instanceof Error ? err.message : 'Publish failed.',
                    fix: 'Review the draft and try again.',
                  },
                };
              }
            }}
            onSaveAndPublish={async (onProgress: (step: SaveFlowProgress) => void): Promise<SaveFlowOutcome> => {
              if (!pendingSavePayload) return { ok: false };
              try {
                onProgress('saving');
                const saved = await saveDraftMutation.mutateAsync({
                  ...pendingSavePayload,
                  expectedDraftVersion: draftState?.draft?.version,
                  expectedBaseRevision: draftState?.liveRevision,
                });
                if (saved.conflict) {
                  setReviewOpen(true);
                  return { ok: false, conflict: true };
                }
                onProgress('testing');
                const sim = await simulateDraftMutation.mutateAsync({});
                if (!sim.passed) return { ok: false, failure: extractFailureDetails(sim) };
                onProgress('publishing');
                const pub = await publishDraftMutation.mutateAsync({
                  expectedRevision: draftState?.liveRevision,
                  expectedDraftVersion: saved.draft.version,
                });
                if (pub.conflict) {
                  setReviewOpen(true);
                  return { ok: false, conflict: true };
                }
                message.success(`Published revision v${pub.revision}`);
                setSaveDialogOpen(false);
                setPendingSavePayload(null);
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
            }}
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
            onPublish={() => void handlePublishScheduledDraft()}
            onRebase={() => void handleRebaseScheduledDraft()}
            onSimulate={() => void handleSimulateScheduledDraft()}
            onDiscard={() => void handleDiscardScheduledDraft()}
          />
        </>
      )}
    </PageTemplate>
  );
};

export const ScheduledJobDetailRoute = () => {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  if (id === 'new' && searchParams.get('fullForm') !== '1') return <ScheduledGuidedCreateRoute />;
  return <ScheduledJobFullForm />;
};
