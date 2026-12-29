import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { CodeBlock } from '@astryxdesign/core/CodeBlock';
import { Collapsible } from '@astryxdesign/core/Collapsible';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { RadioList, RadioListItem } from '@astryxdesign/core/RadioList';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useAuth } from '../../app/auth-context';
import { useTenant } from '../../app/tenant-context';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { FilterBar } from '../../components/common/FilterBar';
import { MetaTag } from '../../components/common/MetaTag';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { scrambleReveal } from '../../design-system/delight';
import { useNotify } from '../../hooks/useNotify';
import {
  type ApiKey,
  type CreatedApiKey,
  createApiKey,
  downloadMcpServer,
  getApiBaseUrl,
  listApiKeys,
  purgeApiKey,
  revokeApiKey,
} from '../../services/api';
import { copyTextToClipboard } from '../../utils/clipboard';
import { formatDateTime } from '../../utils/format';
import { roleLabel } from '../../utils/labels';
import { RelativeTime } from '../../components/common/RelativeTime';

/** Ready-to-paste .mcp.json using the key that was just created. */
const buildMcpConfigSnippet = (rawKey: string): string => {
  const baseUrl = getApiBaseUrl();
  const env = baseUrl.includes('validation.') ? 'validation' : 'production';
  return JSON.stringify(
    {
      mcpServers: {
        'integration-gateway': {
          command: 'node',
          args: ['/path/to/icp-mcp-server/src/index.js'],
          env: { ICP_ENV: env, ICP_API_BASE_URL: baseUrl, ICP_API_KEY: rawKey },
        },
      },
    },
    null,
    2
  );
};

const STATUS_OPTIONS = [
  { value: 'all', label: 'All statuses' },
  { value: 'active', label: 'Active' },
  { value: 'revoked', label: 'Revoked' },
];

export const ApiKeysRoute = () => {
  const queryClient = useQueryClient();
  const { orgId } = useTenant();
  const { user } = useAuth();
  // A key belongs to one organization. A super admin may still look at every key without choosing one.
  const needsOrg = !orgId;
  const canList = !needsOrg || user?.role === 'SUPER_ADMIN';
  const notify = useNotify();
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'revoked'>('all');
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState('');
  const [scope, setScope] = useState<'user' | 'integrations'>('user');
  const [createdKey, setCreatedKey] = useState<CreatedApiKey | null>(null);
  // The new key decodes into view; copy always uses the real value.
  const [shownKey, setShownKey] = useState('');
  useEffect(() => scrambleReveal(createdKey?.key ?? '', setShownKey), [createdKey?.key]);
  const [isDownloadingMcp, setIsDownloadingMcp] = useState(false);
  const [pending, setPending] = useState<{ key: ApiKey; action: 'revoke' | 'delete' } | null>(null);

  const handleDownloadMcpServer = async () => {
    setIsDownloadingMcp(true);
    try {
      await downloadMcpServer();
      notify.success('MCP server downloaded. See the README inside for setup.');
    } catch (error) {
      const detail = error instanceof Error ? error.message : 'unexpected error';
      notify.error(`Couldn't download the MCP server: ${detail}`);
    } finally {
      setIsDownloadingMcp(false);
    }
  };

  const { data: keys = [], isLoading, error, refetch } = useQuery({ queryKey: ['api-keys', orgId], queryFn: listApiKeys, enabled: canList });

  const filteredKeys = keys.filter((key) => {
    const search = searchText.trim().toLowerCase();
    const matchesSearch = !search || key.name.toLowerCase().includes(search) || (key.createdBy ?? '').toLowerCase().includes(search) || key.prefix.toLowerCase().includes(search);
    const matchesStatus = statusFilter === 'all' || (statusFilter === 'active' ? !key.revokedAt : Boolean(key.revokedAt));
    return matchesSearch && matchesStatus;
  });

  const createMutation = useMutation({
    mutationFn: (input: { name: string; scope: 'user' | 'integrations' }) => createApiKey(input.name, input.scope),
    onSuccess: (key) => {
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
      setIsCreateOpen(false);
      setName('');
      setScope('user');
      setCreatedKey(key);
    },
    onError: (err: any) => notify.error(err.message || 'Failed to create API key'),
  });

  const revokeMutation = useMutation({
    mutationFn: revokeApiKey,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
      notify.success('API key revoked');
    },
    onError: (err: any) => notify.error(err.message || 'Failed to revoke API key'),
    onSettled: () => setPending(null),
  });

  const purgeMutation = useMutation({
    mutationFn: purgeApiKey,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['api-keys'] });
      notify.success('API key deleted');
    },
    onError: (err: any) => notify.error(err.message || 'Failed to delete API key'),
    onSettled: () => setPending(null),
  });

  const handleCopy = async (text: string) => {
    const success = await copyTextToClipboard(text);
    if (success) notify.success('Copied to clipboard');
    else notify.error('Could not copy. Select and copy manually.');
  };

  const submitCreate = () => {
    if (!name.trim()) {
      setNameError('Give this key a name so you can identify it later');
      return;
    }
    createMutation.mutate({ name: name.trim(), scope });
  };

  const filtered = Boolean(searchText || statusFilter !== 'all');

  return (
    <PageTemplate
      className="api-key-workspace"
      contentClassName="api-key-workspace__content"
      title="API keys"
      description="Keys let a script or another system use this gateway without signing in. You can revoke a key at any time."
      actions={
        <Stack direction="horizontal" gap={2} wrap="wrap">
          <Button label="Refresh" variant="secondary" isDisabled={!canList} isLoading={isLoading} onClick={() => void refetch()} />
          <Button
            label="Download MCP Server"
            variant="secondary"
            isLoading={isDownloadingMcp}
            tooltip="Get the MCP server package (zip) to run with Claude Code, Codex, or any MCP client. Pair it with an API key from this page."
            onClick={() => void handleDownloadMcpServer()}
          />
          <Button label="Create API Key" variant="primary" isDisabled={needsOrg} onClick={() => setIsCreateOpen(true)} />
        </Stack>
      }
    >
      <Stack gap={4}>
        {needsOrg && (
          <Banner
            status="info"
            title="Choose an organization first"
            description="A new key belongs to one organization. Choose it with the organization switcher at the top of the page, then create the key."
          />
        )}
        <FilterBar
          rightSlot={filtered ? <Button label="Clear filters" variant="ghost" size="sm" onClick={() => { setSearchText(''); setStatusFilter('all'); }} /> : null}
        >
          <Grid columns={{ minWidth: 220, max: 2 }} gap={3} width="100%">
            <TextInput label="Search API keys" placeholder="Name, owner or start of the key" value={searchText} onChange={setSearchText} />
            <Selector label="Status" value={statusFilter} options={STATUS_OPTIONS} onChange={(value) => setStatusFilter(value as typeof statusFilter)} />
          </Grid>
        </FilterBar>

        {error && (
          <Banner
            status="error"
            title="Could not load API keys"
            description={error instanceof Error ? error.message : 'An unexpected error occurred.'}
            endContent={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refetch()} />}
          />
        )}

        {canList && <section aria-label="API key directory">
          <Stack direction="horizontal" justify="between" align="center" wrap="wrap">
            <Text weight="semibold">API keys</Text>
            <Text type="supporting" color="secondary">
              Showing {filteredKeys.length} of {keys.length}
            </Text>
          </Stack>
          {isLoading ? (
            <Text color="secondary">Loading API keys</Text>
          ) : error && keys.length === 0 ? null : filteredKeys.length === 0 ? (
            <StatePanel
              glyph="searching"
              tone="neutral"
              size="compact"
              title={keys.length ? 'No API keys match these filters' : 'No API keys yet'}
              description={keys.length ? 'Change or clear a filter to see the full list.' : 'Create one for a script or a system that needs to use this gateway.'}
              actions={keys.length || needsOrg ? undefined : <Button label="Create API Key" variant="primary" onClick={() => setIsCreateOpen(true)} />}
            />
          ) : (
            <RowTable<ApiKey>
              label="API keys"
              rows={filteredKeys}
              rowKey={(key) => key.id}
              columns={[
                {
                  key: 'name',
                  header: 'Name',
                  width: 'minmax(0, 2fr)',
                  render: (key) => (
                    <Stack gap={0}>
                      <Text weight="semibold">{key.name}</Text>
                      <Text type="code" size="sm" color="secondary">{key.prefix}…</Text>
                    </Stack>
                  ),
                },
                {
                  key: 'role',
                  header: 'Role',
                  render: (key) =>
                    key.role === 'API_KEY' ? (
                      <StatusBadge label="Integrations only" variant="info" showIcon={false} size="small" />
                    ) : (
                      <MetaTag variant="neutral">{roleLabel(key.role)}</MetaTag>
                    ),
                },
                { key: 'owner', header: 'Owner', render: (key) => <Text>{key.createdBy || 'Unknown'}</Text> },
                { key: 'created', header: 'Created', render: (key) => <Text>{formatDateTime(key.createdAt)}</Text> },
                {
                  key: 'used',
                  header: 'Last used',
                  render: (key) => (key.lastUsedAt ? <Text><RelativeTime value={key.lastUsedAt} /></Text> : <Text type="supporting" color="secondary">Never</Text>),
                },
                {
                  key: 'status',
                  header: 'Status',
                  width: '6rem',
                  render: (key) => (key.revokedAt ? <StatusBadge label="Revoked" variant="neutral" showIcon={false} size="small" /> : <StatusBadge label="Active" variant="success" showIcon={false} size="small" />),
                },
                {
                  key: 'actions',
                  header: 'Actions',
                  width: '7rem',
                  render: (key) =>
                    key.revokedAt ? (
                      <Button label="Delete" variant="destructive" size="sm" aria-label={`Delete ${key.name}`} onClick={() => setPending({ key, action: 'delete' })} />
                    ) : (
                      <Button label="Revoke" variant="destructive" size="sm" aria-label={`Revoke ${key.name}`} onClick={() => setPending({ key, action: 'revoke' })} />
                    ),
                },
              ]}
            />
          )}
        </section>}
      </Stack>

      <Dialog isOpen={isCreateOpen} onOpenChange={setIsCreateOpen} aria-label="Create API key" purpose="form" width={480}>
        <Stack gap={3} padding={4}>
          <Text type="large">Create API Key</Text>
          <TextInput
            label="Name"
            isRequired
            placeholder="e.g. CI pipeline, MCP server, laptop script"
            value={name}
            status={nameError ? { type: 'error', message: nameError } : undefined}
            onChange={(value) => { setName(value.slice(0, 100)); setNameError(''); }}
          />
          <RadioList label="Access" value={scope} onChange={(value) => setScope(value as typeof scope)}>
            <RadioListItem value="user" label="Same as me" description="For your own scripts and MCP clients." />
            <RadioListItem value="integrations" label="Run integrations only" description="For a partner or system that calls this organization's integrations. It can run and view them, and nothing else." />
          </RadioList>
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setIsCreateOpen(false)} />
            <Button label="Create" variant="primary" isLoading={createMutation.isPending} onClick={submitCreate} />
          </Stack>
        </Stack>
      </Dialog>

      {/* The key is shown once. Escape and clicking outside do not close this; only the button does. */}
      <Dialog isOpen={Boolean(createdKey)} onOpenChange={() => {}} aria-label="API key created" purpose="form" width={560}>
        <Stack gap={3} padding={4}>
          <Text type="large">API key created</Text>
          <Banner status="warning" title="Copy this key now. You won't be able to see it again." description="If you lose it, revoke this key and create a new one." />
          <Text weight="semibold">{createdKey?.name}</Text>
          <Stack direction="horizontal" gap={2} align="end">
            <TextInput label="New API key" isReadOnly value={shownKey} onChange={() => {}} />
            <Button label="Copy" variant="secondary" onClick={() => createdKey && void handleCopy(createdKey.key)} />
          </Stack>
          <Collapsible defaultIsOpen={false} trigger={<Text weight="semibold">Use with an MCP client (Claude Code, Codex, Cursor)</Text>}>
            <Stack gap={2} paddingBlockStart={2}>
              <ol>
                <li>
                  Click <Text as="span" weight="semibold">Download MCP Server</Text> on this page and unzip it.
                </li>
                <li>
                  In the unzipped folder, run <Text as="span" type="code">npm install</Text> (needs Node.js 18 or newer). Without it the server can't start and your client only says it couldn't connect.
                </li>
                <li>
                  Paste the config below into your client's MCP config and change <Text as="span" type="code">args</Text> to the absolute path of <Text as="span" type="code">src/index.js</Text> in that folder. It already includes your new key, which won't be shown again.
                </li>
                <li>
                  Restart the client and ask it to run <Text as="span" type="code">gateway_health</Text>. <Text as="span" type="code">auth.ok</Text> should be <Text as="span" type="code">true</Text>. The bundled README has the Claude Code and Codex versions.
                </li>
              </ol>
              {createdKey && (
                <>
                  <CodeBlock code={buildMcpConfigSnippet(createdKey.key)} language="json" maxHeight={260} width="100%" hasCopyButton={false} />
                  <div>
                    <Button label="Copy config" variant="secondary" size="sm" onClick={() => void handleCopy(buildMcpConfigSnippet(createdKey.key))} />
                  </div>
                </>
              )}
            </Stack>
          </Collapsible>
          <Stack direction="horizontal" justify="end">
            <Button label="Done, I've copied it" variant="primary" onClick={() => setCreatedKey(null)} />
          </Stack>
        </Stack>
      </Dialog>

      <ConfirmDialog
        isOpen={pending?.action === 'revoke'}
        onClose={() => setPending(null)}
        title="Revoke this API key?"
        description={`Anything that uses "${pending?.key.name ?? ''}" loses access at once. This cannot be undone.`}
        actionLabel="Revoke"
        destructive
        isBusy={revokeMutation.isPending}
        onConfirm={() => { if (pending) revokeMutation.mutate(pending.key.id); }}
      />
      <ConfirmDialog
        isOpen={pending?.action === 'delete'}
        onClose={() => setPending(null)}
        title="Permanently delete this API key?"
        description="This removes it from the list entirely and cannot be undone."
        actionLabel="Delete"
        destructive
        isBusy={purgeMutation.isPending}
        onConfirm={() => { if (pending) purgeMutation.mutate(pending.key.id); }}
      />
    </PageTemplate>
  );
};
