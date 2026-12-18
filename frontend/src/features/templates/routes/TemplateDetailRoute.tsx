import { useEffect, useState } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import { Button } from '@astryxdesign/core/Button';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Grid } from '@astryxdesign/core/Grid';
import { MultiSelector } from '@astryxdesign/core/MultiSelector';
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
import { useNotify } from '../../../hooks/useNotify';
import { getTemplateById, createTemplate, updateTemplate } from '../../../services/api';
import { cssVar } from '../../../design-system/utils';
import { withBasePath } from '../../../utils/base-path';

const CATEGORIES = ['EHR', 'PMS', 'BILLING', 'LAB', 'IMAGING', 'OTHER'];
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
const AUTH_TYPES = ['NONE', 'API_KEY', 'BEARER_TOKEN', 'BASIC_AUTH', 'OAUTH'];

const DEFAULT_EVENT_TYPES = [
  'PATIENT_CREATED',
  'PATIENT_UPDATED',
  'PATIENT_DELETED',
  'APPOINTMENT_CREATED',
  'APPOINTMENT_UPDATED',
  'APPOINTMENT_CANCELLED',
  'BILL_CREATED',
  'BILL_UPDATED',
  'PAYMENT_RECEIVED',
  'LAB_RESULT_AVAILABLE',
  'PRESCRIPTION_CREATED',
  'CLINICAL_NOTE_ADDED',
];

const DEFAULT_SCRIPT = `// Transform integration payload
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
  eventType: string[];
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
  eventType: [],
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
  if (form.eventType.length === 0) errors.eventType = 'At least one event type is required';
  if (!form.targetUrl.trim()) errors.targetUrl = 'Target URL is required';
  else {
    try {
      new URL(form.targetUrl);
    } catch {
      errors.targetUrl = 'Must be a valid URL';
    }
  }
  if (!form.httpMethod) errors.httpMethod = 'HTTP method is required';
  if (!form.authType) errors.authType = 'Auth type is required';
  if (!form.timeoutMs) errors.timeoutMs = 'Timeout is required';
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
  const isCreate = !id || id === 'new';

  const [form, setForm] = useState<TemplateForm>(EMPTY_FORM);
  const [errors, setErrors] = useState<Partial<Record<keyof TemplateForm, string>>>({});
  const [headersJson, setHeadersJson] = useState('{}');
  const [authConfigJson, setAuthConfigJson] = useState('{}');
  const [metadataJson, setMetadataJson] = useState('{}');
  const [transformScript, setTransformScript] = useState(DEFAULT_SCRIPT);
  const [isSaving, setIsSaving] = useState(false);

  const { data: template } = useQuery({
    queryKey: ['template', id],
    queryFn: () => (id && id !== 'new' ? getTemplateById(id) : Promise.resolve(null)),
    enabled: Boolean(id && id !== 'new'),
  });

  useEffect(() => {
    if (!template) return;
    setForm({
      name: template.name,
      description: template.description,
      category: template.category,
      eventType: Array.isArray(template.eventType) ? template.eventType : template.eventType ? [template.eventType] : [],
      targetUrl: template.targetUrl || '',
      httpMethod: template.httpMethod || 'POST',
      authType: template.authType || 'API_KEY',
      timeoutMs: template.timeoutMs || 10000,
      retryCount: template.retryCount || 3,
      isActive: template.isActive !== false,
    });
    if (template.headers) setHeadersJson(JSON.stringify(template.headers, null, 2));
    if (template.authConfig) setAuthConfigJson(JSON.stringify(template.authConfig, null, 2));
    if (template.metadata) setMetadataJson(JSON.stringify(template.metadata, null, 2));
    if (template.transformation?.script) setTransformScript(template.transformation.script);
  }, [template]);

  const patch = (change: Partial<TemplateForm>) => {
    setForm((prev) => ({ ...prev, ...change }));
    setErrors((prev) => ({ ...prev, ...Object.fromEntries(Object.keys(change).map((key) => [key, undefined])) }));
  };
  const status = (key: keyof TemplateForm) => (errors[key] ? { type: 'error' as const, message: errors[key] as string } : undefined);

  const handleSubmit = async () => {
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
      const hasScript = Boolean(transformScript && transformScript.trim());
      const templateData = {
        name: form.name,
        description: form.description,
        category: form.category,
        eventType: form.eventType,
        targetUrl: form.targetUrl,
        httpMethod: form.httpMethod,
        authType: form.authType,
        authConfig: authConfig.value,
        headers: headers.value,
        timeoutMs: form.timeoutMs,
        retryCount: form.retryCount,
        transformationMode: hasScript ? 'SCRIPT' : 'NONE',
        transformation: { mode: hasScript ? 'SCRIPT' : 'NONE', script: transformScript },
        isActive: form.isActive,
        metadata: metadata.value,
      };

      if (isCreate) {
        await createTemplate(templateData as any);
        notify.success('Template created successfully');
      } else {
        await updateTemplate(id!, templateData as any);
        notify.success('Template updated successfully');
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

  return (
    <PageTemplate
      title={isCreate ? 'Create Template' : template?.name || passedTitle || 'Edit Template'}
      morphTitle={!isCreate}
      description="Define a reusable integration template for common integrations"
      breadcrumb={[{ label: 'Templates', path: '/templates' }, { label: isCreate ? 'Create' : 'Edit' }]}
      compact
      actions={
        <Stack direction="horizontal" gap={2}>
          <Button label="Back to templates" variant="secondary" onClick={() => navigate('/templates')} />
          <Button label={isCreate ? 'Create template' : 'Save changes'} variant="primary" isLoading={isSaving} onClick={() => void handleSubmit()} />
        </Stack>
      }
    >
      <form noValidate onSubmit={(event) => { event.preventDefault(); void handleSubmit(); }}>
        <Grid columns={{ minWidth: 420, max: 2 }} gap={4} width="100%">
          <Stack gap={3}>
            <Panel title="Basic Information" className="panel">
              <Stack gap={3}>
                <TextInput label="Template name" isRequired placeholder="e.g., Epic EHR Integration" value={form.name} status={status('name')} onChange={(value) => patch({ name: value })} />
                <TextArea label="Description" isRequired placeholder="Describe the purpose of this template..." value={form.description} status={status('description')} onChange={(value) => patch({ description: value })} />
                <Stack direction="horizontal" gap={4} align="end" wrap="wrap">
                  <Selector label="Category" isRequired placeholder="Select category" hasClear value={form.category || null} options={options(CATEGORIES)} status={status('category')} onChange={(value) => patch({ category: value ?? '' })} />
                  <Switch label="Active" value={form.isActive} onChange={(value) => patch({ isActive: value })} />
                </Stack>
                <MultiSelector label="Event types" isRequired placeholder="Select event types" value={form.eventType} options={options(DEFAULT_EVENT_TYPES)} status={status('eventType')} onChange={(value: string[]) => patch({ eventType: value })} />
              </Stack>
            </Panel>

            <Panel title="HTTP Configuration" className="panel">
              <Stack gap={3}>
                <TextInput label="Target URL" isRequired placeholder="https://api.example.com/integration" value={form.targetUrl} status={status('targetUrl')} onChange={(value) => patch({ targetUrl: value })} />
                <Stack direction="horizontal" gap={4} wrap="wrap">
                  <Selector label="HTTP method" isRequired value={form.httpMethod} options={options(HTTP_METHODS)} hasClear={false} onChange={(value) => patch({ httpMethod: value ?? 'POST' })} />
                  <NumberInput label="Timeout (ms)" isRequired min={1000} max={60000} step={1000} value={form.timeoutMs} status={status('timeoutMs')} onChange={(value) => patch({ timeoutMs: value })} />
                </Stack>
                <NumberInput label="Retry count" min={0} max={10} value={form.retryCount} onChange={(value) => patch({ retryCount: value })} />
                <TextArea label="Custom headers (JSON)" description="JSON object with custom HTTP headers" placeholder={'{\n  "Content-Type": "application/json"\n}'} value={headersJson} onChange={setHeadersJson} />
              </Stack>
            </Panel>
          </Stack>

          <Stack gap={3}>
            <Panel title="Authentication" className="panel">
              <Stack gap={3}>
                <Selector label="Authentication type" isRequired value={form.authType} options={options(AUTH_TYPES)} hasClear={false} onChange={(value) => patch({ authType: value ?? 'NONE' })} />
                <TextArea label="Auth configuration (JSON)" description="Configuration depends on auth type (apiKey, token, username/password, etc.)" placeholder={'{\n  "apiKey": "your-key",\n  "headerName": "X-API-Key"\n}'} value={authConfigJson} onChange={setAuthConfigJson} />
              </Stack>
            </Panel>

            <Panel title="Transformation" className="panel">
              <Stack gap={3}>
                <AstryxText as="p" display="block" type="supporting" color="secondary" size="sm">
                  Editor shortcuts: Cmd/Ctrl+F find, Cmd/Ctrl+H replace, Cmd/Ctrl+/ toggle comment, Cmd/Ctrl+D select next occurrence.
                </AstryxText>
                <Collapsible trigger={<AstryxText weight="semibold" size="base">Using lookup tables in scripts</AstryxText>}>
                  <Stack gap={2}>
                    <AstryxText type="supporting" size="sm">
                      Use <code>lookup(sourceCode, mappingType)</code> to translate codes using your configured lookup tables:
                    </AstryxText>
                    <pre
                      style={{
                        background: cssVar.table.codeBg,
                        color: cssVar.text.primary,
                        padding: 'var(--spacing-2)',
                        borderRadius: 4,
                        fontSize: 'var(--console-type-caption)',
                      }}
                    >
                      {`// Simple lookup
externalServiceCode: lookup(payload.serviceCode, 'SERVICE_CODE'),

// With fallback
providerID: lookup(payload.doctorId, 'PROVIDER_ID') || 'UNKNOWN',

// Array mapping
items: payload.items?.map(item => ({
  ...item,
  externalCode: lookup(item.code, 'ITEM_CODE')
}))`}
                    </pre>
                    <a href={withBasePath('/help/lookup-guide', import.meta.env.BASE_URL)} target="_blank" rel="noreferrer">
                      View complete lookup tables guide
                    </a>
                  </Stack>
                </Collapsible>
                <MonacoEditorInput value={transformScript} onChange={setTransformScript} height="400px" />
                <AstryxText type="supporting" color="secondary" size="sm">JavaScript function to transform integration payloads</AstryxText>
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
