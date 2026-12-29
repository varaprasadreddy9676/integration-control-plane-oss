import { LoadingState } from '@/components/common/ConsoleStates';
import { StatusBadge } from '@/components/common/StatusBadge';
import { useEffect, useState } from 'react';
import { VStack, HStack } from '@astryxdesign/core/Layout';
import { Heading, Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { TextInput } from '@astryxdesign/core/TextInput';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Card } from '@astryxdesign/core/Card';
import { Link } from '@astryxdesign/core/Link';
import { Selector } from '@astryxdesign/core/Selector';
import {
  deleteSignInProvider,
  getSignInProviders,
  listAdminOrgSummaries,
  saveSignInProvider,
  type AdminOrgSummary,
  type SignInProvider,
} from '../../services/api';
import { ProviderMark } from '../auth/ProviderMark';
import './sign-in-providers.css';
import { confirmAction } from '../../utils/confirm-action';

type ProviderType = SignInProvider['type'];

const TYPE_OPTIONS: Array<{ value: ProviderType; label: string }> = [
  { value: 'google', label: 'Google' },
  { value: 'microsoft', label: 'Microsoft' },
  { value: 'github', label: 'GitHub' },
  { value: 'oidc', label: 'Other (OpenID Connect)' },
];

// Organization roles only: the backend refuses SUPER_ADMIN and ADMIN, which reach every organization.
const ROLE_OPTIONS = [
  { value: 'VIEWER', label: 'Viewer (read-only)' },
  { value: 'ORG_USER', label: 'Organization user' },
  { value: 'INTEGRATION_EDITOR', label: 'Integration editor' },
  { value: 'ORG_ADMIN', label: 'Organization admin' },
];

const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i;

/** Numbered setup steps per provider: what an administrator does in the provider's own console. */
const SETUP: Record<ProviderType, { console: { label: string; href: string }; steps: string[] }> = {
  google: {
    console: { label: 'Google Cloud Console → Clients', href: 'https://console.cloud.google.com/auth/clients' },
    steps: [
      'Open Google Cloud Console → Google Auth Platform → Clients and choose “Create client”.',
      'Application type: Web application. Give it a name, for example the name of this console.',
      'Under “Authorized redirect URIs”, add the callback URL shown above.',
      'Create the client, then copy its Client ID and Client secret into the fields below.',
    ],
  },
  microsoft: {
    console: { label: 'Microsoft Entra admin center → App registrations', href: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade' },
    steps: [
      'Open Microsoft Entra admin center → App registrations → New registration.',
      'Redirect URI: choose “Web” and paste the callback URL shown above. Register the app.',
      'From the app’s Overview, copy the Application (client) ID and the Directory (tenant) ID.',
      'Open Certificates & secrets → New client secret, and copy the secret’s Value (not its ID).',
    ],
  },
  github: {
    console: { label: 'GitHub → Settings → Developer settings → OAuth Apps', href: 'https://github.com/settings/developers' },
    steps: [
      'Open GitHub → Settings → Developer settings → OAuth Apps → New OAuth App (or the same under your organization).',
      'Homepage URL: the address of this console. Authorization callback URL: the callback URL shown above.',
      'Register the app, copy the Client ID, then choose “Generate a new client secret” and copy it.',
      'People sign in with the primary email on their GitHub account; GitHub must show it as verified.',
    ],
  },
  oidc: {
    console: { label: 'How OpenID Connect sign-in works', href: 'https://openid.net/developers/how-connect-works/' },
    steps: [
      'In your identity provider (for example Okta, Keycloak or Auth0), create a web application using the authorization code flow.',
      'Add the callback URL shown above as an allowed redirect URI.',
      'Copy the issuer URL (it serves /.well-known/openid-configuration), the client ID and the client secret into the fields below.',
      'Make sure the provider returns the email address and marks it as verified.',
    ],
  },
};

const defaultLabel = (type: ProviderType) =>
  `Continue with ${type === 'oidc' ? 'SSO' : TYPE_OPTIONS.find((option) => option.value === type)?.label}`;

const roleLabel = (role: string) => ROLE_OPTIONS.find((option) => option.value === role)?.label || role;

export function SignInProvidersSection({ onNotice }: { onNotice: (message: string) => void }) {
  const [providers, setProviders] = useState<SignInProvider[]>([]);
  const [callbackUrl, setCallbackUrl] = useState<string>();
  const [orgs, setOrgs] = useState<AdminOrgSummary[]>([]);
  const [draft, setDraft] = useState<Partial<SignInProvider> | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = () =>
    getSignInProviders()
      .then((result) => { setProviders(result.providers); setCallbackUrl(result.callbackUrl); })
      .catch(() => {
        setCallbackUrl((current) => current ?? '');
        onNotice('Sign-in providers could not be loaded.');
      });

  useEffect(() => {
    void reload();
    void listAdminOrgSummaries().then(setOrgs).catch(() => setOrgs([]));
    // Load once when the section opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const orgOptions = orgs.map((org) => ({ value: String(org.orgId), label: org.name ? `${org.name} (Org ${org.orgId})` : `Org ${org.orgId}` }));
  const orgLabel = (orgId: number) => orgOptions.find((option) => option.value === String(orgId))?.label || `Org ${orgId}`;

  const run = (key: string, action: () => Promise<unknown>, done?: string) => {
    setBusy(key);
    return action()
      .then(() => reload())
      .then(() => { if (done) onNotice(done); })
      .catch((error) => onNotice(error instanceof Error ? error.message : 'The change could not be saved.'))
      .finally(() => setBusy(null));
  };

  const startAdd = () =>
    setDraft({ type: 'google', label: defaultLabel('google'), clientId: '', clientSecret: '', allowedDomains: [], enabled: true, order: providers.length + 1, autoJoinRules: [] });

  const saveDraft = () => {
    if (!draft) return;
    const rules = draft.autoJoinRules || [];
    const badRule = rules.find((rule) => !DOMAIN_PATTERN.test(rule.domain.replace(/^@/, '')) || !Number.isInteger(rule.orgId) || rule.orgId < 1 || !ROLE_OPTIONS.some((option) => option.value === rule.role));
    if (badRule) { onNotice('Each join rule needs an email domain such as example.com, an organization and a role.'); return; }
    const cleaned = { ...draft, autoJoinRules: rules.map((rule) => ({ ...rule, domain: rule.domain.replace(/^@/, '').toLowerCase() })) };
    void run('save', () => saveSignInProvider(cleaned), 'Sign-in provider saved.').then(() => setDraft(null));
  };

  const updateRule = (index: number, patch: Partial<SignInProvider['autoJoinRules'][number]>) =>
    setDraft((current) => current && { ...current, autoJoinRules: (current.autoJoinRules || []).map((rule, i) => (i === index ? { ...rule, ...patch } : rule)) });

  const type = (draft?.type || 'google') as ProviderType;
  const setup = SETUP[type];

  return (
    <VStack gap={4}>
      <HStack justify="between" vAlign="start" wrap="wrap" gap={2}>
        <Text color="secondary">
          Let people sign in with an account they already have. Each provider is set up once, in that provider’s own console.
        </Text>
        {!draft && <Button label="Add a provider" variant="secondary" onClick={startAdd} />}
      </HStack>

      <Card padding={3} variant="muted">
        <VStack gap={2}>
          <Text weight="semibold">Callback URL</Text>
          <Text type="supporting" color="secondary">Register this exact address in every provider. It must match character for character.</Text>
          <HStack gap={2} vAlign="center" wrap="wrap">
            {callbackUrl === undefined ? <LoadingState /> : (
              <Text type="code" className="sign-in-providers__url">{callbackUrl || 'Callback URL unavailable'}</Text>
            )}
            <Button label="Copy" variant="secondary" isDisabled={!callbackUrl} onClick={() => {
              if (callbackUrl) void navigator.clipboard.writeText(callbackUrl).then(() => onNotice('Callback URL copied.'));
            }} />
          </HStack>
        </VStack>
      </Card>

      {providers.length === 0 && !draft && (
        <Card padding={4}>
          <VStack gap={1}>
            <Text weight="semibold">No sign-in providers yet</Text>
            <Text color="secondary">People sign in with their email and password. Add Google, Microsoft, GitHub or another provider to show a button on the login page.</Text>
          </VStack>
        </Card>
      )}

      {providers.length > 0 && (
        <VStack gap={2}>
          {providers.map((provider) => (
            <Card key={provider.id} padding={3}>
              <HStack justify="between" vAlign="center" wrap="wrap" gap={2}>
                <HStack gap={2} vAlign="center">
                  <ProviderMark type={provider.type} />
                  <VStack gap={0}>
                    <Text weight="semibold">{provider.label}</Text>
                    <Text type="supporting" color="secondary">
                      {TYPE_OPTIONS.find((option) => option.value === provider.type)?.label}
                      {provider.allowedDomains.length ? ` · only ${provider.allowedDomains.join(', ')}` : ''}
                      {provider.autoJoinRules.length ? ` · ${provider.autoJoinRules.length} join rule${provider.autoJoinRules.length === 1 ? '' : 's'}` : ''}
                    </Text>
                  </VStack>
                  <StatusBadge label={provider.readOnly ? 'Set by server environment' : provider.enabled ? 'On' : 'Off'} variant={provider.readOnly ? 'neutral' : provider.enabled ? 'success' : 'neutral'} />
                </HStack>
                {!provider.readOnly && (
                  <HStack gap={1}>
                    <Button label="Edit" variant="secondary" onClick={() => setDraft({ ...provider })} />
                    <Button label={provider.enabled ? 'Turn off' : 'Turn on'} variant="ghost" isLoading={busy === `toggle-${provider.id}`} onClick={() => void run(`toggle-${provider.id}`, () => saveSignInProvider({ ...provider, enabled: !provider.enabled }))} />
                    <Button label="Remove" variant="ghost" isLoading={busy === `remove-${provider.id}`} onClick={() => { void confirmAction({ title: `Remove “${provider.label}”?`, content: 'People will no longer see this sign-in button.', okText: 'Remove', isDanger: true }).then((confirmed) => { if (confirmed) void run(`remove-${provider.id}`, () => deleteSignInProvider(provider.id), 'Provider removed.'); }); }} />
                  </HStack>
                )}
              </HStack>
            </Card>
          ))}
        </VStack>
      )}

      {draft && (
        <Card padding={4}>
          <VStack gap={4}>
            <Heading level={3}>{draft.id ? `Edit ${draft.label}` : 'Add a sign-in provider'}</Heading>

            <Selector
              label="Provider"
              options={TYPE_OPTIONS}
              value={type}
              isDisabled={Boolean(draft.id)}
              onChange={(next) => next && setDraft({ ...draft, type: next as ProviderType, label: defaultLabel(next as ProviderType) })}
            />

            <Card padding={3} variant="muted">
              <VStack gap={2}>
                <Text weight="semibold">How to set this up</Text>
                <ol className="sign-in-providers__steps">
                  {setup.steps.map((step) => <li key={step}><Text>{step}</Text></li>)}
                </ol>
                <Link href={setup.console.href} isExternalLink>{setup.console.label}</Link>
              </VStack>
            </Card>

            <TextInput label="Button text" value={draft.label || ''} onChange={(label) => setDraft({ ...draft, label })} />
            {type === 'microsoft' && <TextInput label="Directory (tenant) ID" value={draft.directoryId || ''} onChange={(directoryId) => setDraft({ ...draft, directoryId })} description="From the app’s Overview page in Microsoft Entra." />}
            {type === 'oidc' && <TextInput label="Issuer URL" value={draft.issuerUrl || ''} onChange={(issuerUrl) => setDraft({ ...draft, issuerUrl })} description="For example https://login.example.com/realms/main" />}
            <TextInput label="Client ID" value={draft.clientId || ''} onChange={(clientId) => setDraft({ ...draft, clientId })} />
            <TextInput label="Client secret" type="password" value={draft.clientSecret || ''} onChange={(clientSecret) => setDraft({ ...draft, clientSecret })} description={draft.id ? 'Stored encrypted. Leave as it is to keep the current secret.' : 'Stored encrypted.'} />
            <TextInput
              label="Allowed email domains"
              value={(draft.allowedDomains || []).join(', ')}
              onChange={(value) => setDraft({ ...draft, allowedDomains: value.split(',').map((item) => item.trim()).filter(Boolean) })}
              description="Optional. For example example.com, example.org. Leave empty to allow any email."
            />
            <TextInput
              label="Position on the login page"
              value={String(draft.order ?? 1)}
              onChange={(value) => setDraft({ ...draft, order: Number(value) || 0 })}
              description="Lower numbers appear first."
            />
            <CheckboxInput label="Show this button on the login page" value={draft.enabled !== false} onChange={(enabled) => setDraft({ ...draft, enabled })} />

            <VStack gap={2}>
              <Text weight="semibold">People without an account</Text>
              <Text color="secondary">
                By default, only people who already have an account here can sign in. Add a rule to let anyone with an email at your domain
                join an organization the first time they sign in.
              </Text>
              {(draft.autoJoinRules || []).map((rule, index) => (
                <Card key={rule.id || index} padding={3} variant="muted">
                  <VStack gap={2}>
                    <HStack gap={2} wrap="wrap" vAlign="end" className="sign-in-providers__rule">
                      <TextInput label="Email domain" value={rule.domain} onChange={(domain) => updateRule(index, { domain })} placeholder="example.com" />
                      <Selector label="Joins organization" options={orgOptions} value={rule.orgId ? String(rule.orgId) : ''} onChange={(value) => updateRule(index, { orgId: Number(value) })} />
                      <Selector label="As" options={ROLE_OPTIONS} value={rule.role} onChange={(value) => value && updateRule(index, { role: value })} />
                    </HStack>
                    <HStack justify="between" vAlign="center" wrap="wrap">
                      <Text type="supporting" color="secondary">
                        {rule.domain && rule.orgId ? `Anyone with an @${rule.domain.replace(/^@/, '')} email joins ${orgLabel(rule.orgId)} as ${roleLabel(rule.role)}.` : 'Fill in all three to activate this rule.'}
                      </Text>
                      <Button label="Remove rule" variant="ghost" onClick={() => setDraft({ ...draft, autoJoinRules: (draft.autoJoinRules || []).filter((_, i) => i !== index) })} />
                    </HStack>
                  </VStack>
                </Card>
              ))}
              <HStack>
                <Button label="Add a rule" variant="secondary" onClick={() => setDraft({ ...draft, autoJoinRules: [...(draft.autoJoinRules || []), { domain: '', orgId: 0, role: 'VIEWER' }] })} />
              </HStack>
            </VStack>

            <HStack justify="end" gap={2}>
              <Button label="Cancel" variant="ghost" onClick={() => setDraft(null)} />
              <Button label={draft.id ? 'Save changes' : 'Add provider'} variant="primary" isLoading={busy === 'save'} onClick={saveDraft} />
            </HStack>
          </VStack>
        </Card>
      )}
    </VStack>
  );
}
