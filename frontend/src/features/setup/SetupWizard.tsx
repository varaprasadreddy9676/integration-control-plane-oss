import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Button } from '@astryxdesign/core/Button';
import { FormLayout } from '@astryxdesign/core/FormLayout';
import { Layout, LayoutContent, LayoutFooter, LayoutHeader } from '@astryxdesign/core/Layout';
import { HStack, StackItem, VStack } from '@astryxdesign/core/Stack';
import { Step, Stepper } from '@astryxdesign/core/Stepper';
import { Heading, Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { resolveApiBase } from '../../utils/api-base';
import { getAuthToken, setAuthToken, setAuthUser } from '../../utils/auth-storage';
import { copyTextToClipboard } from '../../utils/clipboard';
import './setup.css';

const API = resolveApiBase(import.meta.env.VITE_API_BASE_URL);
const EXAMPLES_PATH = '/examples';
type Choice = 'example' | 'http' | 'blank';
type SetupStatus = { needsSetup: boolean; requiresSetupCode: boolean; adminExists?: boolean };
type ApiResult<T> = { response: Response; body: T & { error?: string } };

async function call<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  const response = await fetch(`${API}${path}`, init);
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  return { response, body };
}

export function SetupWizard() {
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [status, setStatus] = useState<SetupStatus | null>(null);
  const [examplesAvailable, setExamplesAvailable] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [setupCode, setSetupCode] = useState('');
  const [organization, setOrganization] = useState('');
  const [choice, setChoice] = useState<Choice>('http');
  const [apiKey, setApiKey] = useState('');
  const [eventUrl, setEventUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [copyFailed, setCopyFailed] = useState(false);
  const [isUnreachable, setIsUnreachable] = useState(false);
  // Set once the organization exists, so a second try continues from there instead of creating it again.
  const [orgId, setOrgId] = useState<number | null>(null);

  const loadStatus = useCallback(async () => {
    setIsUnreachable(false);
    try {
      const { response, body } = await call<SetupStatus>('/setup/status');
      if (!response.ok || typeof body.needsSetup !== 'boolean') throw new Error('No setup status');
      setStatus(body);
      if (body.adminExists) {
        setStep(1);
        if (!getAuthToken()) navigate('/login', { replace: true });
      }
      if (!body.needsSetup) navigate('/login', { replace: true });
    } catch {
      setIsUnreachable(true);
    }
  }, [navigate]);

  useEffect(() => { void loadStatus(); }, [loadStatus]);

  // The examples list needs a signed-in person, so it is asked for once the account exists.
  useEffect(() => {
    if (step === 0) return undefined;
    let active = true;
    void fetch(`${API}/examples`, { headers: { Authorization: `Bearer ${getAuthToken()}` } })
      .then((response) => active && setExamplesAvailable(response.ok))
      .catch(() => undefined);
    return () => { active = false; };
  }, [step === 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const labels = useMemo(() => ['Administrator', 'Organization', 'Starting point'], []);

  async function createAdmin() {
    setError('');
    setBusy(true);
    try {
      const { response, body } = await call<{ accessToken: string; user: { id: string; email: string; role: string; orgId: number | null; isActive: boolean } }>('/setup/admin', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password, setupCode: setupCode || undefined }),
      });
      if (!response.ok) throw new Error(body.error || 'Could not create the administrator account.');
      setAuthToken(body.accessToken);
      setAuthUser(body.user);
      window.dispatchEvent(new Event('auth-storage'));
      setStep(1);
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not create the administrator account.'); }
    finally { setBusy(false); }
  }

  async function createOrganization(headers: Record<string, string>) {
    const { response, body } = await call<{ org: { orgId: number } }>('/setup/organization', {
      method: 'POST', headers, body: JSON.stringify({ name: organization }),
    });
    if (!response.ok) throw new Error(body.error || 'Could not create the organization.');
    const id = body.org.orgId;
    setOrgId(id);
    for (const storage of [localStorage, sessionStorage]) {
      storage.setItem('integration_gateway_org_id', String(id));
      storage.setItem('integration_gateway_entity_rid', String(id));
    }
    return id;
  }

  function complete() {
    localStorage.setItem('show_first_run_checklist', 'true');
    setError('');
    setStep(3);
  }

  async function finish() {
    setError('');
    setBusy(true);
    try {
      const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${getAuthToken()}` };
      const id = orgId ?? await createOrganization(headers);
      if (choice === 'http') {
        const source = await call(`/event-sources/${id}`, { method: 'PUT', headers, body: JSON.stringify({ type: 'http_push', config: {}, isActive: true }) });
        if (!source.response.ok) throw new Error(source.body.error || 'Could not enable HTTP event intake.');
        const key = await call<{ key: string }>(`/api-keys?orgId=${id}`, { method: 'POST', headers, body: JSON.stringify({ name: 'First event source', scope: 'user' }) });
        if (!key.response.ok) throw new Error(key.body.error || 'Event intake is on, but the API key could not be created.');
        setApiKey(key.body.key);
        setEventUrl(`${API.replace(/\/api\/v\d+\/?$/, '')}/api/v1/events/push?orgId=${id}`);
      }
      complete();
    } catch (err) { setError(err instanceof Error ? err.message : 'Could not finish setup.'); }
    finally { setBusy(false); }
  }

  async function copy(label: string, value: string) {
    const isCopied = await copyTextToClipboard(value);
    setCopyFailed(!isCopied);
    if (!isCopied) return;
    setCopied(label);
    window.setTimeout(() => setCopied(''), 1600);
  }

  if (isUnreachable) return <main className="setup-loading"><VStack gap={3} hAlign="center">
    <Text role="alert">Setup could not start because the server did not answer. Check that the gateway is running, then try again.</Text>
    <Button label="Try again" variant="primary" onClick={() => void loadStatus()} />
  </VStack></main>;
  if (!status) return <main className="setup-loading"><Text>Preparing your setup…</Text></main>;
  if (!status.needsSetup) return null;

  const curl = [
    `curl -X POST '${eventUrl}'`,
    `  -H 'X-API-Key: ${apiKey}'`,
    `  -H 'Content-Type: application/json'`,
    `  -d '{"eventType":"ORDER_PLACED","payload":{"orderId":"123"}}'`,
  ].join('\n');

  return (
    <main className="setup-root">
      <Layout height="auto" contentWidth={720} padding={5} defaultHasDividers
        header={<LayoutHeader hasDivider={false}><VStack gap={4}>
          <VStack gap={1}><Text color="secondary">Integration Gateway · first run</Text><Heading level={1}>Let’s get your workspace ready</Heading><Text color="secondary">Three short steps. Your account and configuration stay on this server.</Text></VStack>
          {step < 3 && <Stepper activeStep={step} orientation="horizontal" label="Setup progress" indicatorPosition="on-track" horizontalOptions={{ minimumStepWidth: 112, collapsedVariant: 'withLabelAndControls' }}>{labels.map((label, index) => <Step key={label} step={index} label={label} />)}</Stepper>}
        </VStack></LayoutHeader>}
        content={<LayoutContent role="main">
          {step === 0 && <VStack gap={4}>
            <VStack gap={1}><Heading level={2}>Create your administrator account</Heading><Text color="secondary">This account can manage every organization. There are no default credentials.</Text></VStack>
            <FormLayout>
              <TextInput label="Your name" value={name} onChange={setName} autoComplete="name" isRequired />
              <TextInput label="Email" type="email" value={email} onChange={setEmail} autoComplete="email" isRequired />
              <TextInput label="Password" type="password" value={password} onChange={setPassword} autoComplete="new-password" description="At least 12 characters, with uppercase and lowercase letters, a number, and a symbol." isRequired />
              {status.requiresSetupCode && <TextInput label="One-time setup code" value={setupCode} onChange={setSetupCode} autoComplete="one-time-code" description="Printed once in the backend log. With Docker run: docker compose logs backend | grep 'setup code'." isRequired />}
            </FormLayout>
          </VStack>}
          {step === 1 && <VStack gap={4}>
            <VStack gap={1}><Heading level={2}>Name your organization</Heading><Text color="secondary">Organizations keep integrations, events, users, and credentials grouped together.</Text></VStack>
            <TextInput label="Organization name" value={organization} onChange={setOrganization} placeholder="Acme Health" autoComplete="organization" isRequired />
            <Text color="secondary">Organization code: {organization.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'my-organization'}</Text>
          </VStack>}
          {step === 2 && <VStack gap={3}>
            <VStack gap={1}><Heading level={2}>Choose a starting point</Heading><Text color="secondary">You can change these settings any time.</Text></VStack>
            {examplesAvailable && <Button label="Start from an example" variant={choice === 'example' ? 'primary' : 'secondary'} onClick={() => setChoice('example')} />}
            <Button label="Connect an event source" variant={choice === 'http' ? 'primary' : 'secondary'} onClick={() => setChoice('http')} />
            <Text color="secondary">Enable HTTP push now and get a ready-to-copy URL and API key.</Text>
            <Button label="Start blank" variant={choice === 'blank' ? 'primary' : 'secondary'} onClick={() => setChoice('blank')} />
          </VStack>}
          {step === 3 && <VStack gap={4}>
            <VStack gap={1}><Heading level={2}>Your workspace is ready</Heading><Text color="secondary">Sign-in is active. You can return to these settings whenever you need them.</Text></VStack>
            {choice === 'http' && !apiKey && <Text>Receiving events over HTTP is not ready yet. Turn it on in Settings, Event source, and create a key in Administration, API keys.</Text>}
            {copyFailed && <Text role="alert">The browser did not allow copying. Select the text and copy it yourself. The API key is shown only once.</Text>}
            {choice === 'http' && apiKey && <VStack gap={2} className="setup-code-panel">
              <Text>HTTP event URL</Text><Text type="code">{eventUrl}</Text><Button label={copied === 'url' ? 'URL copied' : 'Copy URL'} onClick={() => void copy('url', eventUrl)} />
              <Text>API key · shown once</Text><Text type="code">{apiKey}</Text><Button label={copied === 'key' ? 'Key copied' : 'Copy key'} onClick={() => void copy('key', apiKey)} />
              <Text>Example request</Text><pre>{curl}</pre><Button label={copied === 'curl' ? 'Request copied' : 'Copy request'} onClick={() => void copy('curl', curl)} />
            </VStack>}
            {choice === 'example' && <Button label="Browse examples" variant="secondary" href={EXAMPLES_PATH} as={Link} />}
          </VStack>}
          {error && <Text role="alert" color="secondary">{error}</Text>}
          {error && step === 2 && orgId !== null && <Text color="secondary">Your organization was created. Try again, choose another starting point, or continue and finish this later in Settings.</Text>}
        </LayoutContent>}
        footer={step < 3 ? <LayoutFooter hasDivider><HStack gap={3} vAlign="center">
          <StackItem size="fill"><Text color="secondary">{step + 1} of 3</Text></StackItem>
          {step === 2 && orgId === null && <Button label="Back" variant="secondary" isDisabled={busy} onClick={() => { setError(''); setStep(1); }} />}
          {step === 2 && orgId !== null && error && <Button label="Continue without it" variant="secondary" isDisabled={busy} onClick={complete} />}
          {step === 0 && <Button label="Create account" variant="primary" isLoading={busy} onClick={() => void createAdmin()} />}
          {step === 1 && <Button label="Continue" variant="primary" isDisabled={!organization.trim()} onClick={() => setStep(2)} />}
          {step === 2 && <Button label="Finish setup" variant="primary" isLoading={busy} onClick={() => void finish()} />}
        </HStack></LayoutFooter> : <LayoutFooter hasDivider><HStack gap={3} wrap="wrap">
          <Button label="Go to dashboard" variant="primary" onClick={() => navigate(`/dashboard?orgId=${localStorage.getItem('integration_gateway_org_id')}`, { replace: true })} />
          <Button label="Open System check" variant="secondary" href="/status/system" as={Link} />
          {examplesAvailable && choice !== 'example' && <Button label="Browse examples" variant="ghost" href={EXAMPLES_PATH} as={Link} />}
        </HStack></LayoutFooter>}
      />
    </main>
  );
}
