import { useMemo, useState } from 'react';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Divider } from '@astryxdesign/core/Divider';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { Text as AstryxText } from '@astryxdesign/core/Text';
import { useQuery } from '@tanstack/react-query';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { QuickSetupSection } from '../components/QuickSetupSection';
import { FilterBar } from '../../../components/common/FilterBar';
import { SearchInput } from '../../../components/common/ListControls';
import { StatusBadge } from '../../../components/common/StatusBadge';
import { LoadingState } from '../../../components/common/ConsoleStates';
import { StatePanel } from '../../../components/common/StatePanel';
import { getTemplates, createIntegrationFromTemplate } from '../../../services/api';
import { getAuthUser } from '../../../utils/auth-storage';
import { FEATURES, hasFeatureAccess, OPERATIONS } from '../../../utils/permissions';
import type { IntegrationTemplate } from '../../../mocks/types';
import { useNotify } from '../../../hooks/useNotify';
import { useNavigateWithParams } from '../../../utils/navigation';
import { markMorphSource } from '../../../design-system/view-transition';
import { prefetchDetailRoute } from '../../../app/route-prefetch';
import { RowTable } from '../../../components/common/RowTable';

interface BodyParam {
  field: string;
  default: string;
}

/** The first thing to fix before an integration can be made from a template, or null when it is ready. */
export function firstTemplateProblem(
  template: IntegrationTemplate,
  overrides: Record<string, any>,
  placeholderValues: Record<string, string>,
  bodyParams: BodyParam[]
): string | null {
  if (!overrides.name?.trim()) return 'Please provide a integration name.';

  const placeholders = template.metadata?.placeholders;
  if (placeholders?.BODY_PARAMS) {
    if (bodyParams.length === 0) return 'Please add at least one body parameter';
    if (bodyParams.some((p) => !p.field?.trim())) return 'All body parameters must have a field name';
  }

  // BODY_PARAMS is handled by the parameter builder above.
  const missing = Object.keys(placeholders || {}).filter((key) => key !== 'BODY_PARAMS' && !placeholderValues[key]?.trim());
  if (missing.length > 0) return `Please fill in all required placeholders: ${missing.join(', ')}`;

  const urlPattern = /^https?:\/\/.+/i;
  if (overrides.targetUrl && !overrides.targetUrl.includes('{{') && !urlPattern.test(overrides.targetUrl)) return 'Enter a valid HTTP/HTTPS target URL.';
  if (overrides.timeoutMs && (overrides.timeoutMs < 500 || overrides.timeoutMs > 60000)) return 'Timeout must be between 500 and 60000 ms.';
  if (overrides.retryCount !== undefined && (overrides.retryCount < 0 || overrides.retryCount > 10)) return 'Retry count must be between 0 and 10.';
  return null;
}

export const TemplatesRoute = () => {
  const navigate = useNavigateWithParams();
  const user = getAuthUser();
  const canWriteTemplate = hasFeatureAccess(user?.role, FEATURES.TEMPLATES, OPERATIONS.WRITE) && !user?.isPortalSession;
  const canCreateIntegration =
    hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && !user?.isPortalSession;
  const {
    data: templates = [],
    isLoading,
    isError,
    isFetching,
    refetch,
  } = useQuery({ queryKey: ['templates'], queryFn: getTemplates, staleTime: 60_000 });

  const [searchTerm, setSearchTerm] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<string | undefined>();
  const [selectedTemplate, setSelectedTemplate] = useState<IntegrationTemplate | null>(null);
  const [createModalVisible, setCreateModalVisible] = useState(false);
  const [createLoading, setCreateLoading] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, any>>({});
  const [placeholderValues, setPlaceholderValues] = useState<Record<string, string>>({});
  const [bodyParams, setBodyParams] = useState<Array<{ field: string; default: string }>>([]);
  const notify = useNotify();

  const categories = useMemo(() => {
    if (!Array.isArray(templates)) return [];
    return [...new Set(templates.map((t) => t.category))];
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    if (!Array.isArray(templates)) return [];
    return templates.filter((template) => {
      const matchesSearch =
        !searchTerm ||
        template.name?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        template.description?.toLowerCase().includes(searchTerm.toLowerCase()) ||
        template.metadata?.vendor?.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesCategory = !categoryFilter || template.category === categoryFilter;
      return matchesSearch && matchesCategory;
    });
  }, [templates, searchTerm, categoryFilter]);

  const handleCreateFromTemplate = async (template: IntegrationTemplate) => {
    setSelectedTemplate(template);
    setCreateModalVisible(true);

    // Initialize overrides with template defaults
    setOverrides({
      name: `${template.name} Integration`,
      targetUrl: template.targetUrl || '',
      httpMethod: template.httpMethod || 'POST',
      timeoutMs: template.timeoutMs || 30000,
      retryCount: template.retryCount !== undefined ? template.retryCount : 3,
      eventType: template.eventType || '',
      scope: 'ENTITY_ONLY',
      outgoingAuthType: template.authType || 'NONE',
      outgoingAuthConfig: template.authConfig || {},
      transformationMode: template.transformationMode || null,
      transformation: template.transformation || {},
      actions: template.actions || null,
    });

    // Initialize placeholder values (empty - user will fill them in)
    const placeholders: Record<string, string> = {};
    if (template.metadata?.placeholders) {
      Object.keys(template.metadata.placeholders).forEach((key) => {
        placeholders[key] = '';
      });
    }
    setPlaceholderValues(placeholders);

    // Initialize body params with default example if BODY_PARAMS placeholder exists
    if (template.metadata?.placeholders?.BODY_PARAMS) {
      // Try to get default from first example
      const firstExample = template.metadata.examples?.[0];
      if (firstExample && (firstExample as any).bodyParams) {
        try {
          const parsedParams = JSON.parse((firstExample as any).bodyParams);
          setBodyParams(parsedParams);
        } catch {
          // Fallback to 3 empty params
          setBodyParams([
            { field: '', default: '' },
            { field: '', default: '' },
            { field: '', default: '' },
          ]);
        }
      } else {
        setBodyParams([
          { field: '', default: '' },
          { field: '', default: '' },
          { field: '', default: '' },
        ]);
      }
    } else {
      setBodyParams([]);
    }
  };

  const handleCreateIntegration = async () => {
    if (!selectedTemplate) return;

    const problem = firstTemplateProblem(selectedTemplate, overrides, placeholderValues, bodyParams);
    if (problem) {
      notify.warning(problem);
      return;
    }

    try {
      setCreateLoading(true);

      // Prepare placeholders with BODY_PARAMS serialization if needed
      const finalPlaceholders = { ...placeholderValues };

      // If template has BODY_PARAMS placeholder, serialize the bodyParams array
      if (selectedTemplate.metadata?.placeholders?.BODY_PARAMS) {
        finalPlaceholders.BODY_PARAMS = JSON.stringify(bodyParams);
      }

      // Prepare payload with placeholders
      const payload = {
        templateId: selectedTemplate.id,
        overrides: {
          ...overrides,
          isActive: false,
          placeholders: finalPlaceholders,
        },
      };

      const integration = await createIntegrationFromTemplate(payload);

      notify.success('Integration created turned off. Review its settings and turn it on when ready.');
      setCreateModalVisible(false);
      setSelectedTemplate(null);
      setOverrides({});
      setPlaceholderValues({});
      setBodyParams([]);
      navigate(`/integrations/${integration.id}`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
      notify.error(`Failed to create integration: ${errorMessage}`);
    } finally {
      setCreateLoading(false);
    }
  };

  const closeCreate = () => {
    setCreateModalVisible(false);
    setSelectedTemplate(null);
    setOverrides({});
    setPlaceholderValues({});
    setBodyParams([]);
  };

  const templateColumns = [
    {
      key: 'name',
      header: 'Template',
      width: 'minmax(0, 2fr)',
      render: (template: IntegrationTemplate) => (
        <Stack gap={0}>
          <strong data-template-name>{template.name}</strong>
          <AstryxText type="supporting" color="secondary">{template.description}</AstryxText>
          {template.metadata?.vendor && <AstryxText type="supporting" color="secondary">{template.metadata.vendor}</AstryxText>}
        </Stack>
      ),
    },
    { key: 'category', header: 'Category', render: (template: IntegrationTemplate) => <StatusBadge label={template.category} variant="info" /> },
    { key: 'eventType', header: 'Event', width: 'minmax(0, 1.5fr)', render: (template: IntegrationTemplate) => (template.eventType ? <AstryxText type="code" maxLines={1} hasTruncateTooltip><code>{template.eventType}</code></AstryxText> : <AstryxText>—</AstryxText>) },
    {
      key: 'status',
      header: 'Status',
      width: '6rem',
      render: (template: IntegrationTemplate) =>
        template.isActive ? (
          <StatusBadge label="On" variant="success" size="small" />
        ) : (
          <StatusBadge label="Off" variant="neutral" size="small" />
        ),
    },
    {
      key: 'actions',
      header: 'Actions',
      width: '11rem',
      render: (template: IntegrationTemplate) => (
        <Stack direction="horizontal" gap={1} wrap="wrap">
          {canWriteTemplate && (
            <span onMouseEnter={() => prefetchDetailRoute('template')} onFocus={() => prefetchDetailRoute('template')}>
              <Button
                label="Edit"
                variant="ghost"
                size="sm"
                aria-label={`Edit ${template.name}`}
                onClick={(event) => {
                  markMorphSource(event.currentTarget.closest('[role="row"]')?.querySelector<HTMLElement>('[data-template-name]') ?? null);
                  navigate(`/templates/${template.id}`, { state: { title: template.name } });
                }}
              />
            </span>
          )}
          {canCreateIntegration && (
            <Button label="Use template" variant="secondary" size="sm" aria-label={`Use template ${template.name}`} onClick={() => handleCreateFromTemplate(template)} />
          )}
        </Stack>
      ),
    },
  ];

  const placeholderEntries = Object.entries(selectedTemplate?.metadata?.placeholders || {});

  return (
    <PageTemplate
      className="templates-list-template"
      title="Templates"
      description="Connect a common service in one step, or start from your organization's own templates."
      compact
      actions={
        <Stack direction="horizontal" gap={2} wrap="wrap">
          <Button label="Refresh templates" variant="secondary" onClick={() => void refetch()} />
          {canWriteTemplate && (
            <Button label="Create template" variant="primary" onClick={() => navigate('/templates/new')} />
          )}
        </Stack>
      }
    >
      <QuickSetupSection />

      <FilterBar
        rightSlot={
          <Stack direction="horizontal" gap={2} align="center">
            <AstryxText type="supporting" color="secondary">{filteredTemplates.length} of {templates.length} templates</AstryxText>
            <Button label="Reset" variant="ghost" onClick={() => { setSearchTerm(''); setCategoryFilter(undefined); }} />
          </Stack>
        }
      >
        <SearchInput value={searchTerm} onChange={setSearchTerm} label="Search templates" placeholder="Search templates..." width={250} />
        <Selector label="Filter templates by category" isLabelHidden placeholder="Category" hasClear value={categoryFilter ?? null} onChange={(value) => setCategoryFilter(value ?? undefined)} options={categories.map((cat) => ({ value: cat, label: cat }))} />
      </FilterBar>

      <div className="console-padding-y-3">
        {isLoading ? (
          <LoadingState />
        ) : isError ? (
          <StatePanel
            glyph="disrupted"
            tone="critical"
            title="Could not load templates"
            description="Nothing was changed. Check your connection and try again."
            actions={<Button label="Try again" variant="secondary" isLoading={isFetching} onClick={() => void refetch()} />}
          />
        ) : filteredTemplates.length === 0 ? (
          <StatePanel
            size="compact"
            glyph="searching"
            title={templates.length === 0 ? 'No templates available' : 'No matching templates'}
            description={templates.length === 0 ? undefined : 'Adjust the search or category filter.'}
          />
        ) : (
          <RowTable<IntegrationTemplate> label="Templates" columns={templateColumns} rows={filteredTemplates} rowKey={(t) => String(t.id)} />
        )}
      </div>

      {/* Create integration from template */}
      <Dialog isOpen={createModalVisible} onOpenChange={(open) => { if (!open && !createLoading) closeCreate(); }} aria-label={`Create event rule from ${selectedTemplate?.name ?? 'template'}`} purpose="form" width={700}>
        {selectedTemplate && (
          <Stack gap={3} padding={4}>
            <AstryxText type="large">{`Create event rule from: ${selectedTemplate.name}`}</AstryxText>

            <Stack gap={2}>
              <AstryxText weight="semibold">Template information</AstryxText>
              <AstryxText as="p" display="block">{selectedTemplate.description}</AstryxText>
              <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
                <StatusBadge label={selectedTemplate.category} variant="info" />
                {selectedTemplate.metadata?.vendor && <AstryxText type="supporting" color="secondary">{selectedTemplate.metadata.vendor}</AstryxText>}
                {selectedTemplate.transformationMode && <AstryxText type="code">{selectedTemplate.transformationMode}</AstryxText>}
                {selectedTemplate.actions && selectedTemplate.actions.length > 0 && <AstryxText type="supporting" color="secondary">{selectedTemplate.actions.length} actions</AstryxText>}
              </Stack>
              {selectedTemplate.metadata?.documentation && (
                <AstryxText type="supporting" color="secondary">
                  <a href={selectedTemplate.metadata.documentation} target="_blank" rel="noopener noreferrer">View documentation</a>
                </AstryxText>
              )}
            </Stack>

            <Divider />

            {placeholderEntries.length > 0 && (
              <>
                <Stack gap={2}>
                  <AstryxText weight="semibold">Template placeholders</AstryxText>
                  <AstryxText type="supporting" color="secondary">Fill in the required values below to customize this template.</AstryxText>
                  {placeholderEntries.map(([key, description]) => {
                    if (key === 'BODY_PARAMS') {
                      return (
                        <Stack key={key} gap={2}>
                          <Stack direction="horizontal" justify="between" align="center">
                            <AstryxText weight="semibold">Body parameters</AstryxText>
                            <Button label="Add parameter" variant="secondary" size="sm" onClick={() => setBodyParams([...bodyParams, { field: '', default: '' }])} />
                          </Stack>
                          <AstryxText type="supporting" color="secondary">{description as string}</AstryxText>
                          {bodyParams.map((param, idx) => (
                            <Stack key={idx} direction="horizontal" gap={2} align="end" wrap="wrap">
                              <TextInput label={`Parameter ${idx + 1} field name`} placeholder="e.g., name" value={param.field} onChange={(value) => setBodyParams(bodyParams.map((p, i) => (i === idx ? { ...p, field: value } : p)))} />
                              <TextInput label={`Parameter ${idx + 1} default value`} placeholder="e.g., Guest" value={param.default} onChange={(value) => setBodyParams(bodyParams.map((p, i) => (i === idx ? { ...p, default: value } : p)))} />
                              <Button label="Remove" variant="destructive" size="sm" aria-label={`Remove parameter ${idx + 1}`} onClick={() => setBodyParams(bodyParams.filter((_, i) => i !== idx))} />
                            </Stack>
                          ))}
                        </Stack>
                      );
                    }
                    return <TextInput key={key} label={key} isRequired description={description as string} placeholder={description as string} value={placeholderValues[key] || ''} onChange={(value) => setPlaceholderValues((prev) => ({ ...prev, [key]: value }))} />;
                  })}
                </Stack>
                <Divider />
              </>
            )}

            <Stack gap={2}>
              <AstryxText weight="semibold">Integration configuration</AstryxText>
              <TextInput label="Integration name" isRequired placeholder="Enter integration name" value={overrides.name ?? ''} onChange={(value) => setOverrides((prev) => ({ ...prev, name: value }))} />
              <TextInput
                label="Event type"
                isOptional
                placeholder={selectedTemplate.eventType || 'Enter event type or use * for all events'}
                description={selectedTemplate.metadata?.placeholders?.EVENT_TYPE ? 'This will be set from the EVENT_TYPE placeholder above' : undefined}
                isDisabled={!!selectedTemplate.metadata?.placeholders?.EVENT_TYPE}
                value={overrides.eventType ?? ''}
                onChange={(value) => setOverrides((prev) => ({ ...prev, eventType: value }))}
              />
              <Stack direction="horizontal" gap={2} wrap="wrap">
                <NumberInput
                  label="Timeout (seconds)"
                  description="How long to wait for a reply (1 to 60 seconds)."
                  min={1}
                  max={60}
                  value={overrides.timeoutMs == null ? null : Math.round(overrides.timeoutMs / 1000)}
                  onChange={(seconds) => setOverrides((prev) => ({ ...prev, timeoutMs: seconds == null ? 30000 : seconds * 1000 }))}
                />
                <NumberInput label="Retries after a failure" description="0 means do not retry." min={0} max={10} value={overrides.retryCount ?? null} onChange={(value) => setOverrides((prev) => ({ ...prev, retryCount: value ?? 3 }))} />
              </Stack>
              <Banner
                status="info"
                title="Created turned off"
                description="Review the new integration's settings and turn it on when ready."
              />
            </Stack>

            <Collapsible defaultIsOpen={false} trigger={<AstryxText weight="semibold">Advanced details</AstryxText>}>
              <Stack gap={2}>
                {selectedTemplate.actions && selectedTemplate.actions.length > 0 && (
                  <Stack gap={1}>
                    <AstryxText weight="semibold">Actions ({selectedTemplate.actions.length})</AstryxText>
                    {selectedTemplate.actions.map((action, idx) => (
                      <Stack key={idx} gap={0}>
                        <AstryxText weight="semibold">{idx + 1}. {action.name}</AstryxText>
                        {action.condition && <AstryxText type="supporting" color="secondary">Condition: <AstryxText as="span" type="code">{action.condition}</AstryxText></AstryxText>}
                        {action.transformationMode && <AstryxText type="supporting" color="secondary">{action.transformationMode}</AstryxText>}
                      </Stack>
                    ))}
                  </Stack>
                )}
                {selectedTemplate.transformationMode === 'SCRIPT' && selectedTemplate.transformation?.script && (
                  <TextArea label="Transformation script" isReadOnly value={selectedTemplate.transformation.script} onChange={() => {}} />
                )}
                {selectedTemplate.metadata?.examples && selectedTemplate.metadata.examples.length > 0 && (
                  <Stack gap={1}>
                    <AstryxText weight="semibold">Usage examples</AstryxText>
                    {selectedTemplate.metadata.examples.map((example, idx) => (
                      <Stack key={idx} gap={0}>
                        <AstryxText>{example.name}</AstryxText>
                        {example.eventType && <AstryxText type="supporting" color="secondary">Event: {example.eventType}</AstryxText>}
                        {example.params && <AstryxText type="supporting" color="secondary">Params: {example.params.join(', ')}</AstryxText>}
                      </Stack>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Collapsible>

            <Stack direction="horizontal" gap={2} justify="end">
              <Button label="Cancel" variant="secondary" isDisabled={createLoading} onClick={closeCreate} />
              <Button label="Create" variant="primary" isLoading={createLoading} onClick={() => void handleCreateIntegration()} />
            </Stack>
          </Stack>
        )}
      </Dialog>
    </PageTemplate>
  );
};
