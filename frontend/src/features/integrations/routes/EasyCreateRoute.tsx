import { PageTemplate } from '../../../components/common/PageTemplate';
import { sendLiveTestTo } from '../../testing/testLabels';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Card } from '@astryxdesign/core/Card';
import { Button } from '@astryxdesign/core/Button';
import { Heading } from '@astryxdesign/core/Heading';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import {
  getAllEventTypes,
  getGalleryExamples,
  getIntegrations,
  getTemplates,
  createIntegration,
  createEventType,
  testDraftIntegration,
  getEventAudit,
} from '../../../services/api';
import type { EventType, GalleryExample } from '../../../services/api';
import { useAuth } from '../../../app/auth-context';
import { useQuery } from '@tanstack/react-query';
import { VisualFieldMapper } from '../components/VisualFieldMapper';
import { mappingToScript, type MappingDefinition } from '../components/visual-mapper';
import { fetchReceivedSample } from '../../events/received-event-types';
import { MonacoEditorInput } from '../components/MonacoEditorInput';
import './easy-create.css';
import { confirmAction } from '../../../utils/confirm-action';

/** One plain line for a test delivery: what happened, the answer code and how long it took. */
/** The host a live test goes to, named in the button so it is clear where it sends. */
const targetHost = (url: string): string | null => {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
};

export const summarizeTestResult = (raw: string): string => {
  try {
    const result = JSON.parse(raw) as { status?: string; responseStatus?: number; responseTimeMs?: number; errorMessage?: string | null };
    const timing = typeof result.responseTimeMs === 'number' ? ` in ${result.responseTimeMs} ms` : '';
    if (result.status === 'success') return `Delivered: the destination answered ${result.responseStatus ?? 'OK'}${timing}.`;
    return `Not delivered${result.responseStatus ? `: the destination answered ${result.responseStatus}` : ''}${timing}. ${result.errorMessage || ''}`.trim();
  } catch {
    return raw;
  }
};

export function EasyCreateRoute({ onOpenFullForm }: { onOpenFullForm: () => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();
  const readonly = Boolean((user as any)?.isPortalSession || user?.role === 'VIEWER');
  const params = new URLSearchParams(location.search);
  const guided =
    params.get('guided') === '1' || params.has('eventType') || params.has('example') || params.has('template');
  const [step, setStep] = useState(0);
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
  const [createdId, setCreatedId] = useState('');
  const [testResult, setTestResult] = useState('');
  const [testing, setTesting] = useState(false);
  const [search, setSearch] = useState('');

  const { data: catalog = [] } = useQuery({
    queryKey: ['eventTypeCatalog'],
    queryFn: getAllEventTypes,
    enabled: guided,
  });
  const { data: integrations = [] } = useQuery({
    queryKey: ['integrations'],
    queryFn: () => getIntegrations(),
    enabled: guided,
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
      const script = template.transformation?.script;
      if (script) {
        setScriptValue(script);
        setMappingDefinition(null);
        setCodeMode(true);
      }
    }
  }, [examples, templates, location.search]);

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
  // The event list carries no payloads; fetch the newest received event of this type for a real sample.
  const latestReceivedId = recentEvents?.events.find((event) => event.eventType === eventType)?.eventId;
  const { data: receivedSample } = useQuery({
    queryKey: ['receivedSample', latestReceivedId],
    queryFn: () => fetchReceivedSample(String(latestReceivedId)),
    enabled: guided && Boolean(latestReceivedId) && !selectedSchema?.samplePayload,
    staleTime: 5 * 60_000,
  });
  const sample =
    selectedSchema?.samplePayload ||
    receivedSample ||
    examples.find((item) => item.sampleEvent.event_type === eventType)?.sampleEvent.payload ||
    {};
  const codePreview = useMemo(() => {
    if (!codeMode || !scriptValue.trim()) return sample;
    try {
      return new Function('payload', 'context', scriptValue)(sample, {
        eventType: eventType === 'new' ? customEventType : eventType,
      });
    } catch (cause) {
      return { error: cause instanceof Error ? cause.message : 'The script could not run.' };
    }
  }, [codeMode, scriptValue, sample, eventType, customEventType]);
  const switchToCode = async () => {
    if (!(await confirmAction({ title: 'Switch to code?', content: 'The visual mapping will be removed when you save.', okText: 'Write code' })))
      return;
    setScriptValue(mappingDefinition?.rows.length ? mappingToScript(mappingDefinition.rows) : 'return payload;');
    setMappingDefinition(null);
    setCodeMode(true);
  };
  const chooseExample = (example: GalleryExample) =>
    navigate(`/integrations/new?guided=1&example=${encodeURIComponent(example.id)}`);
  const chooseTemplate = (id: string) => navigate(`/integrations/new?guided=1&template=${encodeURIComponent(id)}`);
  const save = async () => {
    if (readonly) return;
    setError('');
    try {
      const selectedEvent = eventType === 'new' ? customEventType.trim() : eventType.trim();
      if (!selectedEvent || !/^https?:\/\//i.test(targetUrl))
        throw new Error('Choose an event and enter a valid HTTP or HTTPS URL.');
      if (authType === 'BEARER' && !token.trim()) throw new Error('Enter a bearer token.');
      if (authType === 'API_KEY' && (!headerName.trim() || !token.trim()))
        throw new Error('Enter the API key header name and value.');
      if (authType === 'BASIC' && (!username.trim() || !password)) throw new Error('Enter a username and password.');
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
      const created = await createIntegration({
        name: `${selectedEvent} integration`,
        eventType: selectedEvent,
        targetUrl,
        httpMethod: method,
        scope: 'ENTITY_ONLY',
        outgoingAuthType: authType,
        outgoingAuthConfig,
        isActive: true,
        timeoutMs: 3000,
        retryCount: 3,
        transformationMode: script ? 'SCRIPT' : 'NONE',
        transformation: script
          ? ({ script, ...(!codeMode && mappingDefinition ? { mappingDefinition } : {}) } as any)
          : {},
        deliveryMode: 'IMMEDIATE',
      } as any);
      if (eventType === 'new') {
        try {
          await createEventType({ eventType: selectedEvent, label: selectedEvent, fields: [] });
        } catch {
          /* catalog creation may require a separate permission */
        }
      }
      const newId = String((created as any).id || (created as any)._id || '');
      if (!newId) throw new Error('The integration was saved, but its identifier was not returned.');
      setCreatedId(newId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create the integration.');
    }
  };

  const sendTest = async () => {
    if (readonly) return;
    setError('');
    setTestResult('');
    setTesting(true);
    try {
      const selectedEvent = eventType === 'new' ? customEventType.trim() : eventType.trim();
      if (!selectedEvent || !/^https?:\/\//i.test(targetUrl))
        throw new Error('Choose an event and enter a valid HTTP or HTTPS URL first.');
      if (authType === 'BEARER' && !token.trim()) throw new Error('Enter a bearer token.');
      if (authType === 'API_KEY' && (!headerName.trim() || !token.trim()))
        throw new Error('Enter the API key header name and value.');
      if (authType === 'BASIC' && (!username.trim() || !password)) throw new Error('Enter a username and password.');
      const script = codeMode
        ? scriptValue
        : mappingDefinition?.rows.length
          ? mappingToScript(mappingDefinition.rows)
          : '';
      const response = await testDraftIntegration({
        name: `Test draft ${selectedEvent}`,
        eventType: selectedEvent,
        targetUrl,
        httpMethod: method,
        scope: 'ENTITY_ONLY',
        outgoingAuthType: authType,
        outgoingAuthConfig:
          authType === 'BEARER'
            ? { token }
            : authType === 'BASIC'
              ? { username, password }
              : authType === 'API_KEY'
                ? { headerName, apiKey: token }
                : {},
        isActive: false,
        timeoutMs: 3000,
        retryCount: 0,
        transformationMode: script ? 'SCRIPT' : 'NONE',
        transformation: script
          ? ({ script, ...(!codeMode && mappingDefinition ? { mappingDefinition } : {}) } as any)
          : {},
        deliveryMode: 'IMMEDIATE',
      }, sample);
      setTestResult(JSON.stringify(response, null, 2));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The test could not be sent.');
    } finally {
      setTesting(false);
    }
  };

  if (!guided)
    return (
      <PageTemplate
        title="How would you like to start?"
        breadcrumb={[{ label: 'Integrations', path: '/integrations' }]}
        className="easy-create"
      >
      <VStack gap={5} padding={5}>
        <VStack gap={1}>
          <Text type="label" color="accent">
            OUTBOUND INTEGRATION
          </Text>
          <Text color="secondary">Follow a short guide, or start from a working example or a template.</Text>
        </VStack>
        <HStack gap={4} wrap="wrap" className="easy-create__choices">
          <Card padding={4}>
            <VStack gap={3}>
              <Heading level={3}>Start with a guide</Heading>
              <Text color="secondary">Answer a few short questions to get started.</Text>
              <Button label="Guided setup" variant="primary" onClick={() => navigate('/integrations/new?guided=1')} />
            </VStack>
          </Card>
          <Card padding={4}>
            <VStack gap={3}>
              <Heading level={3}>Start from an example</Heading>
              <Text color="secondary">Use a sample event and destination setup.</Text>
              {examples.map((example) => (
                <Button
                  key={example.id}
                  label={example.title}
                  variant="secondary"
                  onClick={() => chooseExample(example)}
                />
              ))}
            </VStack>
          </Card>
          <Card padding={4}>
            <VStack gap={3}>
              <Heading level={3}>Start from a template</Heading>
              <Text color="secondary">Use a prepared integration configuration.</Text>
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
                  No templates yet. Save an integration as a template, or set up Slack, Stripe or HubSpot from{' '}
                  <Link to="/templates">Templates</Link>.
                </Text>
              )}
            </VStack>
          </Card>
        </HStack>
        <Button label="Open the full form" variant="ghost" onClick={onOpenFullForm} />
      </VStack>
      </PageTemplate>
    );

  if (createdId)
    return (
      <PageTemplate
        title="Integration created"
        breadcrumb={[{ label: 'Integrations', path: '/integrations' }]}
        className="easy-create"
      >
      <VStack gap={4} padding={5}>
        <Text color="secondary">Your integration is saved and ready to review.</Text>
        <Button
          label="More options"
          variant="primary"
          onClick={() => navigate(`/integrations/${encodeURIComponent(createdId)}?fullForm=1`)}
        />
        <Button label="Back to integrations" variant="ghost" onClick={() => navigate('/integrations')} />
      </VStack>
      </PageTemplate>
    );

  return (
    <PageTemplate
      title={['When this happens', 'Send it here', 'Shape the message'][step]}
      breadcrumb={[{ label: 'Integrations', path: '/integrations' }]}
      className="easy-create"
    >
    <VStack gap={4} padding={5}>
      <VStack gap={1}>
        <Text type="label" color="accent">
          STEP {step + 1} OF 3
        </Text>
        <Text color="secondary">
          {
            [
              'Choose the event this integration listens for.',
              'Set the destination and how to authenticate.',
              'Choose the fields to send and review the result.',
            ][step]
          }
        </Text>
      </VStack>
      {step === 0 && (
        <Card padding={4}>
          <VStack gap={3}>
            <TextInput label="Search event types" value={search} onChange={setSearch} />
            <HStack gap={2} wrap="wrap">
              {allEventTypes.slice(0, 30).map((type) => (
                <Button
                  key={type}
                  label={type === '*' ? 'Every event (*)' : type}
                  variant={eventType === type ? 'primary' : 'secondary'}
                  onClick={() => setEventType(type)}
                />
              ))}
            </HStack>
            <TextInput
              label="Or type a new event name"
              value={customEventType}
              onChange={(value) => {
                setCustomEventType(value);
                setEventType('new');
              }}
            />
            {eventType && <pre className="easy-create__sample">{JSON.stringify(sample, null, 2)}</pre>}
          </VStack>
        </Card>
      )}
      {step === 1 && (
        <Card padding={4}>
          <VStack gap={3}>
            <TextInput label="Destination URL" type="url" value={targetUrl} onChange={setTargetUrl} isRequired />
            <label className="easy-create__label">
              Authentication
              <select value={authType} onChange={(event) => setAuthType(event.target.value)}>
                <option value="NONE">None</option>
                <option value="API_KEY">API key in a header</option>
                <option value="BEARER">Bearer token</option>
                <option value="BASIC">Basic username and password</option>
              </select>
            </label>
            {authType === 'API_KEY' && (
              <>
                <TextInput label="Header name" value={headerName} onChange={setHeaderName} />
                <TextInput label="API key" type="password" value={token} onChange={setToken} />
              </>
            )}
            {authType === 'BEARER' && (
              <TextInput label="Bearer token" type="password" value={token} onChange={setToken} />
            )}
            {authType === 'BASIC' && (
              <>
                <TextInput label="Username" value={username} onChange={setUsername} />
                <TextInput label="Password" type="password" value={password} onChange={setPassword} />
              </>
            )}
            <details>
              <summary>More</summary>
              <label className="easy-create__label">
                Method
                <select value={method} onChange={(event) => setMethod(event.target.value)}>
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
              <MonacoEditorInput value={scriptValue} onChange={setScriptValue} height="400px" />
            ) : (
              <VisualFieldMapper
                payload={sample}
                definition={mappingDefinition || { version: 1, rows: [] }}
                onChange={(definition, script) => {
                  setMappingDefinition(definition);
                  setScriptValue(script);
                }}
                onWriteCode={switchToCode}
              />
            )}
            {codeMode && <Heading level={3}>Live message preview</Heading>}
            {codeMode && <pre className="easy-create__sample">{JSON.stringify(codePreview, null, 2)}</pre>}
            <Button
              label={sendLiveTestTo(targetUrl ? targetHost(targetUrl) : null)}
              variant="secondary"
              isDisabled={readonly || !targetUrl || testing}
              isLoading={testing}
              onClick={() => void sendTest()}
            />
            {testResult && (
              <>
                <Heading level={3}>Test result</Heading>
                <Text>{summarizeTestResult(testResult)}</Text>
                <details>
                  <summary>Full response</summary>
                  <pre className="easy-create__sample">{testResult}</pre>
                </details>
              </>
            )}
            {error && (
              <Text role="alert" color="secondary">
                {error}
              </Text>
            )}
            <Button label="Create" variant="primary" isDisabled={readonly} onClick={() => void save()} />
            {readonly && (
              <Text color="secondary">
                This account is read-only. You can review setup, but cannot create or send a test.
              </Text>
            )}
          </VStack>
        </Card>
      )}
      {error && step !== 2 && (
        <Text role="alert" color="secondary">
          {error}
        </Text>
      )}
      <HStack justify="between">
        <Button
          label="Back"
          variant="secondary"
          isDisabled={step === 0}
          onClick={() => setStep((current) => Math.max(0, current - 1))}
        />
        {step < 2 && (
        <Button
          label="Next"
          variant="primary"
          onClick={() => {
            if (step === 0 && !eventType) setError('Choose an event type or enter a new name.');
            else if (step === 1 && !/^https?:\/\//i.test(targetUrl)) setError('Enter a valid HTTP or HTTPS URL.');
            else if (step === 1 && authType === 'BEARER' && !token.trim()) setError('Enter a bearer token.');
            else if (step === 1 && authType === 'API_KEY' && (!headerName.trim() || !token.trim()))
              setError('Enter the API key header name and value.');
            else if (step === 1 && authType === 'BASIC' && (!username.trim() || !password))
              setError('Enter a username and password.');
            else {
              setError('');
              setStep((current) => Math.min(2, current + 1));
            }
          }}
        />
        )}
      </HStack>
    </VStack>
    </PageTemplate>
  );
}
