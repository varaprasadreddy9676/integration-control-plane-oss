import { useState, useMemo } from 'react';
import { Typography } from '@/components/common/LegacyTypography';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { buildUrlWithOrgId, useNavigateWithParams } from '../../../utils/navigation';
import { usePaginatedTable } from '../../../hooks/usePaginatedTable';
import { Card, Space, Tooltip, Modal, Input, App, Divider, Select, Grid } from '@/components/common/controls';
import { Icon as GatewayIcon } from '../../../components/common/Icon';
import { ListPager } from '../../../components/common/ListPager';
import { RowTable, type RowTableColumn } from '../../../components/common/RowTable';
import { Button as Action } from '@astryxdesign/core/Button';
import { Text as AstryxText } from '@astryxdesign/core/Text';
import { DropdownMenu, DropdownMenuItem } from '@astryxdesign/core/DropdownMenu';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Link } from 'react-router-dom';
import { getAuthUser } from '../../../utils/auth-storage';
import { FEATURES, hasFeatureAccess, OPERATIONS } from '../../../utils/permissions';
import { ConfirmDialog } from '../../../components/common/ConfirmDialog';
import { StatePanel } from '../../../components/common/StatePanel';
import { InboundState, InboundSwitch } from '../components/InboundSwitch';
import { duplicateDefaults, inboundPurpose, isEmailInbound } from '../components/InboundSummary';
import { ListActions, SearchInput } from '../../../components/common/ListControls';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { cssVar, useDesignTokens, withAlpha } from '../../../design-system/utils';
import {
  getInboundIntegrations,
  deleteInboundIntegration,
  testInboundIntegration,
  listSenderProfiles,
  getApiBaseUrl,
} from '../../../services/api';
import { formatDateTime } from '../../../utils/format';
import { copyTextToClipboard } from '../../../utils/clipboard';
import { RequestPolicySummary } from '../../integrations/components/detail/shared/RequestPolicySummary';
import { markMorphSource } from '../../../design-system/view-transition';
import { prefetchDetailRoute } from '../../../app/route-prefetch';
import { Button } from '../../../components/common/LegacyButton';

const { Text } = Typography;

interface InboundIntegrationsRouteProps {
  hideHeader?: boolean;
  isActive?: boolean;
}

export const InboundIntegrationsRoute = ({
  hideHeader = false,
  isActive = true,
}: InboundIntegrationsRouteProps = {}) => {
  const navigate = useNavigateWithParams();
  const queryClient = useQueryClient();
  const { spacing } = useDesignTokens();
  const user = getAuthUser();
  const canWrite = hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.WRITE) && !user?.isPortalSession;
  const canDelete = hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.DELETE) && !user?.isPortalSession;
  const canTest = hasFeatureAccess(user?.role, FEATURES.INTEGRATIONS, OPERATIONS.EXECUTE) && !user?.isPortalSession;
  const { message: messageApi } = App.useApp();
  const screens = Grid.useBreakpoint();
  const isNarrow = !screens.md;

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | undefined>();
  const [pendingTestIntegration, setPendingTestIntegration] = useState<any>(null);
  const [curlModalOpen, setCurlModalOpen] = useState(false);
  const [curlIntegration, setCurlIntegration] = useState<any>(null);
  const [curlApiKey, setCurlApiKey] = useState('');
  const [curlInboundKey, setCurlInboundKey] = useState('');
  const [curlQueryParams, setCurlQueryParams] = useState<Array<{ name: string; value: string }>>([]);
  // Never prefill a real key: examples show a placeholder; callers use their own
  // integration-only key (Settings → API Keys).
  const defaultApiKey = '';

  // Test email modal state
  const [testEmailModalOpen, setTestEmailModalOpen] = useState(false);
  const [testEmailIntegration, setTestEmailIntegration] = useState<any>(null);
  const [testEmailAddress, setTestEmailAddress] = useState('');
  const [testFromEmail, setTestFromEmail] = useState('');
  const [testEmailSubject, setTestEmailSubject] = useState('Test Email from Integration Gateway');
  const [testEmailBody, setTestEmailBody] = useState(
    '<h1>Test Email</h1><p>This is a test email sent from the Integration Gateway.</p>'
  );
  const [isSendingTest, setIsSendingTest] = useState(false);

  // Pagination with auto-reset on filter changes
  const { currentPage, pageSize, setCurrentPage, setPageSize } = usePaginatedTable({
    defaultPageSize: 20,
    resetDeps: [searchQuery, statusFilter],
  });

  const inferCurlQueryParams = (integration: any) => {
    if (!integration) return [];
    const httpMethod = (integration.httpMethod || 'POST').toUpperCase();
    if (httpMethod !== 'GET') return [];

    const extractQueryParamsFromTemplate = (template?: string) => {
      const params = new Set<string>();
      if (!template || typeof template !== 'string') return params;
      const re = /\{\{\s*query\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
      let match = re.exec(template);
      while (match) {
        params.add(match[1]);
        match = re.exec(template);
      }
      return params;
    };

    const addDestructuredKeys = (params: Set<string>, source: string) => {
      source
        .split(',')
        .map((part) => part.trim())
        .forEach((part) => {
          if (!part) return;
          const withoutDefault = part.replace(/=.*$/, '').trim();
          const withoutSpread = withoutDefault.replace(/^\.\.\./, '').trim();
          const key = withoutSpread.split(':')[0]?.trim();
          if (key && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
            params.add(key);
          }
        });
    };

    const extractQueryParamsFromScript = (script?: string) => {
      const params = new Set<string>();
      if (!script || typeof script !== 'string') return params;

      const dotPatterns = [
        /\b(?:context|ctx)(?:\s*\?\.)?\s*\.\s*query(?:\s*\?\.)?\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/g,
        /\bquery(?:\s*\?\.)?\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)/g,
      ];
      for (const pattern of dotPatterns) {
        let match = pattern.exec(script);
        while (match) {
          params.add(match[1]);
          match = pattern.exec(script);
        }
      }

      const destructurePatterns = [/\{([^}]+)\}\s*=\s*(?:context|ctx)\s*\.\s*query\b/g, /\{([^}]+)\}\s*=\s*query\b/g];
      for (const pattern of destructurePatterns) {
        let match = pattern.exec(script);
        while (match) {
          addDestructuredKeys(params, match[1]);
          match = pattern.exec(script);
        }
      }

      return params;
    };

    const orgId = integration.orgId;
    const paramNames = new Set<string>();
    extractQueryParamsFromTemplate(integration.targetUrl).forEach((param) => paramNames.add(param));
    extractQueryParamsFromScript(integration.requestTransformation?.script).forEach((param) => paramNames.add(param));

    if ((paramNames.has('entityName') || paramNames.has('identifier')) && !paramNames.has('entityId')) {
      paramNames.add('entityId');
    }
    paramNames.delete('orgId');

    const defaultSampleValue = (name: string) => {
      if (name === 'entityId') return String(orgId ?? '<orgId>');
      return `sample_${name}`;
    };

    const preferredOrder = ['entityId', 'entityName', 'identifier'];
    const orderedNames = Array.from(paramNames).sort((a, b) => {
      const aIdx = preferredOrder.indexOf(a);
      const bIdx = preferredOrder.indexOf(b);
      if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
      if (aIdx !== -1) return -1;
      if (bIdx !== -1) return 1;
      return a.localeCompare(b);
    });

    return orderedNames.map((name) => ({ name, value: defaultSampleValue(name) }));
  };

  const buildInboundCurl = (
    integration: any,
    options?: { apiKey?: string; inboundKey?: string; queryParams?: Record<string, string> }
  ) => {
    if (!integration) return '';
    const apiBase = getApiBaseUrl();
    const base = apiBase.replace(/\/$/, '');
    const httpMethod = (integration.httpMethod || 'POST').toUpperCase();
    const orgId = integration.orgId;
    const headers: string[] = [];
    const apiKey = options?.apiKey?.trim();
    const inboundKey = options?.inboundKey?.trim();
    const inferredParams = inferCurlQueryParams(integration);
    const usesPublicRuntime =
      !integration.inboundAuthType || integration.inboundAuthType === 'NONE' || integration.inboundAuthType === 'HMAC';

    const queryEntries: Array<[string, string]> = [['orgId', String(orgId ?? '<orgId>')]];
    if (httpMethod === 'GET') {
      inferredParams.forEach((param) => {
        const customValue = options?.queryParams?.[param.name];
        queryEntries.push([param.name, customValue ?? param.value]);
      });
    }
    const queryString = new URLSearchParams(queryEntries).toString();
    const runtimePath = usesPublicRuntime ? 'public/integrations' : 'integrations';
    const url = `${base}/${runtimePath}/${encodeURIComponent(integration.type)}?${queryString}`;

    if (integration.inboundAuthType === 'API_KEY') {
      const headerName = (integration.inboundAuthConfig?.headerName || 'x-api-key').toLowerCase();
      if (headerName === 'x-api-key') {
        const value = inboundKey || apiKey || '<API_KEY>';
        headers.push(`-H "X-API-Key: ${value}"`);
      } else {
        headers.push(`-H "X-API-Key: ${apiKey || '<API_KEY>'}"`);
        headers.push(`-H "${headerName}: ${inboundKey || '<INBOUND_API_KEY>'}"`);
      }
    } else if (!usesPublicRuntime) {
      headers.push(`-H "X-API-Key: ${apiKey || '<API_KEY>'}"`);
    }

    if (httpMethod !== 'GET') {
      headers.push(`-H "Content-Type: application/json"`);
    }

    if (integration.inboundAuthType === 'BEARER') {
      headers.push(`-H "Authorization: Bearer <INBOUND_TOKEN>"`);
    } else if (integration.inboundAuthType === 'BASIC') {
      headers.push(`-H "Authorization: Basic <BASE64_USER_PASS>"`);
    } else if (integration.inboundAuthType === 'HMAC') {
      const messageIdHeader = integration.inboundAuthConfig?.messageIdHeader || 'X-Integration-ID';
      const timestampHeader = integration.inboundAuthConfig?.timestampHeader || 'X-Integration-Timestamp';
      const signatureHeader = integration.inboundAuthConfig?.signatureHeader || 'X-Integration-Signature';
      headers.push(`-H "${messageIdHeader}: <MESSAGE_ID>"`);
      headers.push(`-H "${timestampHeader}: <UNIX_TIMESTAMP>"`);
      headers.push(`-H "${signatureHeader}: <V1_HMAC_SIGNATURE>"`);
    }

    const communicationAction = integration.actions?.find((a: any) => a.kind === 'COMMUNICATION');
    const communicationConfig = communicationAction?.communicationConfig || {};
    const isEmailCommunication =
      integration.type === 'EMAIL' || communicationConfig.channel === 'EMAIL';
    const isRoutedEmail =
      communicationConfig.provider === 'ROUTED_EMAIL' && communicationConfig.senderRouting?.enabled === true;
    const senderField = communicationConfig.senderRouting?.sourceField || 'from';
    const fixedFromEmail = communicationConfig.smtp?.fromEmail || communicationConfig.fromEmail;

    let dataPart = '';
    if (httpMethod !== 'GET') {
      if (isEmailCommunication) {
        const sampleBody = {
          ...(isRoutedEmail
            ? { [senderField]: '<CONFIGURED_SENDER_EMAIL>' }
            : fixedFromEmail
              ? { from: fixedFromEmail }
              : {}),
          to: 'recipient@example.com',
          subject: 'Test Email',
          html: '<h1>Test</h1><p>This is a test email.</p>',
          attachments: [
            {
              filename: 'document.pdf',
              content: '<BASE64_ENCODED_PDF>',
              encoding: 'base64',
              contentType: 'application/pdf',
            },
          ],
        };
        dataPart = ` \\\n  --data-raw '${JSON.stringify(sampleBody, null, 2)}'`;
      } else {
        dataPart = ` \\\n  -d '{}'`;
      }
    }

    return `curl -X ${httpMethod} "${url}" \\\n  ${headers.join(' \\\n  ')}${dataPart}`;
  };

  const handleCopyCurl = (integration: any) => {
    setCurlIntegration(integration);
    setCurlApiKey(defaultApiKey);
    setCurlInboundKey('');
    setCurlQueryParams(inferCurlQueryParams(integration));
    setCurlModalOpen(true);
  };

  const handleConfirmCopyCurl = async () => {
    if (!curlIntegration) return;
    const queryParams = Object.fromEntries(curlQueryParams.map((param) => [param.name, param.value]));
    const curl = buildInboundCurl(curlIntegration, { apiKey: curlApiKey, inboundKey: curlInboundKey, queryParams });
    if (!curl) return;
    const copied = await copyTextToClipboard(curl);
    if (copied) {
      messageApi.success('Curl command copied');
      setCurlModalOpen(false);
    } else {
      messageApi.error('Failed to copy curl command — select and copy the text manually');
    }
  };

  // Fetch inbound integrations
  const { data: integrations = [], isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ['inbound-integrations'],
    queryFn: () => getInboundIntegrations(),
    enabled: isActive,
    staleTime: 60_000,
  });

  const { data: senderProfiles = [] } = useQuery({
    queryKey: ['senderProfiles'],
    queryFn: listSenderProfiles,
    staleTime: 30_000,
  });

  // Filter by search query, direction, and status
  const filteredIntegrations = useMemo(() => {
    // First filter to only INBOUND integrations
    let filtered = integrations.filter((integration: any) => integration.direction === 'INBOUND');

    // Apply status filter
    if (statusFilter === 'active') {
      filtered = filtered.filter((integration: any) => integration.isActive);
    } else if (statusFilter === 'inactive') {
      filtered = filtered.filter((integration: any) => !integration.isActive);
    }

    // Apply search filter
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter((integration: any) => {
        const nameMatch = integration.name.toLowerCase().includes(query);
        const typeMatch = integration.type.toLowerCase().includes(query);
        const urlMatch = integration.targetUrl?.toLowerCase().includes(query) || false;

        // For COMMUNICATION integrations, also search in channel/provider
        const isCommunication = integration.actions && integration.actions.length > 0;
        if (isCommunication) {
          const config = integration.actions[0]?.communicationConfig;
          const channelMatch = config?.channel?.toLowerCase().includes(query) || false;
          const providerMatch = config?.provider?.toLowerCase().includes(query) || false;
          return nameMatch || typeMatch || channelMatch || providerMatch;
        }

        return nameMatch || typeMatch || urlMatch;
      });
    }

    return filtered;
  }, [integrations, searchQuery, statusFilter]);

  // Delete integration
  const handleDelete = (integration: any) => {
    Modal.confirm({
      title: `Delete "${integration.name}"?`,
      content: 'This inbound integration will be removed and API calls will fail. This action cannot be undone.',
      okText: 'Delete',
      okType: 'danger',
      onOk: async () => {
        try {
          await deleteInboundIntegration(integration.id);
          messageApi.success('Inbound integration deleted successfully');
          queryClient.invalidateQueries({ queryKey: ['inbound-integrations'] });
        } catch (error: any) {
          messageApi.error(error.message || 'Failed to delete inbound integration');
        }
      },
    });
  };

  // Test integration (HTTP only) — confirmed first because it sends a real request.
  const runConfirmedTest = async (integration: any) => {
    const hide = messageApi.loading('Sending real test call...', 0);
    try {
      const response = (await testInboundIntegration(integration.id)) as any;
      hide();
      const statusText = response?.status ? ` (HTTP ${response.status})` : '';
      if (response?.success === false) {
        const reason = response.details || response.error || 'The destination rejected the request.';
        messageApi.error(`Test failed${statusText}: ${reason}`);
        return;
      }
      messageApi.success(`Test succeeded${statusText}.`);
    } catch (error: any) {
      hide();
      const reason =
        error?.data?.details ||
        error?.details ||
        error?.response?.data?.details ||
        error?.response?.data?.error ||
        error?.message ||
        'Could not reach the destination.';
      messageApi.error(`Test failed: ${reason}`);
    }
  };

  // Open test email modal (email integrations only)
  const handleOpenTestEmailModal = (integration: any) => {
    setTestEmailIntegration(integration);
    setTestEmailAddress('');
    setTestFromEmail('');
    setTestEmailSubject('Test Email from Integration Gateway');
    setTestEmailBody('<h1>Test Email</h1><p>This is a test email sent from the Integration Gateway.</p>');
    setTestEmailModalOpen(true);
  };

  const isTestSenderRoutingEnabled =
    testEmailIntegration?.actions?.[0]?.communicationConfig?.provider === 'ROUTED_EMAIL';

  // Send test email
  const handleSendTestEmail = async () => {
    if (!testEmailIntegration || !testEmailAddress) return;

    try {
      setIsSendingTest(true);

      const payload: Record<string, string> = {
        to: testEmailAddress,
        subject: testEmailSubject,
        html: testEmailBody,
      };
      if (isTestSenderRoutingEnabled && testFromEmail) {
        payload.from = testFromEmail;
      }

      const response = (await testInboundIntegration(testEmailIntegration.id, payload)) as any;

      if (response?.success) {
        const messageId = response.messageId || response.response?.messageId;
        messageApi.success(
          messageId
            ? `Test email sent. Message ID: ${messageId}`
            : response.message || 'Test email sent.'
        );
        setTestEmailModalOpen(false);
      } else {
        const reason = response?.details || response?.error || 'The mail server did not accept the email.';
        messageApi.error(`Test email failed: ${reason}`);
      }
    } catch (error: any) {
      const errorMsg =
        error?.data?.details ||
        error?.details ||
        error?.response?.data?.details ||
        error?.response?.data?.error ||
        error?.message ||
        'Failed to send test email';
      messageApi.error(`Test email failed: ${errorMsg}`);
    } finally {
      setIsSendingTest(false);
    }
  };

  const lastPage = Math.max(1, Math.ceil(filteredIntegrations.length / pageSize));
  const page = Math.min(currentPage, lastPage);
  const columns: RowTableColumn<any>[] = [
    {
      key: 'name',
      header: 'Name',
      width: 'minmax(12rem, 2fr)',
      render: (record) => (
        <div style={{ textAlign: 'left' }}>
          <Link
            to={buildUrlWithOrgId(`/inbound-integrations/${record.id}`)}
            state={{ title: record.name }}
            onClick={(event) => markMorphSource(event.currentTarget)}
            onMouseEnter={() => prefetchDetailRoute('inbound')}
            onFocus={() => prefetchDetailRoute('inbound')}
          >
            {record.name}
          </Link>
          <div>
            <Text type="supporting" color="secondary">
              <AstryxText type="code" maxLines={1} hasTruncateTooltip>{record.type}</AstryxText>
            </Text>
          </div>
          <RequestPolicySummary policy={record.requestPolicy || null} compact />
        </div>
      ),
    },
    {
      key: 'purpose',
      header: 'What it does',
      width: 'minmax(11rem, 2fr)',
      render: (record) => {
        const authType = record.inboundAuthType;
        const labels: Record<string, string> = {
          NONE: 'No Auth',
          API_KEY: 'API Key',
          BEARER: 'Bearer Token',
          BASIC: 'Basic Auth',
          HMAC: 'Signed request',
          OAUTH1: 'OAuth 1.0',
          OAUTH2: 'OAuth 2.0',
          CUSTOM: 'Custom',
          CUSTOM_HEADERS: 'Custom Headers',
        };
        const label = labels[authType] || authType;
        const value = (
          <Text type="supporting" color="secondary">
            {label}
          </Text>
        );
        return (
          <>
            <div>{inboundPurpose(record)}</div>
            {authType === 'NONE' ? (
              <Tooltip
                title="No authentication required — anyone with the URL can call this endpoint"
                mouseEnterDelay={0}
              >
                <span>{value}</span>
              </Tooltip>
            ) : (
              value
            )}
          </>
        );
      },
    },
    { key: 'state', header: 'State', width: '6rem', render: (record) => <InboundState active={record.isActive} /> },
    {
      key: 'changed',
      header: 'Last change',
      width: '7rem',
      render: (record) => <Text type="supporting">{formatDateTime(record.updatedAt)}</Text>,
    },
    {
      key: 'switch',
      header: 'On/off',
      width: '4rem',
      render: (record) => (
        <InboundSwitch id={record.id} record={record} disabled={!canWrite || record.isInherited} message={messageApi} />
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      width: '6rem',
      render: (record) => (
        <DropdownMenu
          button={{ label: 'More', 'aria-label': `More actions for ${record.name}`, size: 'sm', variant: 'ghost' }}
        >
          {canWrite && (
            <DropdownMenuItem
              label="Duplicate"
              isDisabled={record.isInherited}
              onClick={() =>
                navigate('/inbound-integrations/new?fullForm=1', { state: { duplicate: duplicateDefaults(record) } })
              }
            />
          )}
          {canWrite && (
            <DropdownMenuItem
              label="Edit"
              isDisabled={record.isInherited}
              onClick={() => navigate(`/inbound-integrations/${record.id}`, { state: { edit: true } })}
            />
          )}
          {canTest && (!record.actions?.length || isEmailInbound(record)) && (
            <DropdownMenuItem
              label="Test"
              isDisabled={!record.isActive}
              onClick={() =>
                isEmailInbound(record) ? handleOpenTestEmailModal(record) : setPendingTestIntegration(record)
              }
            />
          )}
          <DropdownMenuItem label="Copy curl" onClick={() => handleCopyCurl(record)} />
          {canDelete && (
            <DropdownMenuItem
              label="Delete"
              variant="destructive"
              isDisabled={record.isInherited}
              onClick={() => handleDelete(record)}
            />
          )}
        </DropdownMenu>
      ),
    },
  ];

  return (
    <PageTemplate
      {...(hideHeader ? {} : { title: 'Inbound integrations' })}
      description="Forward incoming requests to a service or send a message."
      compact
      actions={
        canWrite && (
          <Button
            type="primary"
            size="middle"
            icon={<GatewayIcon name="PlusOutlined" />}
            onClick={() => navigate('/inbound-integrations/new')}
          >
            Create
          </Button>
        )
      }
    >
      {/* Table with Compact Toolbar */}
      <section aria-label="Inbound integrations">
        {/* Compact Toolbar */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            gap: spacing[2],
            paddingBlock: spacing[2],
            borderBottom: 'var(--border-subtle)',
            alignItems: 'center',
          }}
        >
          <SearchInput
            value={searchQuery}
            onChange={setSearchQuery}
            isNarrow={isNarrow}
            label="Search inbound integrations"
          />

          {/* Status Filter */}
          <Select
            aria-label="Filter inbound integrations by status"
            placeholder="Status"
            value={statusFilter}
            onChange={setStatusFilter}
            className="ui-extracted-77a50c14cf"
            size="small"
            allowClear
            options={[
              { label: 'On', value: 'active' },
              { label: 'Off', value: 'inactive' },
            ]}
          />

          <ListActions
            onReset={() => {
              setSearchQuery('');
              setStatusFilter(undefined);
            }}
            onRefresh={() => queryClient.invalidateQueries({ queryKey: ['inbound-integrations'] })}
            refreshLabel="Refresh inbound integrations"
          />
        </div>

        {isError ? (
          <StatePanel
            glyph="disrupted"
            tone="critical"
            title="Could not load inbound integrations"
            description="Nothing was changed. Check your connection and try again."
            actions={<Action label="Try again" variant="secondary" isLoading={isFetching} onClick={() => void refetch()} />}
          />
        ) : (
          <>
            <RowTable
              label="Inbound integrations"
              columns={columns}
              rows={filteredIntegrations.slice((page - 1) * pageSize, page * pageSize)}
              rowKey={(record) => record.id}
              emptyText={
                isLoading ? 'Loading integrations' : integrations.length ? 'No matching integrations' : 'No inbound integrations yet'
              }
            />
            <ListPager
              page={page}
              lastPage={lastPage}
              summary={`${filteredIntegrations.length} inbound ${filteredIntegrations.length === 1 ? 'integration' : 'integrations'}`}
              pageSize={pageSize}
              pageSizes={[10, 20, 25, 50, 100]}
              onPage={setCurrentPage}
              onPageSize={setPageSize}
            />
          </>
        )}
      </section>

      <ConfirmDialog
        isOpen={pendingTestIntegration !== null}
        title={`Send a real test call to ${pendingTestIntegration?.name ?? 'this integration'}?`}
        description={`This sends a real request to ${pendingTestIntegration?.targetUrl || 'the configured destination'}.`}
        actionLabel="Send real test call"
        onClose={() => setPendingTestIntegration(null)}
        onConfirm={() => {
          const target = pendingTestIntegration;
          setPendingTestIntegration(null);
          if (target) void runConfirmedTest(target);
        }}
      />

      <Modal
        title="Copy curl command"
        open={curlModalOpen}
        onOk={handleConfirmCopyCurl}
        onCancel={() => setCurlModalOpen(false)}
        okText="Copy"
      >
        <Space direction="vertical" size="small" className="console-width-full">
          <Text type="secondary">
            {!curlIntegration?.inboundAuthType ||
            curlIntegration?.inboundAuthType === 'NONE' ||
            curlIntegration?.inboundAuthType === 'HMAC'
              ? 'This endpoint is public; no gateway API key is required.'
              : 'Provide the gateway API key to include it in the curl command.'}
          </Text>
          {curlIntegration?.inboundAuthType &&
            curlIntegration?.inboundAuthType !== 'NONE' &&
            curlIntegration?.inboundAuthType !== 'HMAC' && (
              <Input.Password
                aria-label="Gateway API key"
                placeholder="Gateway API Key (X-API-Key)"
                value={curlApiKey}
                onChange={(e) => setCurlApiKey(e.target.value)}
              />
            )}
          {curlIntegration?.inboundAuthType === 'API_KEY' && (
            <Input.Password
              aria-label="Inbound API key"
              placeholder="Inbound API Key (if required by integration)"
              value={curlInboundKey}
              onChange={(e) => setCurlInboundKey(e.target.value)}
            />
          )}
          {curlQueryParams.length > 0 && (
            <>
              <Divider className="console-margin-y-2" />
              <Text type="secondary">Sample query parameters (editable):</Text>
              {curlQueryParams.map((param) => (
                <Input
                  key={param.name}
                  aria-label={param.name}
                  addonBefore={param.name}
                  value={param.value}
                  onChange={(e) => {
                    const value = e.target.value;
                    setCurlQueryParams((prev) =>
                      prev.map((item) => (item.name === param.name ? { ...item, value } : item))
                    );
                  }}
                />
              ))}
            </>
          )}
        </Space>
      </Modal>

      {/* Test Email Modal */}
      <Modal
        title="Send test email"
        open={testEmailModalOpen}
        onOk={handleSendTestEmail}
        onCancel={() => setTestEmailModalOpen(false)}
        okText={isSendingTest ? 'Sending...' : 'Send email'}
        confirmLoading={isSendingTest}
        width={600}
      >
        <Space direction="vertical" size="middle" className="console-width-full">
          {isTestSenderRoutingEnabled && (
            <div>
              <Text strong className="console-block-margin-bottom-2">
                From Email (Sender Profile)
              </Text>
              <Select
                aria-label="Sender profile"
                placeholder="Select sender profile (uses default if not specified)"
                value={testFromEmail || undefined}
                onChange={(val) => setTestFromEmail(val)}
                allowClear
                size="large"
                disabled={isSendingTest}
                className="console-width-full"
                options={(senderProfiles as any[]).map((p) => ({
                  label: `${p.name} <${p.fromEmail}>`,
                  value: p.fromEmail,
                }))}
              />
            </div>
          )}
          <div>
            <Text strong className="console-block-margin-bottom-2">
              Recipient Email *
            </Text>
            <Input
              type="email"
              aria-label="Recipient email"
              placeholder="recipient@example.com"
              value={testEmailAddress}
              onChange={(e) => setTestEmailAddress(e.target.value)}
              size="large"
              disabled={isSendingTest}
            />
          </div>

          <div>
            <Text strong className="console-block-margin-bottom-2">
              Subject *
            </Text>
            <Input
              aria-label="Subject"
              placeholder="Email subject"
              value={testEmailSubject}
              onChange={(e) => setTestEmailSubject(e.target.value)}
              size="large"
              disabled={isSendingTest}
            />
          </div>

          <div>
            <Text strong className="console-block-margin-bottom-2">
              Email Body (HTML) *
            </Text>
            <Input.TextArea
              aria-label="Email body"
              placeholder="<h1>Hello!</h1><p>This is a test email.</p>"
              value={testEmailBody}
              onChange={(e) => setTestEmailBody(e.target.value)}
              rows={6}
              disabled={isSendingTest}
            />
          </div>
        </Space>
      </Modal>
    </PageTemplate>
  );
};
