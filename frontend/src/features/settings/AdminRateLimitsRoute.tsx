import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { CheckboxInput } from '@astryxdesign/core/CheckboxInput';
import { Dialog } from '@astryxdesign/core/Dialog';
import { Grid } from '@astryxdesign/core/Grid';
import { NumberInput } from '@astryxdesign/core/NumberInput';
import { ProgressBar } from '@astryxdesign/core/ProgressBar';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Switch } from '@astryxdesign/core/Switch';
import { Text } from '@astryxdesign/core/Text';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useAuth } from '../../app/auth-context';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { LoadingState } from '../../components/common/ConsoleStates';
import { FilterBar } from '../../components/common/FilterBar';
import { PageTemplate } from '../../components/common/PageTemplate';
import { RowTable } from '../../components/common/RowTable';
import { StatePanel } from '../../components/common/StatePanel';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useNotify } from '../../hooks/useNotify';
import {
  type AdminRateLimitItem,
  bulkApplyAdminRateLimits,
  bulkApplyAdminRequestPolicy,
  bulkResetAdminRateLimits,
  exportAdminRateLimits,
  listAdminRateLimits,
  resetAdminRateLimit,
  updateAdminRateLimit,
} from '../../services/api';
import { useNavigateWithParams } from '../../utils/navigation';
import { RequestPolicySummary } from '../integrations/components/detail/shared/RequestPolicySummary';
import { formatDateTime } from '../../utils/format';
import { OrganizationSelector, useOrganizations } from './components/OrganizationSelector';

export const RateLimitIntegrationMetadata = ({ record }: { record: AdminRateLimitItem }) => (
  <Stack gap={1}>
    <Text weight="semibold">{record.name}</Text>
    <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
      <Text type="code" color="secondary" maxLines={1} hasTruncateTooltip>{record.type}</Text>
      <Text color="secondary">{record.direction === 'INBOUND' ? 'Inbound' : 'Outbound'}</Text>
      {!record.isActive && <StatusBadge label="Inactive" variant="neutral" size="small" />}
    </Stack>
    {record.direction === 'INBOUND' && <RequestPolicySummary policy={record.requestPolicy || null} compact />}
  </Stack>
);

export const RateLimitRefreshNotice = ({ onRetry }: { onRetry: () => void }) => (
  <Banner
    status="warning"
    title="Refresh failed"
    description="Showing the most recently loaded values."
    endContent={<Button label="Try again" variant="secondary" size="sm" onClick={onRetry} />}
  />
);

const limitText = (limit: LimitForm) =>
  limit.enabled ? `${limit.maxRequests} requests every ${limit.windowSeconds} seconds` : 'no limit';

const plural = (count: number, noun: string) => `${count.toLocaleString()} ${noun}${count === 1 ? '' : 's'}`;

/** "12 integrations in 3 organizations": what a bulk action is about to reach. */
export const describeReach = (reach: { total: number; organizations?: number }) =>
  `${plural(reach.total, 'integration')}${reach.organizations ? ` in ${plural(reach.organizations, 'organization')}` : ''}`;

const buildLimitLabel = (item: AdminRateLimitItem) => {
  if (!item.rateLimits?.enabled) return 'Off';
  return limitText({ enabled: true, maxRequests: item.rateLimits.maxRequests ?? 100, windowSeconds: item.rateLimits.windowSeconds ?? 60 });
};

/** One CIDR, IP or origin per line, or separated by commas. */
export const splitPolicyLines = (value?: string) =>
  String(value || '')
    .split(/\r?\n|,/)
    .map((entry) => entry.trim())
    .filter(Boolean);

interface LimitForm {
  enabled: boolean;
  maxRequests: number | null;
  windowSeconds: number | null;
}
interface PolicyForm {
  ips: string;
  origins: string;
  clearIps: boolean;
  clearOrigins: boolean;
  setLimit: boolean;
  enabled: boolean;
  maxRequests: number | null;
  windowSeconds: number | null;
}

const EMPTY_POLICY: PolicyForm = { ips: '', origins: '', clearIps: false, clearOrigins: false, setLimit: false, enabled: true, maxRequests: 100, windowSeconds: 60 };

/** Only what was filled in or deliberately removed. A blank list is left out, so existing lists stay. */
export function policyChanges(form: PolicyForm) {
  const ips = splitPolicyLines(form.ips);
  const origins = splitPolicyLines(form.origins);
  return {
    ...(form.clearIps ? { allowedIpCidrs: [] } : ips.length ? { allowedIpCidrs: ips } : {}),
    ...(form.clearOrigins ? { allowedBrowserOrigins: [] } : origins.length ? { allowedBrowserOrigins: origins } : {}),
    ...(form.setLimit ? { rateLimit: { enabled: form.enabled, maxRequests: form.maxRequests ?? 100, windowSeconds: form.windowSeconds ?? 60 } } : {}),
  };
}

/** The same change in words, one sentence each, for the confirmation. */
export function describePolicyChanges(form: PolicyForm) {
  const change = policyChanges(form);
  const list = (label: string, entries: string[] | undefined, removed: string) =>
    !entries ? `${label}: stays as it is.` : entries.length ? `${label}: replaced with ${entries.join(', ')}.` : `${label}: removed. ${removed}`;
  return [
    list('IP addresses', change.allowedIpCidrs, 'Calls from any IP address will be accepted.'),
    list('Browser addresses', change.allowedBrowserOrigins, 'Calls from any website will be accepted.'),
    change.rateLimit ? `Rate limit: ${limitText(form)}.` : 'Rate limit: stays as it is.',
  ].join(' ');
}

/** The two numbers a limit needs, or the messages saying which is missing. */
export function validateLimit(form: { maxRequests: number | null; windowSeconds: number | null }) {
  const errors: { maxRequests?: string; windowSeconds?: string } = {};
  if (!form.maxRequests || form.maxRequests < 1) errors.maxRequests = 'Enter how many requests are allowed';
  if (!form.windowSeconds || form.windowSeconds < 1) errors.windowSeconds = 'Enter the number of seconds';
  return errors;
}

const DIRECTIONS = [
  { label: 'Outbound', value: 'OUTBOUND' },
  { label: 'Inbound', value: 'INBOUND' },
];
const ENABLED = [
  { label: 'Limit on', value: 'enabled' },
  { label: 'Limit off', value: 'disabled' },
  { label: 'All', value: 'all' },
];
const PAGE_SIZES = ['10', '25', '50'].map((value) => ({ label: `${value} per page`, value }));

interface Ask {
  title: string;
  description: string;
  actionLabel: string;
  destructive?: boolean;
  run: () => Promise<void>;
}

function LimitFields({ form, errors, onChange }: { form: LimitForm; errors: ReturnType<typeof validateLimit>; onChange: (change: Partial<LimitForm>) => void }) {
  return (
    <>
      <Switch label="Limit requests" value={form.enabled} onChange={(value) => onChange({ enabled: value })} />
      <NumberInput label="Max requests" min={1} value={form.maxRequests} status={errors.maxRequests ? { type: 'error', message: errors.maxRequests } : undefined} onChange={(value) => onChange({ maxRequests: value })} />
      <NumberInput label="Window (seconds)" min={1} value={form.windowSeconds} status={errors.windowSeconds ? { type: 'error', message: errors.windowSeconds } : undefined} onChange={(value) => onChange({ windowSeconds: value })} />
    </>
  );
}

export const AdminRateLimitsRoute = () => {
  const { user } = useAuth();
  const isAdmin = user?.role === 'SUPER_ADMIN' || user?.role === 'ADMIN';
  const navigate = useNavigateWithParams();
  const notify = useNotify();
  const [search, setSearch] = useState('');
  const [filterOrgId, setFilterOrgId] = useState<number | null>(null);
  const [filterDirection, setFilterDirection] = useState<string | null>(null);
  const [filterEnabled, setFilterEnabled] = useState<'enabled' | 'disabled' | 'all'>('enabled');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [editTarget, setEditTarget] = useState<AdminRateLimitItem | null>(null);
  const [editForm, setEditForm] = useState<LimitForm>({ enabled: false, maxRequests: 100, windowSeconds: 60 });
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkForm, setBulkForm] = useState<LimitForm>({ enabled: true, maxRequests: 100, windowSeconds: 60 });
  const [policyOpen, setPolicyOpen] = useState(false);
  const [policyForm, setPolicyForm] = useState<PolicyForm>(EMPTY_POLICY);
  const [errors, setErrors] = useState<ReturnType<typeof validateLimit>>({});
  const [saving, setSaving] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [asking, setAsking] = useState(false);
  const [checking, setChecking] = useState(false);
  const { nameOf } = useOrganizations(isAdmin);

  const bulkFilters = useMemo(
    () => ({
      orgId: filterOrgId ?? undefined,
      direction: filterDirection ?? undefined,
      enabled: filterEnabled === 'all' ? undefined : filterEnabled === 'enabled',
      search: search || undefined,
    }),
    [filterOrgId, filterDirection, filterEnabled, search]
  );
  const filterPayload = useMemo(() => ({ ...bulkFilters, page, limit: pageSize }), [bulkFilters, page, pageSize]);
  const filtered = Boolean(search || filterOrgId || filterDirection || filterEnabled !== 'enabled');

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['adminRateLimits', filterPayload],
    queryFn: () => listAdminRateLimits(filterPayload),
    enabled: isAdmin,
    staleTime: 5 * 1000,
  });

  const items = data?.items || [];
  const total = data?.total || 0;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  const advance = async () => {
    if (!ask) return;
    setAsking(true);
    try {
      await ask.run();
    } finally {
      setAsking(false);
      setAsk(null);
    }
  };

  const guarded = async (work: () => Promise<void>, failed: string) => {
    try {
      await work();
    } catch (error: any) {
      notify.error(error?.message || failed);
    }
  };

  /** Count what the filters reach right now, then ask. Bulk changes never start without this. */
  const askBulk = async (filters: typeof bulkFilters, build: (reach: string) => Ask) => {
    setChecking(true);
    await guarded(async () => {
      const reach = await listAdminRateLimits({ ...filters, limit: 1 });
      if (!reach.total) {
        notify.info('No integration matches these filters, so there is nothing to change.');
        return;
      }
      const where = filters.orgId ? `Only ${nameOf(filters.orgId)}.` : 'No organization is chosen, so this covers every organization.';
      const status = filters.enabled === undefined ? '' : ` Only integrations whose limit is ${filters.enabled ? 'on' : 'off'} now.`;
      setAsk(build(`${describeReach(reach)}. ${where}${status}`));
    }, 'Could not count the integrations. Nothing was changed.');
    setChecking(false);
  };

  const clearFilters = () => {
    setSearch('');
    setFilterOrgId(null);
    setFilterDirection(null);
    setFilterEnabled('all');
    setPage(1);
  };

  const handleExportCsv = () => guarded(() => exportAdminRateLimits(bulkFilters), 'Failed to export');

  const openEdit = (record: AdminRateLimitItem) => {
    setEditTarget(record);
    setErrors({});
    setEditForm({ enabled: record.rateLimits?.enabled ?? false, maxRequests: record.rateLimits?.maxRequests ?? 100, windowSeconds: record.rateLimits?.windowSeconds ?? 60 });
  };

  const saveEdit = async () => {
    const found = validateLimit(editForm);
    setErrors(found);
    if (Object.keys(found).length || !editTarget) return;
    setSaving(true);
    await guarded(async () => {
      await updateAdminRateLimit(editTarget.id, { enabled: editForm.enabled, maxRequests: editForm.maxRequests as number, windowSeconds: editForm.windowSeconds as number });
      notify.success('Rate limits updated');
      setEditTarget(null);
      void refetch();
    }, 'Failed to update rate limits');
    setSaving(false);
  };

  const applyDefaults = () => {
    const found = validateLimit(bulkForm);
    setErrors(found);
    if (Object.keys(found).length) return;
    const limits = { ...bulkForm };
    void askBulk(bulkFilters, (reach) => ({
      title: 'Set this limit on all of them?',
      description: `This changes ${reach} Each one gets: ${limitText(limits)}. Their own limits are replaced.`,
      actionLabel: 'Set limit',
      destructive: true,
      run: () =>
        guarded(async () => {
          const result = await bulkApplyAdminRateLimits({
            filters: bulkFilters,
            rateLimits: { enabled: limits.enabled, maxRequests: limits.maxRequests as number, windowSeconds: limits.windowSeconds as number },
            mode: 'override',
            confirmAll: true,
          });
          notify.success(`Limit set on ${plural(result.matched, 'integration')}`);
          setBulkOpen(false);
          void refetch();
        }, 'Could not set the limits'),
    }));
  };

  const applyPolicy = () => {
    const found = policyForm.setLimit && policyForm.enabled ? validateLimit(policyForm) : {};
    setErrors(found);
    if (Object.keys(found).length) return;
    const requestPolicy = policyChanges(policyForm);
    if (!Object.keys(requestPolicy).length) {
      notify.info('Nothing is filled in, so there is nothing to change.');
      return;
    }
    const filters = { ...bulkFilters, direction: 'INBOUND' };
    void askBulk(filters, (reach) => ({
      title: 'Change who may call these integrations?',
      description: `This changes ${reach} ${describePolicyChanges(policyForm)}`,
      actionLabel: 'Apply',
      destructive: true,
      run: () =>
        guarded(async () => {
          const result = await bulkApplyAdminRequestPolicy({ filters, requestPolicy, mode: 'override', confirmAll: true });
          notify.success(`Access rules changed on ${plural(result.matched, 'inbound integration')}`);
          setPolicyOpen(false);
          void refetch();
        }, 'Could not change the access rules'),
    }));
  };

  const disableLimits = () =>
    askBulk(bulkFilters, (reach) => ({
      title: 'Turn off rate limits?',
      description: `This turns the limit off for ${reach} They will accept or send any number of requests.`,
      actionLabel: 'Turn off limits',
      destructive: true,
      run: () =>
        guarded(async () => {
          const result = await bulkApplyAdminRateLimits({ filters: bulkFilters, rateLimits: { enabled: false }, mode: 'merge', confirmAll: true });
          notify.success(`Limit turned off on ${plural(result.matched, 'integration')}`);
          void refetch();
        }, 'Could not turn off the limits'),
    }));

  const resetUsage = () =>
    askBulk(bulkFilters, (reach) => ({
      title: 'Start counting again from zero?',
      description: `This clears the request counters of ${reach} The limits themselves stay the same.`,
      actionLabel: 'Reset counters',
      run: () =>
        guarded(async () => {
          const result = await bulkResetAdminRateLimits({ ...bulkFilters, confirmAll: true });
          notify.success(`Counters reset for ${plural(result.integrations, 'integration')}`);
          void refetch();
        }, 'Could not reset the counters'),
    }));

  const resetOne = (record: AdminRateLimitItem) =>
    setAsk({
      title: 'Start counting again from zero?',
      description: `This clears the current request counter of ${record.name}. Its limit stays the same.`,
      actionLabel: 'Reset counter',
      run: () =>
        guarded(async () => {
          await resetAdminRateLimit(record.id);
          notify.success('Counter reset');
          void refetch();
        }, 'Could not reset the counter'),
    });

  return (
    <PageTemplate title="Rate limits" description="How many requests each integration may handle in a period of time, for all organizations.">
      {!isAdmin ? (
        <StatePanel title="Admin access required" description="You need an admin account to manage rate limits." size="compact" />
      ) : (
        <Card padding={4}>
          <Stack gap={4}>
            <FilterBar rightSlot={filtered ? <Button label="Clear filters" variant="ghost" size="sm" onClick={clearFilters} /> : null}>
            <Grid columns={{ minWidth: 200, max: 4 }} gap={3} width="100%">
              <TextInput label="Search by name or type" value={search} onChange={(value) => { setSearch(value); setPage(1); }} />
              <OrganizationSelector value={filterOrgId} onChange={(value) => { setFilterOrgId(value); setPage(1); }} />
              <Selector label="Direction" placeholder="Any direction" hasClear value={filterDirection} options={DIRECTIONS} onChange={(value) => { setFilterDirection(value || null); setPage(1); }} />
              <Selector label="Status" value={filterEnabled} options={ENABLED} onChange={(value) => { setFilterEnabled(value as typeof filterEnabled); setPage(1); }} />
            </Grid>
            </FilterBar>

            <Stack gap={2}>
              <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
                <Button label="Refresh" variant="secondary" onClick={() => void refetch()} />
                <Text type="supporting" color="secondary">These buttons work on every integration that matches the filters, not only this page. You see how many before anything changes.</Text>
              </Stack>
              <Stack direction="horizontal" gap={2} wrap="wrap">
                <Button label="Export CSV" variant="secondary" size="sm" onClick={() => void handleExportCsv()} />
                <Button label="Set limits" variant="secondary" size="sm" onClick={() => { setErrors({}); setBulkForm({ enabled: true, maxRequests: 100, windowSeconds: 60 }); setBulkOpen(true); }} />
                <Button label="Set access rules" variant="secondary" size="sm" isDisabled={filterDirection === 'OUTBOUND'} onClick={() => { setErrors({}); setPolicyForm(EMPTY_POLICY); setPolicyOpen(true); }} />
                <Button label="Reset counters" variant="secondary" size="sm" isDisabled={checking} onClick={() => void resetUsage()} />
                <Button label="Turn off limits" variant="destructive" size="sm" isDisabled={checking} onClick={() => void disableLimits()} />
              </Stack>
            </Stack>

            {isError && !data ? (
              <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load rate limits" description="Nothing was changed." actions={<Button label="Try again" variant="secondary" size="sm" onClick={() => void refetch()} />} />
            ) : isLoading ? (
              <LoadingState />
            ) : items.length === 0 ? (
              <StatePanel glyph="searching" tone="neutral" size="compact" title="No integrations match" description="Change or clear the filters to see more." />
            ) : (
              <>
                {isError && <RateLimitRefreshNotice onRetry={() => void refetch()} />}
                <RowTable<AdminRateLimitItem>
                  label="Rate limits"
                  rows={items}
                  rowKey={(row) => String(row.id)}
                  columns={[
                    { key: 'integration', header: 'Integration', width: 'minmax(0, 2fr)', render: (row) => <RateLimitIntegrationMetadata record={row} /> },
                    { key: 'org', header: 'Organization', render: (row) => <Text>{nameOf(row.orgId)}</Text> },
                    { key: 'limit', header: 'Limit', render: (row) => <Text>{buildLimitLabel(row)}</Text> },
                    { key: 'policy', header: 'Access rules', render: (row) => (row.direction === 'INBOUND' ? <RequestPolicySummary policy={row.requestPolicy || null} compact /> : <Text>—</Text>) },
                    {
                      key: 'usage',
                      header: 'Usage',
                      render: (row) => {
                        if (!row.rateLimits?.enabled) return <Text>—</Text>;
                        const used = row.status?.current ?? 0;
                        const limit = row.status?.limit ?? row.rateLimits?.maxRequests ?? 0;
                        return (
                          <Stack gap={1}>
                            <Text>{`${used} / ${limit}`}</Text>
                            <ProgressBar label={`Usage of ${row.name}`} isLabelHidden value={limit ? Math.min(100, Math.round((used / limit) * 100)) : 0} max={100} />
                          </Stack>
                        );
                      },
                    },
                    { key: 'reset', header: 'Reset at', render: (row) => <Text>{formatDateTime(row.status?.resetAt)}</Text> },
                    {
                      key: 'actions',
                      header: 'Actions',
                      width: 'minmax(0, 1.5fr)',
                      render: (row) => (
                        <Stack direction="horizontal" gap={1} wrap="wrap">
                          <Button label="Open" variant="secondary" size="sm" aria-label={`Open ${row.name}`} onClick={() => navigate(row.direction === 'INBOUND' ? `/inbound-integrations/${row.id}` : `/integrations/${row.id}`)} />
                          <Button label="Edit" variant="secondary" size="sm" aria-label={`Edit limits for ${row.name}`} onClick={() => openEdit(row)} />
                          <Button label="Reset counter" variant="secondary" size="sm" aria-label={`Reset counter of ${row.name}`} isDisabled={!row.rateLimits?.enabled} onClick={() => resetOne(row)} />
                        </Stack>
                      ),
                    },
                  ]}
                />
              </>
            )}

            {total > 0 && (
              <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap">
                <Text color="secondary">{`Page ${page} of ${lastPage} · ${total.toLocaleString()} integrations`}</Text>
                <Stack direction="horizontal" gap={2} align="center">
                  <Selector label="Rows per page" value={String(pageSize)} options={PAGE_SIZES} onChange={(value) => { setPageSize(Number(value)); setPage(1); }} />
                  <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => setPage(page - 1)} />
                  <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => setPage(page + 1)} />
                </Stack>
              </Stack>
            )}
          </Stack>
        </Card>
      )}

      <Dialog isOpen={Boolean(editTarget)} onOpenChange={(open) => { if (!open) setEditTarget(null); }} aria-label="Edit rate limits" purpose="form" width={440}>
        <Stack gap={3} padding={4}>
          <Text type="large">{editTarget ? `Edit rate limits · ${editTarget.name}` : 'Edit rate limits'}</Text>
          <LimitFields form={editForm} errors={errors} onChange={(change) => { setEditForm((prev) => ({ ...prev, ...change })); setErrors({}); }} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setEditTarget(null)} />
            <Button label="Save" variant="primary" isLoading={saving} onClick={() => void saveEdit()} />
          </Stack>
        </Stack>
      </Dialog>

      <Dialog isOpen={bulkOpen} onOpenChange={setBulkOpen} aria-label="Set limits" purpose="form" width={440}>
        <Stack gap={3} padding={4}>
          <Text type="large">Set limits</Text>
          <Text color="secondary">Gives every integration that matches the filters the same limit.</Text>
          <LimitFields form={bulkForm} errors={errors} onChange={(change) => { setBulkForm((prev) => ({ ...prev, ...change })); setErrors({}); }} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setBulkOpen(false)} />
            <Button label="Continue" variant="primary" isLoading={checking} onClick={applyDefaults} />
          </Stack>
        </Stack>
      </Dialog>

      <Dialog isOpen={policyOpen} onOpenChange={setPolicyOpen} aria-label="Set access rules" purpose="form" width={620}>
        <Stack gap={3} padding={4}>
          <Text type="large">Set access rules</Text>
          <Text color="secondary">Decides who may call the inbound integrations that match the filters. Anything you leave blank stays as it is.</Text>
          <TextArea label="Allowed IP addresses" description="One address or range per line. Calls from any other address are refused. This replaces the lists they have now." placeholder={'203.0.113.10\n203.0.113.0/24'} isOptional isDisabled={policyForm.clearIps} value={policyForm.ips} onChange={(value) => setPolicyForm((prev) => ({ ...prev, ips: value }))} />
          <CheckboxInput label="Remove the IP address lists" description="They will then accept calls from any IP address." value={policyForm.clearIps} onChange={(checked) => setPolicyForm((prev) => ({ ...prev, clearIps: checked }))} />
          <TextArea label="Allowed browser addresses" description="One website per line, for example https://app.example.test. This replaces the lists they have now." isOptional isDisabled={policyForm.clearOrigins} value={policyForm.origins} onChange={(value) => setPolicyForm((prev) => ({ ...prev, origins: value }))} />
          <CheckboxInput label="Remove the browser address lists" description="They will then accept calls from any website." value={policyForm.clearOrigins} onChange={(checked) => setPolicyForm((prev) => ({ ...prev, clearOrigins: checked }))} />
          <CheckboxInput label="Also change the rate limit" value={policyForm.setLimit} onChange={(checked) => setPolicyForm((prev) => ({ ...prev, setLimit: checked }))} />
          {policyForm.setLimit && <LimitFields form={policyForm} errors={errors} onChange={(change) => { setPolicyForm((prev) => ({ ...prev, ...change })); setErrors({}); }} />}
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setPolicyOpen(false)} />
            <Button label="Continue" variant="primary" isLoading={checking} onClick={applyPolicy} />
          </Stack>
        </Stack>
      </Dialog>

      <ConfirmDialog
        isOpen={Boolean(ask)}
        onClose={() => setAsk(null)}
        title={ask?.title ?? ''}
        description={ask?.description ?? ''}
        actionLabel={ask?.actionLabel ?? 'Confirm'}
        destructive={ask?.destructive}
        isBusy={asking}
        onConfirm={advance}
      />
    </PageTemplate>
  );
};
