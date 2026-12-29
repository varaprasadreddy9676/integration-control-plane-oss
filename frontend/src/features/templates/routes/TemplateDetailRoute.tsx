import { useEffect, useMemo, useState } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Grid } from '@astryxdesign/core/Grid';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text as AstryxText } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigateWithParams } from '../../../utils/navigation';
import { Panel } from '../../../design-system/primitives';
import { MonacoEditorInput } from '../../integrations/components/MonacoEditorInput';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { StatePanel } from '../../../components/common/StatePanel';
import { LoadingState } from '../../../components/common/ConsoleStates';
import { useNotify } from '../../../hooks/useNotify';
import { useTenant } from '../../../app/tenant-context';
import { getAuthUser } from '../../../utils/auth-storage';
import { FEATURES, hasFeatureAccess, OPERATIONS } from '../../../utils/permissions';
import { getEventTypes, getTemplateById, createTemplate, updateTemplate } from '../../../services/api';
import { withBasePath } from '../../../utils/base-path';

const CATEGORIES = ['EHR', 'PMS', 'BILLING', 'LAB', 'IMAGING', 'OTHER'];
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const AUTH_TYPE_OPTIONS = [
  { value: 'NONE', label: 'No sign-in' },
  { value: 'API_KEY', label: 'API key' },
  { value: 'BEARER', label: 'Bearer token' },
  { value: 'BASIC', label: 'Username and password' },
  { value: 'OAUTH2', label: 'OAuth 2.0' },
];
const AUTH_TYPE_ALIASES: Record<string, string> = {
  BEARER_TOKEN: 'BEARER',
  BASIC_AUTH: 'BASIC',
  OAUTH: 'OAUTH2',
};

export function normalizeTemplateAuthType(value?: string | null): string {
  if (!value) return 'API_KEY';
  return AUTH_TYPE_ALIASES[value] || value;
}

export function normalizeTemplateEventType(value: unknown): string {
  if (Array.isArray(value)) {
    const first = value.find((item) => typeof item === 'string' && item.trim());
    return typeof first === 'string' ? first.trim() : '';
  }
  return typeof value === 'string' ? value.trim() : '';
}

const SAMPLE_SCRIPT = `// Transform integration payload
function transform(payload, context) {
  return {
    eventType: context.eventType,
    timestamp: new Date().toISOString(),
    data: payload
  };
}`;

export interface TemplateForm {
  name: string;
  description: string;
  category: string;
  eventType: string;
  targetUrl: string;
  httpMethod: string;
  authType: string;
  timeoutMs: number | null;
  retryCount: number | null;
  isActive: boolean;
}

const EMPTY_FORM: TemplateForm = {
  name: '',
  description: '',
  category: '',
  eventType: '',
  targetUrl: '',
  httpMethod: 'POST',
  authType: 'API_KEY',
  timeoutMs: 10000,
  retryCount: 3,
  isActive: true,
};

/** What must be fixed before a template can be saved. */
export function validateTemplateForm(form: TemplateForm): Partial<Record<keyof TemplateForm, string>> {
  const errors: Partial<Record<keyof TemplateForm, string>> = {};
  if (!form.name.trim()) errors.name = 'Template name is required';
  if (!form.description.trim()) errors.description = 'Description is required';
  if (!form.category) errors.category = 'Category is required';
  if (!form.eventType.trim()) errors.eventType = 'Choose an event';
  if (!form.targetUrl.trim()) errors.targetUrl = 'Target URL is required';
  else {
    try {
      new URL(form.targetUrl);
    } catch {
      errors.targetUrl = 'Must be a valid URL';
    }
  }
  if (!form.httpMethod) errors.httpMethod = 'HTTP method is required';
  if (!form.authType) errors.authType = 'Sign-in method is required';
  if (!form.timeoutMs || form.timeoutMs < 1000 || form.timeoutMs > 60000) {
    errors.timeoutMs = 'Timeout must be between 1 and 60 seconds';
  }
  return errors;
}

/** Parse a JSON object typed into a field; the message names the field when it is not valid. */
export function parseJsonField(text: string, fieldName: string): { value?: Record<string, unknown>; error?: string } {
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { error: `Invalid JSON in ${fieldName} field` };
  }
}

export const TemplateDetailRoute = () => {
  // The name the list passed along, shown until the record loads (title morph target).
  const passedTitle = (useLocation().state as { title?: string } | null)?.title;
  const { id } = useParams();
  const navigate = useNavigateWithParams();
  const queryClient = useQueryClient();
  const notify = useNotify();
  const { orgId } = useTenant();
  const user = getAuthUser();
  const canWrite = hasFeatureAccess(user?.role, FEATURES.TEMPLATES, OPERATIONS.WRITE) && !user?.isPortalSession;
  const isCreate = !id || id === 'new';

  const [form, setForm] = useState<TemplateForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<Record<keyof TemplateForm, string>>>({});
  const [headersJson, setHeadersJson] = useState('{}');
  const [authConfigJson, setAuthConfigJson] = useState('{}');
  const [metadataJson, setMetadataJson] = useState('{}');
  const [useTransformScript, setUseTransformScript] = useState(false);
  const [transformScript, setTransformScript] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const {
    data: template,
    isLoading,
    isError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ['template', id],
    queryFn: () => (id && id !== 'new' ? getTemplateById(id) : Promise.resolve(null)),
    enabled: Boolean(id && id !== 'new'),
  });

  const eventCatalogQuery = useQuery({
    queryKey: ['event-types', orgId],
    queryFn: getEventTypes,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!template) return;
    setForm({
      name: template.name,
      description: template.description,
      category: template.category,
      eventType: normalizeTemplateEventType(template.eventType),
      targetUrl: template.targetUrl || '',
      httpMethod: template.httpMethod || 'POST',
      authType: normalizeTemplateAuthType(template.authType),
      timeoutMs: template.timeoutMs ?? 10000,
      retryCount: template.retryCount ?? 3,
      isActive: template.isActive !== false,
    });
    if (template.headers) setHeadersJson(JSON.stringify(template.headers, null, 2));
    if (template.authConfig) setAuthConfigJson(JSON.stringify(template.authConfig, null, 2));
    if (template.metadata) setMetadataJson(JSON.stringify(template.metadata, null, 2));
    const savedScript = typeof template.transformation?.script === 'string' ? template.transformation.script : '';
    const scriptEnabled = template.transformationMode === 'SCRIPT' && savedScript.trim().length > 0;
    setUseTransformScript(scriptEnabled);
    setTransformScript(scriptEnabled ? savedScript : '');
  }, [template]);

  const patch = (change: Partial<TemplateForm>) => {
    setForm((prev) => ({ ...prev, ...change }));
    setErrors((prev) => ({ ...prev, ...Object.fromEntries(Object.keys(change).map((key) => [key, undefined])) }));
  };
  const status = (key: keyof TemplateForm) => (errors[key] ? { type: 'error' as const, message: errors[key] as string } : undefined);

  const handleSubmit = async () => {
    if (!canWrite) return;
    const found = validateTemplateForm(form);
    setErrors(found);
    if (Object.keys(found).length) return;

    const headers = parseJsonField(headersJson, 'Headers');
    const authConfig = parseJsonField(authConfigJson, 'Auth Config');
    const metadata = parseJsonField(metadataJson, 'Metadata');
    const jsonProblem = headers.error || authConfig.error || metadata.error;
    if (jsonProblem) {
      notify.error(jsonProblem);
      return;
    }

    setIsSaving(true);
    try {
      const hasScript = useTransformScript && Boolean(transformScript.trim());
      const templateData = {
        name: form.name,
        description: form.description,
        category: form.category,
        eventType: form.eventType.trim(),
        targetUrl: form.targetUrl,
        httpMethod: form.httpMethod,
        authType: normalizeTemplateAuthType(form.authType),
        authConfig: authConfig.value,
        headers: headers.value,
        timeoutMs: form.timeoutMs,
        retryCount: form.retryCount,
        transformationMode: hasScript ? 'SCRIPT' : 'NONE',
        transformation: { mode: hasScript ? 'SCRIPT' : 'NONE', script: hasScript ? transformScript : '' },
        isActive: form.isActive,
        metadata: metadata.value,
      };

      if (isCreate) {
        await createTemplate(templateData as any);
        notify.success('Template created');
      } else {
        await updateTemplate(id!, templateData as any);
        notify.success('Template updated');
      }

      queryClient.invalidateQueries({ queryKey: ['templates'] });
      navigate('/templates');
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Failed to save template');
    } finally {
      setIsSaving(false);
    }
  };

  const options = (values: string[]) => values.map((value) => ({ value, label: value }));
  const catalogEventTypes = eventCatalogQuery.data ?? [];
  const eventOptions = useMemo(() => {
    const unique = new Set(catalogEventTypes);
    if (form.eventType) unique.add(form.eventType);
    return Array.from(unique).map((value) => ({ value, label: value }));
  }, [catalogEventTypes, form.eventType]);
  const authOptions = useMemo(() => {
    const known = new Set(AUTH_TYPE_OPTIONS.map((item) => item.value));
    if (form.authType && !known.has(form.authType)) {
      return [...AUTH_TYPE_OPTIONS, { value: form.authType, label: form.authType }];
    }
    return AUTH_TYPE_OPTIONS;
  }, [form.authType]);

  const headerProps = {
    title: isCreate ? 'Create Template' : template?.name || passedTitle || 'Edit Template',
    morphTitle: !isCreate,
    description: 'Define a reusable integration template for common integrations',
    breadcrumb: [{ label: 'Templates', path: '/templates' }, { label: isCreate ? 'Create' : 'Edit' }],
    compact: true,
  };

  if (!isCreate && isLoading) {
    return (
      <PageTemplate {...headerProps}>
        <LoadingState />
      </PageTemplate>
    );
  }

  if (!isCreate && isError) {
    return (
      <PageTemplate {...headerProps}>
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Could not load this template"
          description="Nothing was changed. Check your connection and try again."
          actions={<Button label="Try again" variant="secondary" isLoading={isFetching} onClick={() => void refetch()} />}
        />
      </PageTemplate>
    );
  }

  if (isCreate && !canWrite) {
    return (
      <PageTemplate {...headerProps}>
        <StatePanel
          glyph="searching"
          tone="neutral"
          title="Access restricted"
          description="You do not have permission to create templates."
          actions={<Button label="Back to templates" variant="secondary" onClick={() => navigate('/templates')} />}
        />
      </PageTemplate>
    );
  }

  return (
    <PageTemplate
      {...headerProps}
      actions={
        <Stack direction="horizontal" gap={2} wrap="wrap">
          <Button label="Back to templates" variant="secondary" onClick={() => navigate('/templates')} />
          {canWrite && (
            <Button label={isCreate ? 'Create template' : 'Save changes'} variant="primary" isLoading={isSaving} onClick={() => void handleSubmit()} />
          )}
        </Stack>
      }
    >
      <form noValidate onSubmit={(event) => { event.preventDefault(); void handleSubmit(); }}>
        <Grid columns={{ minWidth: 260, max: 2 }} gap={4} width="100%">
          <Stack gap={3}>
            <Panel title="Basic Information" className="panel">
              <Stack gap={3}>
                <TextInput label="Template name" isRequired placeholder="e.g., Epic EHR Integration" value={form.name} status={status('name')} onChange={(value) => patch({ name: value })} />
                <TextArea label="Description" isRequired placeholder="Describe the purpose of this template..." value={form.description} status={status('description')} onChange={(value) => patch({ description: value })} />
                <Stack direction="horizontal" gap={4} align="end" wrap="wrap">
                  <Selector label="Category" isRequired placeholder="Select category" hasClear value={form.category || null} options={options(CATEGORIES)} status={status('category')} onChange={(value) => patch({ category: value ?? '' })} />
                  <Switch label="Turned on" value={form.isActive} isDisabled={!canWrite} onChange={(value) => patch({ isActive: value })} />
                </Stack>
                {eventOptions.length > 0 ? (
                  <Selector
                    label="Event type"
                    isRequired
                    placeholder="Choose an event from the Event Catalog"
                    description="Saved as a single event so new integrations match reliably."
                    hasClear
                    value={form.eventType || null}
                    options={eventOptions}
                    status={status('eventType')}
                    onChange={(value) => patch({ eventType: value ?? '' })}
                  />
                ) : (
                  <TextInput
                    label="Event type"
                    isRequired
                    placeholder="e.g., PATIENT_CREATED"
                    description={
                      eventCatalogQuery.isError
                        ? 'Could not load the Event Catalog. Enter one event name or try again.'
                        : 'No events are in the Event Catalog yet. Enter one event name.'
                    }
                    value={form.eventType}
                    status={status('eventType')}
                    onChange={(value) => patch({ eventType: value })}
                  />
                )}
                {eventCatalogQuery.isError && (
                  <Button label="Retry loading events" variant="ghost" size="sm" onClick={() => void eventCatalogQuery.refetch()} />
                )}
              </Stack>
            </Panel>

            <Panel title="HTTP Configuration" className="panel">
              <Stack gap={3}>
                <TextInput label="Target URL" isRequired placeholder="https://api.example.com/integration" value={form.targetUrl} status={status('targetUrl')} onChange={(value) => patch({ targetUrl: value })} />
                <Stack direction="horizontal" gap={4} wrap="wrap">
                  <Selector label="HTTP method" isRequired value={form.httpMethod} options={options(HTTP_METHODS)} hasClear={false} onChange={(value) => patch({ httpMethod: value ?? 'POST' })} />
                  <NumberInput
                    label="Timeout (seconds)"
                    isRequired
                    description="How long to wait for a reply (1 to 60 seconds)."
                    min={1}
                    max={60}
                    step={1}
                    value={form.timeoutMs == null ? null : Math.round(form.timeoutMs / 1000)}
                    status={status('timeoutMs')}
                    onChange={(seconds) => patch({ timeoutMs: seconds == null ? null : seconds * 1000 })}
                  />
                </Stack>
                <NumberInput
                  label="Retries after a failure"
                  description="0 means do not retry."
                  min={0}
                  max={10}
                  value={form.retryCount}
                  onChange={(value) => patch({ retryCount: value })}
                />
                <TextArea label="Custom headers (JSON)" description="JSON object with custom HTTP headers" placeholder={'{\n  "Content-Type": "application/json"\n}'} value={headersJson} onChange={setHeadersJson} />
              </Stack>
            </Panel>
          </Stack>

          <Stack gap={3}>
            <Panel title="Authentication" className="panel">
              <Stack gap={3}>
                <Selector label="Sign-in method" isRequired value={form.authType} options={authOptions} hasClear={false} onChange={(value) => patch({ authType: value ?? 'NONE' })} />
                <TextArea label="Auth configuration (JSON)" description="Credentials depend on the sign-in method (apiKey, token, username/password, etc.)" placeholder={'{\n  "apiKey": "your-key",\n  "headerName": "X-API-Key"\n}'} value={authConfigJson} onChange={setAuthConfigJson} />
              </Stack>
            </Panel>

            <Panel title="Transformation" className="panel">
              <Stack gap={3}>
                <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap">
                  <Switch
                    label="Run a script on each request"
                    value={useTransformScript}
                    isDisabled={!canWrite}
                    onChange={setUseTransformScript}
                  />
                  {useTransformScript && !transformScript.trim() && canWrite && (
                    <Button label="Insert sample script" variant="ghost" size="sm" onClick={() => setTransformScript(SAMPLE_SCRIPT)} />
                  )}
                </Stack>
                {!useTransformScript ? (
                  <AstryxText as="p" display="block" type="supporting" color="secondary" size="sm">
                    Requests are forwarded as received. Turn on the script option only if you need to reshape them.
                  </AstryxText>
                ) : (
                  <>
                    <AstryxText as="p" display="block" type="supporting" color="secondary" size="sm">
                      Editor shortcuts: Cmd/Ctrl+F find, Cmd/Ctrl+H replace, Cmd/Ctrl+/ toggle comment, Cmd/Ctrl+D select next occurrence.
                    </AstryxText>
                    <Collapsible defaultIsOpen={false} trigger={<AstryxText weight="semibold" size="base">Using lookup tables in scripts</AstryxText>}>
                      <Stack gap={2}>
                        <AstryxText type="supporting" size="sm">
                          Use <AstryxText as="span" type="code">lookup(sourceCode, mappingType)</AstryxText> to translate codes using your configured lookup tables:
                        </AstryxText>
                        <CodeBlock
                          language="javascript"
                          hasLineNumbers={false}
                          isWrapped
                          code={`// Simple lookup
externalServiceCode: lookup(payload.serviceCode, 'SERVICE_CODE'),

// With fallback
providerID: lookup(payload.doctorId, 'PROVIDER_ID') || 'UNKNOWN',

// Array mapping
items: payload.items?.map(item => ({
  ...item,
  externalCode: lookup(item.code, 'ITEM_CODE')
}))`}
                        />
                        <a href={withBasePath('/help/lookup-guide', import.meta.env.BASE_URL)} target="_blank" rel="noreferrer">
                          View complete lookup tables guide
                        </a>
                      </Stack>
                    </Collapsible>
                    <MonacoEditorInput value={transformScript} onChange={setTransformScript} height="25rem" />
                    <AstryxText type="supporting" color="secondary" size="sm">JavaScript function to transform integration payloads</AstryxText>
                  </>
                )}
              </Stack>
            </Panel>

            <Panel title="Metadata (Optional)" className="panel">
              <TextArea label="Template metadata (JSON)" description="Additional metadata like vendor, documentation links, format, etc." placeholder={'{\n  "vendor": "Epic Systems",\n  "documentation": "https://..."\n}'} value={metadataJson} onChange={setMetadataJson} />
            </Panel>
          </Stack>
        </Grid>
      </form>
    </PageTemplate>
  );
};
