import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { Divider } from '@astryxdesign/core/Divider';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { StatusBadge } from '../../../components/common/StatusBadge';
import {
  TEST_LABELS,
  resultHeader,
  sendLiveTestTo,
  targetLine,
  type TestDeclaration,
} from '../../testing/testLabels';
import {
  createEventType,
  createIntegration,
  duplicateIntegration,
  enableIntegration,
  getAllEventTypes,
  getEventAudit,
  getEventAuditById,
  getGalleryExamples,
  getIntegrationById,
  getIntegrationDraft,
  getIntegrations,
  getTemplates,
  publishIntegrationDraft,
  saveIntegrationDraft,
  simulateIntegrationDraft,
  testDraftIntegration,
} from '../../../services/api';
import type { EventType, GalleryExample } from '../../../services/api';
import { useAuth } from '../../../app/auth-context';
import { VisualFieldMapper } from '../components/VisualFieldMapper';
import { mappingToScript, type MappingDefinition } from '../components/visual-mapper';
import { MonacoEditorInput } from '../components/MonacoEditorInput';
import { hasMaskedValues } from '../../../utils/credentials';
import { confirmAction } from '../../../utils/confirm-action';
import { NewIntegrationStepper, type StepDefinition } from './newIntegration/NewIntegrationStepper';
import { SentencePreviewCard } from './newIntegration/SentencePreviewCard';
import { buildOutboundSentence, redactSampleEvent } from './newIntegration/sentenceBuilder';
import { explainSimulationErrors, type SimulationFailureDetail } from './newIntegration/simulationFeedback';
import './easy-create.css';

const STEPS: StepDefinition[] = [
  { title: 'When this happens', description: 'Choose the event this integration listens for.' },
  { title: 'Send it here', description: 'Set the destination and how to authenticate.' },
  { title: 'Shape & test', description: 'Map fields optionally and simulate with a safe sample before activating.' },
  { title: 'Review & create', description: 'Confirm the summary, create inactive, or activate after a passing simulation.' },
];

/** The host a live test goes to, named in the button so it is clear where it sends. */
const targetHost = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

/** One plain line for a test delivery: what happened, the answer code and how long it took. */
export const summarizeTestResult = (raw: string): string => {
  try {
    const result = JSON.parse(raw) as { status?: string; responseStatus?: number; responseTimeMs?: number; errorMessage?: string | null };
    const timing = typeof result.responseTimeMs === 'number'
      ? result.responseTimeMs < 1000 ? ' in less than 1 second' : ` in ${(result.responseTimeMs / 1000).toFixed(1)} seconds`
      : '';
    if (result.status === 'success') return `Delivered: the destination answered ${result.responseStatus ?? 'OK'}${timing}.`;
    return `Not delivered${result.responseStatus ? `: the destination answered ${result.responseStatus}` : ''}${timing}. ${result.errorMessage || ''}`.trim();
  } catch {
    return raw;
  }
};

type CheckStatus = 'untested' | 'passed' | 'failed' | 'stale' | 'not_required';

export function EasyCreateRoute({ onOpenFullForm }: { onOpenFullForm: () => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const readonly = Boolean((user as any)?.isPortalSession || user?.role === 'VIEWER');
  const params = new URLSearchParams(location.search);
  const draftIdParam = params.get('draftId') || '';
  const guided =
    params.get('guided') === '1' ||
    params.has('eventType') ||
    params.has('example') ||
    params.has('template') ||
    Boolean(draftIdParam);

  const [step, setStep] = useState(0);
  const [name, setName] = useState('');
  const [eventType, setEventType] = useState(params.get('eventType') || '');
  const [customEventType, setCustomEventType] = useState('');
  const [targetUrl, setTargetUrl] = useState('');
  const [method, setMethod] = useState('POST');
  const [authType, setAuthType] = useState('NONE');
  const [token, setToken] = useState('');
  const [headerName, setHeaderName] = useState('X-API-Key');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [mappingDefinition, setMappingDefinition] = useState<MappingDefinition | null>({ version: 1, rows: [] });
  const [scriptValue, setScriptValue] = useState('');
  const [codeMode, setCodeMode] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');

  // Test sample state (recent real redacted event or pasted JSON)
  const [sampleMode, setSampleMode] = useState<'auto' | 'recent' | 'paste'>('auto');
  const [recentSample, setRecentSample] = useState<Record<string, unknown> | null>(null);
  const [loadingRecentSample, setLoadingRecentSample] = useState(false);
  const [pastedSampleText, setPastedSampleText] = useState('');

  // Real server draft & simulation state
  const [draftIntegrationId, setDraftIntegrationId] = useState(draftIdParam);
  const [draftVersion, setDraftVersion] = useState<number>(0);
  const [liveRevision, setLiveRevision] = useState<number>(1);
  const [draftStatus, setDraftStatus] = useState<'unsaved' | 'saving' | 'saved'>(draftIdParam ? 'saved' : 'unsaved');
  const [checkStatus, setCheckStatus] = useState<CheckStatus>('untested');
  const [simulationDeclaration, setSimulationDeclaration] = useState<TestDeclaration | null>(null);
  const [simulationSummary, setSimulationSummary] = useState('');
  const [simulationFailures, setSimulationFailures] = useState<SimulationFailureDetail[]>([]);
  const [simulating, setSimulating] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [activating, setActivating] = useState(false);
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  // Optional explicit live test state
  const [testResult, setTestResult] = useState('');
  const [testing, setTesting] = useState(false);

  const { data: catalog = [] } = useQuery({
    queryKey: ['eventTypeCatalog'],
    queryFn: getAllEventTypes,
    enabled: guided,
  });
  const { data: integrations = [] } = useQuery({
    queryKey: ['integrations'],
    queryFn: () => getIntegrations(),
  });
  const { data: recentEvents } = useQuery({
    queryKey: ['easy-create-recent-events'],
    queryFn: () => getEventAudit({ page: 1, limit: 50 }),
    enabled: guided,
  });
  const { data: examples = [] } = useQuery({
    queryKey: ['galleryExamples'],
    queryFn: async () => (await getGalleryExamples()).examples,
  });
  const { data: templates = [] } = useQuery({ queryKey: ['templates'], queryFn: getTemplates });

  // Reload an existing real server draft when returning via ?draftId=<id>.
  useEffect(() => {
    if (!draftIdParam) return;
    let cancelled = false;
    const loadDraft = async () => {
      try {
        const [integrationDoc, draftState] = await Promise.all([
          getIntegrationById(draftIdParam),
          getIntegrationDraft(draftIdParam),
        ]);
        if (cancelled) return;
        const patch = (draftState?.draft?.patch || {}) as Record<string, any>;
        const merged = { ...(integrationDoc as Record<string, any>), ...patch };
        setDraftIntegrationId(draftIdParam);
        setName(String(merged.name || ''));
        setEventType(String(merged.eventType || merged.type || ''));
        setTargetUrl(String(merged.targetUrl || ''));
        setMethod(String(merged.httpMethod || 'POST'));
        setAuthType(String(merged.outgoingAuthType || 'NONE'));
        const script = merged.transformation?.script;
        if (script) {
          setScriptValue(String(script));
          if (merged.transformation?.mappingDefinition) {
            setMappingDefinition(merged.transformation.mappingDefinition);
            setCodeMode(false);
          } else {
            setMappingDefinition(null);
            setCodeMode(true);
          }
        }
        setLiveRevision(draftState?.liveRevision ?? (integrationDoc as any)?.liveRevision ?? 1);
        setDraftVersion(draftState?.draft?.version ?? 0);
        setCheckStatus(draftState?.draft?.checkStatus ?? 'untested');
        setSimulationSummary(draftState?.draft?.lastCheck?.summary || '');
        setDraftStatus('saved');
      } catch (cause) {
        if (!cancelled) setError(cause instanceof Error ? cause.message : 'Could not load saved draft.');
      }
    };
    void loadDraft();
    return () => {
      cancelled = true;
    };
  }, [draftIdParam]);

  useEffect(() => {
    const selected = examples.find((item) => item.id === params.get('example'));
    if (selected) {
      const config = selected.integration;
      setEventType(String(config.eventType || selected.sampleEvent.event_type || ''));
      setTargetUrl(String(config.targetUrl || ''));
      const script = (config.transformation as any)?.script;
      if (script) {
        setScriptValue(script);
        setMappingDefinition(null);
        setCodeMode(true);
      }
    }
    const template = templates.find((item: any) => item.id === params.get('template'));
    if (template) {
      setEventType(template.eventType || '');
      setTargetUrl(template.targetUrl || '');
      setMethod(String((template as any).httpMethod || 'POST'));
      setAuthType(String((template as any).outgoingAuthType || 'NONE'));
      const script = template.transformation?.script;
      if (script) {
        setScriptValue(script);
        setMappingDefinition(null);
        setCodeMode(true);
      }
    }
  }, [examples, templates, location.search]);

  const markEdited = () => {
    if (checkStatus === 'passed' || checkStatus === 'failed') {
      setCheckStatus('stale');
    }
    setDraftStatus('unsaved');
  };

  const selectedEvent = eventType === 'new' ? customEventType.trim() : eventType.trim();
  const resolvedName = name.trim() || (selectedEvent ? `${selectedEvent} integration` : 'New integration');

  const allEventTypes = useMemo(() => {
    const values = new Set<string>(['*', ...catalog.map((item: EventType) => item.eventType)]);
    integrations.forEach((integration: any) => {
      if (integration.eventType) values.add(integration.eventType);
    });
    recentEvents?.events.forEach((event) => {
      if (event.eventType) values.add(event.eventType);
    });
    return [...values].filter((value) => value.toLowerCase().includes(search.toLowerCase()));
  }, [catalog, integrations, recentEvents, search]);

  const selectedSchema = catalog.find((item) => item.eventType === eventType);
  const latestReceivedEvent =
    recentEvents?.events.find((event) => event.eventType === selectedEvent);

  const baseSample = useMemo<Record<string, unknown>>(
    () =>
      (selectedSchema?.samplePayload as Record<string, unknown>) ||
      (examples.find((item) => item.sampleEvent.event_type === eventType)?.sampleEvent.payload as Record<string, unknown>) ||
      {},
    [selectedSchema, examples, eventType]
  );

  const activeSample = useMemo<Record<string, unknown>>(() => {
    if (sampleMode === 'paste') {
      try {
        const parsed = JSON.parse(pastedSampleText);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      } catch {
        return {};
      }
    }
    if (sampleMode === 'recent' && recentSample) return recentSample;
    return baseSample;
  }, [sampleMode, pastedSampleText, recentSample, baseSample]);

  const codePreview = useMemo(() => {
    if (!codeMode || !scriptValue.trim()) return activeSample;
    try {
      return new Function('payload', 'context', scriptValue)(activeSample, {
        eventType: selectedEvent,
      });
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : 'The script could not run.' };
    }
  }, [codeMode, scriptValue, activeSample, selectedEvent]);

  const liveSentence = useMemo(
    () =>
      buildOutboundSentence({
        eventType,
        customEventType,
        targetUrl,
        method,
        authType,
        mappingCount: mappingDefinition?.rows.length || 0,
        codeMode,
        isActive: false,
      }),
    [eventType, customEventType, targetUrl, method, authType, mappingDefinition, codeMode]
  );

  const buildPayload = (isActive = false) => {
    const script = codeMode
      ? scriptValue
      : mappingDefinition?.rows.length
        ? mappingToScript(mappingDefinition.rows)
        : '';
    const outgoingAuthConfig =
      authType === 'BEARER'
        ? { token }
        : authType === 'BASIC'
          ? { username, password }
          : authType === 'API_KEY'
            ? { headerName, apiKey: token }
            : {};
    if (hasMaskedValues({ targetUrl, outgoingAuthConfig })) {
      throw new Error('Replace masked credentials before saving or testing.');
    }
    return {
      name: resolvedName,
      eventType: selectedEvent,
      targetUrl,
      httpMethod: method,
      scope: 'ENTITY_ONLY',
      outgoingAuthType: authType,
      outgoingAuthConfig,
      isActive,
      timeoutMs: 3000,
      retryCount: 3,
      transformationMode: script ? 'SCRIPT' : 'NONE',
      transformation: script
        ? ({ script, ...(!codeMode && mappingDefinition ? { mappingDefinition } : {}) } as any)
        : {},
      deliveryMode: 'IMMEDIATE',
    };
  };

  const validateBeforeSave = () => {
    if (!selectedEvent || !/^https?:\/\//i.test(targetUrl)) {
      throw new Error('Choose an event and enter a valid HTTP or HTTPS URL.');
    }
    if (authType === 'BEARER' && !token.trim()) throw new Error('Enter a bearer token.');
    if (authType === 'API_KEY' && (!headerName.trim() || !token.trim())) {
      throw new Error('Enter the API key header name and value.');
    }
    if (authType === 'BASIC' && (!username.trim() || !password)) {
      throw new Error('Enter a username and password.');
    }
  };

  const ensureInactiveServerDraft = async (): Promise<{ id: string; draftVer: number; rev: number }> => {
    validateBeforeSave();
    const payload = buildPayload(false);
    setDraftStatus('saving');

    if (!draftIntegrationId) {
      const created = await createIntegration(payload as any);
      if (eventType === 'new') {
        try {
          await createEventType({ eventType: selectedEvent, label: selectedEvent, fields: [] });
        } catch {
          /* catalog creation may require a separate permission */
        }
      }
      const newId = String((created as any).id || (created as any)._id || '');
      if (!newId) throw new Error('The integration was saved, but its identifier was not returned.');
      const rev = Number((created as any).liveRevision || 1);
      setDraftIntegrationId(newId);
      setLiveRevision(rev);

      const saved = await saveIntegrationDraft(newId, {
        changes: payload,
        expectedDraftVersion: 0,
        expectedBaseRevision: rev,
      });
      const ver = !saved.conflict ? saved.draft.version : 0;
      setDraftVersion(ver);
      setDraftStatus('saved');

      const nextParams = new URLSearchParams(location.search);
      nextParams.set('guided', '1');
      nextParams.set('draftId', newId);
      navigate(`${location.pathname}?${nextParams.toString()}`, { replace: true });
      return { id: newId, draftVer: ver, rev };
    }

    const saved = await saveIntegrationDraft(draftIntegrationId, {
      changes: payload,
      expectedDraftVersion: draftVersion,
      expectedBaseRevision: liveRevision,
    });
    if (saved.conflict) {
      setDraftStatus('unsaved');
      throw new Error(saved.error || 'This draft changed elsewhere. Reload and try again.');
    }
    setDraftVersion(saved.draft.version);
    setDraftStatus('saved');
    return { id: draftIntegrationId, draftVer: saved.draft.version, rev: liveRevision };
  };

  const handleSaveDraft = async () => {
    if (readonly) return;
    setError('');
    setSavingDraft(true);
    try {
      await ensureInactiveServerDraft();
    } catch (cause) {
      setDraftStatus('unsaved');
      setError(cause instanceof Error ? cause.message : 'Could not save draft.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleLoadRecentSample = async () => {
    const eventId = latestReceivedEvent?.eventId;
    if (!eventId) {
      setError('No recent real event is available yet. Paste a sample JSON instead.');
      return;
    }
    setError('');
    setLoadingRecentSample(true);
    try {
      const record = await getEventAuditById(String(eventId));
      const raw = record?.payload && typeof record.payload === 'object' ? record.payload : {};
      const redacted = redactSampleEvent(raw) as Record<string, unknown>;
      setRecentSample(redacted);
      setSampleMode('recent');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not load a recent event sample.');
    } finally {
      setLoadingRecentSample(false);
    }
  };

  const handleSimulate = async () => {
    if (readonly) return;
    if (sampleMode === 'paste') {
      try {
        const parsed = JSON.parse(pastedSampleText);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
      } catch {
        setError('Sample data is not valid JSON. Fix it before testing.');
        return;
      }
    }
    setError('');
    setSimulationFailures([]);
    setSimulationSummary('');
    setSimulationDeclaration(null);
    setSimulating(true);
    try {
      const { id } = await ensureInactiveServerDraft();
      const response = await simulateIntegrationDraft(id, activeSample);
      setSimulationDeclaration(response.declaration || null);
      if (response.passed) {
        setCheckStatus('passed');
        setSimulationSummary(response.check?.summary || 'Simulation passed with no live partner requests sent.');
        setSimulationFailures([]);
      } else {
        setCheckStatus('failed');
        const errors = response.check?.errors || response.validation?.errors || [];
        setSimulationFailures(explainSimulationErrors(errors));
        setSimulationSummary(response.check?.summary || 'Simulation failed.');
      }
    } catch (cause) {
      setCheckStatus('failed');
      setError(cause instanceof Error ? cause.message : 'Could not run simulation.');
    } finally {
      setSimulating(false);
    }
  };

  const handleCreateInactive = async () => {
    if (readonly) return;
    setError('');
    setSavingDraft(true);
    try {
      const { id, draftVer } = await ensureInactiveServerDraft();
      navigate(`/integrations/${encodeURIComponent(id)}?created=1&guidedDraft=${draftVer}`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create the integration.');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleActivate = async () => {
    if (readonly || checkStatus !== 'passed') return;
    setError('');
    setActivating(true);
    try {
      const id = draftIntegrationId;
      if (!id) throw new Error('Simulate saved steps before activating.');
      if (draftVersion > 0) {
        const published = await publishIntegrationDraft(id, {
          expectedRevision: liveRevision,
          expectedDraftVersion: draftVersion,
        });
        if (published.conflict) {
          throw new Error(published.error || 'Could not publish the draft before activating.');
        }
      }
      await enableIntegration(id);
      navigate(`/integrations/${encodeURIComponent(id)}?created=1&activated=1`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not activate the integration.');
    } finally {
      setActivating(false);
    }
  };

  const sendLiveTest = async () => {
    if (readonly) return;
    setError('');
    setTestResult('');
    setTesting(true);
    try {
      validateBeforeSave();
      const response = await testDraftIntegration(
        { ...buildPayload(false), name: `Test draft ${selectedEvent}`, retryCount: 0 },
        activeSample
      );
      setTestResult(JSON.stringify(response, null, 2));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The live test could not be sent.');
    } finally {
      setTesting(false);
    }
  };

  const handleDuplicate = async (sourceId: string) => {
    if (readonly) return;
    setError('');
    setDuplicatingId(sourceId);
    try {
      const copy = await duplicateIntegration(sourceId);
      const newId = String((copy as any).id || (copy as any)._id || '');
      if (!newId) throw new Error('Duplicate created, but its identifier was not returned.');
      navigate(`/integrations/${encodeURIComponent(newId)}?created=1&duplicated=1`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not duplicate the integration.');
    } finally {
      setDuplicatingId(null);
    }
  };

  const switchToCode = async () => {
    if (
      !(await confirmAction({
        title: 'Switch to code?',
        content: 'The visual mapping will be removed when you save.',
        okText: 'Write code',
      }))
    )
      return;
    setScriptValue(mappingDefinition?.rows.length ? mappingToScript(mappingDefinition.rows) : 'return payload;');
    setMappingDefinition(null);
    setCodeMode(true);
    markEdited();
  };

  const chooseExample = (example: GalleryExample) =>
    navigate(`/integrations/new?guided=1&example=${encodeURIComponent(example.id)}`);
  const chooseTemplate = (id: string) => navigate(`/integrations/new?guided=1&template=${encodeURIComponent(id)}`);

  const handleNext = () => {
    if (step === 0 && !selectedEvent) {
      setError('Choose an event type or enter a new name.');
      return;
    }
    if (step === 1) {
      if (!/^https?:\/\//i.test(targetUrl)) {
        setError('Enter a valid HTTP or HTTPS URL.');
        return;
      }
      if (authType === 'BEARER' && !token.trim()) {
        setError('Enter a bearer token.');
        return;
      }
      if (authType === 'API_KEY' && (!headerName.trim() || !token.trim())) {
        setError('Enter the API key header name and value.');
        return;
      }
      if (authType === 'BASIC' && (!username.trim() || !password)) {
        setError('Enter a username and password.');
        return;
      }
    }
    setError('');
    setStep((current) => Math.min(STEPS.length - 1, current + 1));
  };

  if (!guided) {
    const picker = params.get('start');
    return (
      <PageTemplate
        title={picker === 'template' ? 'Start from a template' : picker === 'duplicate' ? 'Duplicate an existing one' : 'What starts this?'}
        breadcrumb={[{ label: 'Integrations', path: '/integrations' }]}
        className="easy-create"
      >
        <VStack gap={5} padding={5}>
          {!picker && (
            <>
              <VStack gap={1}>
                <Text color="secondary">
                  Pick what triggers this integration. You can start blank, from a template, or from a safe duplicate.
                </Text>
              </VStack>

              <HStack gap={4} wrap="wrap" className="easy-create__choices">
                <Card padding={4}>
                  <VStack gap={3}>
                    <Heading level={3}>An event in our system</Heading>
                    <Text color="secondary">Send data out whenever an event happens.</Text>
                    <Button
                      label="An event in our system"
                      variant="primary"
                      onClick={() => navigate('/integrations/new?guided=1')}
                    />
                  </VStack>
                </Card>
                <Card padding={4}>
                  <VStack gap={3}>
                    <Heading level={3}>A request from another system</Heading>
                    <Text color="secondary">Give callers an inbound address to send requests to.</Text>
                    <Button
                      label="A request from another system"
                      variant="secondary"
                      onClick={() => navigate('/inbound-integrations/new')}
                    />
                  </VStack>
                </Card>
                <Card padding={4}>
                  <VStack gap={3}>
                    <Heading level={3}>A schedule</Heading>
                    <Text color="secondary">Query data and send results on a recurring schedule.</Text>
                    <Button
                      label="A schedule"
                      variant="secondary"
                      onClick={() => navigate('/scheduled-jobs/new')}
                    />
                  </VStack>
                </Card>
              </HStack>

              <Divider />
            </>
          )}
          <HStack gap={4} wrap="wrap" className="easy-create__choices">
            {!picker && (
              <Card padding={4}>
                <VStack gap={3}>
                  <Heading level={3}>Start blank</Heading>
                  <Text color="secondary">Smallest runnable path with safe defaults, created inactive.</Text>
                  <Button label="Guided setup" variant="secondary" onClick={() => navigate('/integrations/new?guided=1')} />
                </VStack>
              </Card>
            )}
            {picker !== 'duplicate' && (
              <Card padding={4}>
                <VStack gap={3}>
                  <Heading level={3}>Start from a template or example</Heading>
                  <Text color="secondary">Use a prepared configuration and customize it safely.</Text>
                  {examples.map((example) => (
                    <Button
                      key={example.id}
                      label={example.title}
                      variant="secondary"
                      onClick={() => chooseExample(example)}
                    />
                  ))}
                  {templates.map((template: any) => (
                    <Button
                      key={template.id}
                      label={template.name}
                      variant="secondary"
                      onClick={() => chooseTemplate(String(template.id))}
                    />
                  ))}
                  {templates.length === 0 && (
                    <Text type="supporting" color="secondary">
                      No saved templates yet. Set up Slack, Stripe or HubSpot from{' '}
                      <Link to="/templates">Templates</Link>.
                    </Text>
                  )}
                </VStack>
              </Card>
            )}
            {picker !== 'template' && (
              <Card padding={4}>
                <VStack gap={3}>
                  <Heading level={3}>Duplicate an existing integration</Heading>
                  <Text color="secondary">
                    Secrets, recipients, and active status are never copied. Fresh destination IDs are assigned.
                  </Text>
                  {integrations.map((item: any) => (
                    <Button
                      key={item.id}
                      label={`Duplicate ${item.name || item.eventType || 'integration'}`}
                      variant="secondary"
                      isDisabled={readonly || duplicatingId !== null}
                      isLoading={duplicatingId === item.id}
                      onClick={() => void handleDuplicate(String(item.id))}
                    />
                  ))}
                  {integrations.length === 0 && (
                    <Text type="supporting" color="secondary">
                      No existing integrations to duplicate yet.
                    </Text>
                  )}
                </VStack>
              </Card>
            )}
          </HStack>

          {error && (
            <Text role="alert" color="secondary">
              {error}
            </Text>
          )}
          <Button label="Open the full form" variant="ghost" onClick={onOpenFullForm} />
        </VStack>
      </PageTemplate>
    );
  }

  return (
    <PageTemplate
      title={STEPS[step].title}
      breadcrumb={[{ label: 'Integrations', path: '/integrations' }]}
      className="easy-create"
    >
      <VStack gap={4} padding={5}>
        <NewIntegrationStepper steps={STEPS} currentStep={step} onJumpToStep={(index) => { setError(''); setStep(index); }} />

        <div className="easy-create__layout">
          <VStack gap={4}>
            {step === 0 && (
              <Card padding={4}>
                <VStack gap={3}>
                  <TextInput
                    label="Integration name (optional)"
                    value={name}
                    placeholder={selectedEvent ? `${selectedEvent} integration` : 'Order updates webhook'}
                    onChange={(value) => {
                      setName(value);
                      markEdited();
                    }}
                  />
                  <TextInput label="Search event types" value={search} onChange={setSearch} />
                  <HStack gap={2} wrap="wrap">
                    {allEventTypes.slice(0, 30).map((type) => (
                      <Button
                        key={type}
                        label={type === '*' ? 'Every event (*)' : type}
                        variant={eventType === type ? 'primary' : 'secondary'}
                        onClick={() => {
                          setEventType(type);
                          markEdited();
                        }}
                      />
                    ))}
                  </HStack>
                  <TextInput
                    label="Or type a new event name"
                    value={customEventType}
                    onChange={(value) => {
                      setCustomEventType(value);
                      setEventType('new');
                      markEdited();
                    }}
                  />
                  {eventType && (
                    <pre className="easy-create__sample">{JSON.stringify(redactSampleEvent(baseSample), null, 2)}</pre>
                  )}
                </VStack>
              </Card>
            )}

            {step === 1 && (
              <Card padding={4}>
                <VStack gap={3}>
                  <TextInput
                    label="Destination URL"
                    type="url"
                    value={targetUrl}
                    isRequired
                    onChange={(value) => {
                      setTargetUrl(value);
                      markEdited();
                    }}
                  />
                  <label className="easy-create__label">
                    Authentication
                    <select
                      value={authType}
                      onChange={(event) => {
                        setAuthType(event.target.value);
                        markEdited();
                      }}
                    >
                      <option value="NONE">None</option>
                      <option value="API_KEY">API key in a header</option>
                      <option value="BEARER">Bearer token</option>
                      <option value="BASIC">Basic username and password</option>
                    </select>
                  </label>
                  {authType === 'API_KEY' && (
                    <>
                      <TextInput
                        label="Header name"
                        value={headerName}
                        onChange={(value) => {
                          setHeaderName(value);
                          markEdited();
                        }}
                      />
                      <TextInput
                        label="API key"
                        type="password"
                        value={token}
                        onChange={(value) => {
                          setToken(value);
                          markEdited();
                        }}
                      />
                    </>
                  )}
                  {authType === 'BEARER' && (
                    <TextInput
                      label="Bearer token"
                      type="password"
                      value={token}
                      onChange={(value) => {
                        setToken(value);
                        markEdited();
                      }}
                    />
                  )}
                  {authType === 'BASIC' && (
                    <>
                      <TextInput
                        label="Username"
                        value={username}
                        onChange={(value) => {
                          setUsername(value);
                          markEdited();
                        }}
                      />
                      <TextInput
                        label="Password"
                        type="password"
                        value={password}
                        onChange={(value) => {
                          setPassword(value);
                          markEdited();
                        }}
                      />
                    </>
                  )}
                  <details>
                    <summary>More</summary>
                    <label className="easy-create__label">
                      Method
                      <select
                        value={method}
                        onChange={(event) => {
                          setMethod(event.target.value);
                          markEdited();
                        }}
                      >
                        <option>POST</option>
                        <option>PUT</option>
                        <option>PATCH</option>
                        <option>GET</option>
                      </select>
                    </label>
                  </details>
                </VStack>
              </Card>
            )}

            {step === 2 && (
              <Card padding={4}>
                <VStack gap={3}>
                  {codeMode ? (
                    <MonacoEditorInput
                      value={scriptValue}
                      onChange={(value) => {
                        setScriptValue(value);
                        markEdited();
                      }}
                      height="320px"
                    />
                  ) : (
                    <VisualFieldMapper
                      payload={activeSample}
                      definition={mappingDefinition || { version: 1, rows: [] }}
                      onChange={(definition, script) => {
                        setMappingDefinition(definition);
                        setScriptValue(script);
                        markEdited();
                      }}
                      onWriteCode={switchToCode}
                    />
                  )}
                  {codeMode && (
                    <>
                      <Heading level={3}>Live message preview</Heading>
                      <pre className="easy-create__sample">{JSON.stringify(codePreview, null, 2)}</pre>
                    </>
                  )}

                  <Divider />
                  <Heading level={3}>Test sample</Heading>
                  <HStack gap={2} wrap="wrap">
                    <Button
                      label="Use recent real event (redacted)"
                      variant={sampleMode === 'recent' ? 'primary' : 'secondary'}
                      isLoading={loadingRecentSample}
                      onClick={() => void handleLoadRecentSample()}
                    />
                    <Button
                      label="Paste a sample"
                      variant={sampleMode === 'paste' ? 'primary' : 'secondary'}
                      onClick={() => {
                        if (!pastedSampleText) setPastedSampleText(JSON.stringify(activeSample, null, 2));
                        setSampleMode('paste');
                      }}
                    />
                  </HStack>
                  {sampleMode === 'paste' ? (
                    <TextArea
                      label="Sample event JSON"
                      rows={5}
                      value={pastedSampleText}
                      onChange={setPastedSampleText}
                    />
                  ) : (
                    <pre className="easy-create__sample">{JSON.stringify(activeSample, null, 2)}</pre>
                  )}

                  <HStack gap={2} wrap="wrap">
                    <Button
                      label={TEST_LABELS.simulateSavedSteps}
                      variant="primary"
                      isDisabled={readonly || simulating}
                      isLoading={simulating}
                      onClick={() => void handleSimulate()}
                    />
                    <Button
                      label={sendLiveTestTo(targetUrl ? targetHost(targetUrl) : null)}
                      variant="secondary"
                      isDisabled={readonly || !targetUrl || testing}
                      isLoading={testing}
                      onClick={() => void sendLiveTest()}
                    />
                  </HStack>

                  {simulationDeclaration && (
                    <Banner
                      status={checkStatus === 'passed' ? 'success' : 'error'}
                      title={resultHeader(simulationDeclaration)}
                      description={`${targetLine(simulationDeclaration)} ${simulationSummary}`.trim()}
                    />
                  )}

                  {simulationFailures.length > 0 && (
                    <VStack gap={2}>
                      {simulationFailures.map((failure, index) => (
                        <Card key={`${failure.step}-${index}`} padding={3}>
                          <VStack gap={1}>
                            <Text weight="semibold">{`Failing step: ${failure.step}`}</Text>
                            <Text>{`Reason: ${failure.reason}`}</Text>
                            <Text color="secondary">{`How to fix: ${failure.fix}`}</Text>
                          </VStack>
                        </Card>
                      ))}
                    </VStack>
                  )}

                  {testResult && (
                    <>
                      <Heading level={3}>Live test result</Heading>
                      <Text>{summarizeTestResult(testResult)}</Text>
                      <details>
                        <summary>Full response</summary>
                        <pre className="easy-create__sample">{testResult}</pre>
                      </details>
                    </>
                  )}
                  {readonly && (
                    <Text color="secondary">
                      This account is read-only. You can review setup, but cannot create, simulate, or send a test.
                    </Text>
                  )}
                </VStack>
              </Card>
            )}

            {step === 3 && (
              <Card padding={4}>
                <VStack gap={3}>
                  <Heading level={3}>Review before creating</Heading>
                  <Text>{liveSentence}</Text>
                  <HStack gap={2} wrap="wrap" align="center">
                    <StatusBadge label="Created inactive" variant="neutral" size="small" />
                    <StatusBadge
                      label={
                        checkStatus === 'passed'
                          ? 'Simulation passed'
                          : checkStatus === 'failed'
                            ? 'Simulation failed'
                            : checkStatus === 'stale'
                              ? 'Simulation outdated'
                              : 'Not simulated'
                      }
                      variant={
                        checkStatus === 'passed'
                          ? 'success'
                          : checkStatus === 'failed'
                            ? 'error'
                            : 'warning'
                      }
                      size="small"
                    />
                  </HStack>
                  <Text color="secondary">
                    {checkStatus === 'passed'
                      ? 'Your simulation passed with no live requests sent. Create it inactive or activate it explicitly now.'
                      : 'Activation requires a passing simulation first. You can create inactive now and simulate anytime.'}
                  </Text>
                  <HStack gap={2} wrap="wrap">
                    <Button
                      label="Create inactive"
                      variant={checkStatus === 'passed' ? 'secondary' : 'primary'}
                      isDisabled={readonly || savingDraft || activating}
                      isLoading={savingDraft}
                      onClick={() => void handleCreateInactive()}
                    />
                    <Button
                      label="Activate"
                      variant="primary"
                      isDisabled={readonly || checkStatus !== 'passed' || activating || savingDraft}
                      isLoading={activating}
                      onClick={() => void handleActivate()}
                    />
                  </HStack>
                  {readonly && (
                    <Text color="secondary">
                      This account is read-only. You can review setup, but cannot create or activate.
                    </Text>
                  )}
                </VStack>
              </Card>
            )}

            {error && (
              <Text role="alert" color="secondary">
                {error}
              </Text>
            )}

            <HStack justify="between" wrap="wrap" gap={2} className="easy-create__footer">
              <Button
                label="Back"
                variant="secondary"
                isDisabled={step === 0}
                onClick={() => {
                  setError('');
                  setStep((current) => Math.max(0, current - 1));
                }}
              />
              <HStack gap={2} wrap="wrap">
                {!readonly && (
                  <Button
                    label="Save draft"
                    variant="ghost"
                    isDisabled={savingDraft}
                    isLoading={savingDraft}
                    onClick={() => void handleSaveDraft()}
                  />
                )}
                {step < STEPS.length - 1 && (
                  <Button label="Next" variant="primary" onClick={handleNext} />
                )}
              </HStack>
            </HStack>
          </VStack>

          <SentencePreviewCard
            sentence={liveSentence}
            draftStatus={draftStatus}
            checkStatus={checkStatus}
          />
        </div>
      </VStack>
    </PageTemplate>
  );
}
