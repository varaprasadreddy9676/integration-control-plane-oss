import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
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

export const RateLimitIntegrationMetadata = ({ record }: { record: AdminRateLimitItem }) => (
  <Stack gap={1}>
    <Text weight="semibold">{record.name}</Text>
    <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
      <Text color="secondary">{record.type}</Text>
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
    endContent={<Button label="Retry" variant="secondary" size="sm" onClick={onRetry} />}
  />
);

const formatResetAt = (value?: string | null) => {
  if (!value) return '—';
  try {
    return new Date(value).toLocaleString();
  } catch {
    return value;
  }
};

const buildLimitLabel = (item: AdminRateLimitItem) => {
  if (!item.rateLimits?.enabled) return 'Disabled';
  return `${item.rateLimits?.maxRequests ?? 100} / ${item.rateLimits?.windowSeconds ?? 60}s`;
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
  enabled: boolean;
  maxRequests: number | null;
  windowSeconds: number | null;
}

/** The two numbers a limit needs, or the messages saying which is missing. */
export function validateLimit(form: { maxRequests: number | null; windowSeconds: number | null }) {
  const errors: { maxRequests?: string; windowSeconds?: string } = {};
  if (!form.maxRequests || form.maxRequests < 1) errors.maxRequests = 'Max requests required';
  if (!form.windowSeconds || form.windowSeconds < 1) errors.windowSeconds = 'Window duration required';
  return errors;
}

const DIRECTIONS = [
  { label: 'Outbound', value: 'OUTBOUND' },
  { label: 'Inbound', value: 'INBOUND' },
];
const ENABLED = [
  { label: 'Enabled', value: 'enabled' },
  { label: 'Disabled', value: 'disabled' },
  { label: 'All', value: 'all' },
];
const PAGE_SIZES = ['10', '25', '50'].map((value) => ({ label: `${value} per page`, value }));

interface Ask {
  steps: { title: string; description: string; actionLabel: string }[];
  run: () => Promise<void>;
}

function LimitFields({ form, errors, onChange }: { form: LimitForm; errors: ReturnType<typeof validateLimit>; onChange: (change: Partial<LimitForm>) => void }) {
  return (
    <>
      <Switch label="Enabled" value={form.enabled} onChange={(value) => onChange({ enabled: value })} />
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
  const [policyForm, setPolicyForm] = useState<PolicyForm>({ ips: '', origins: '', enabled: true, maxRequests: 100, windowSeconds: 60 });
  const [errors, setErrors] = useState<ReturnType<typeof validateLimit>>({});
  const [saving, setSaving] = useState(false);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [asking, setAsking] = useState(false);
  const [step, setStep] = useState(0);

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
  const isGlobal = Object.values(bulkFilters).every((value) => value === undefined);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['adminRateLimits', filterPayload],
    queryFn: () => listAdminRateLimits(filterPayload),
    enabled: isAdmin,
    staleTime: 5 * 1000,
  });

  const items = data?.items || [];
  const total = data?.total || 0;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  const confirmThen = (steps: Ask['steps'], run: () => Promise<void>) => {
    setStep(0);
    setAsk({ steps, run });
  };
  const advance = async () => {
    if (!ask) return;
    if (step + 1 < ask.steps.length) {
      setStep(step + 1);
      return;
    }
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
    const run = async () =>
      guarded(async () => {
        const result = await bulkApplyAdminRateLimits({
          filters: bulkFilters,
          rateLimits: { enabled: bulkForm.enabled, maxRequests: bulkForm.maxRequests as number, windowSeconds: bulkForm.windowSeconds as number },
          mode: 'override',
          confirmAll: isGlobal,
        });
        notify.success(`Updated ${result.modified} integrations`);
        setBulkOpen(false);
        void refetch();
      }, 'Bulk update failed');
    if (isGlobal) confirmThen([{ title: 'Apply to ALL integrations?', description: 'No filters are selected. This will update every integration.', actionLabel: 'Confirm' }], run);
    else void run();
  };

  const applyPolicy = () => {
    const found = policyForm.enabled ? validateLimit(policyForm) : {};
    setErrors(found);
    if (Object.keys(found).length) return;
    const run = async () =>
      guarded(async () => {
        const result = await bulkApplyAdminRequestPolicy({
          filters: { ...bulkFilters, direction: 'INBOUND' },
          requestPolicy: {
            allowedIpCidrs: splitPolicyLines(policyForm.ips),
            allowedBrowserOrigins: splitPolicyLines(policyForm.origins),
            rateLimit: { enabled: policyForm.enabled, maxRequests: policyForm.maxRequests ?? 100, windowSeconds: policyForm.windowSeconds ?? 60 },
          },
          mode: 'override',
          confirmAll: isGlobal,
        });
        notify.success(`Updated ${result.modified} inbound integrations`);
        setPolicyOpen(false);
        void refetch();
      }, 'Bulk request policy update failed');
    if (isGlobal)
      confirmThen([{ title: 'Apply to ALL inbound integrations?', description: 'No filters are selected. This will update the request policy for every inbound integration.', actionLabel: 'Confirm' }], run);
    else void run();
  };

  const disableLimits = () =>
    confirmThen(
      [
        { title: 'Disable rate limits for filtered integrations?', description: 'This will disable rate limits for all integrations matching the current filters.', actionLabel: 'Disable' },
        ...(isGlobal ? [{ title: 'Apply to ALL integrations?', description: 'No filters are selected. This will disable rate limits for every integration.', actionLabel: 'Confirm' }] : []),
      ],
      () =>
        guarded(async () => {
          const result = await bulkApplyAdminRateLimits({ filters: bulkFilters, rateLimits: { enabled: false }, mode: 'merge', confirmAll: isGlobal });
          notify.success(`Updated ${result.modified} integrations`);
          void refetch();
        }, 'Bulk update failed')
    );

  const resetUsage = () =>
    confirmThen(
      [
        { title: 'Reset rate limit windows for filtered integrations?', description: 'This clears current counters for all integrations matching the filters.', actionLabel: 'Reset' },
        ...(isGlobal ? [{ title: 'Reset ALL integrations?', description: 'No filters are selected. This will reset counters for every integration.', actionLabel: 'Confirm' }] : []),
      ],
      () =>
        guarded(async () => {
          const result = await bulkResetAdminRateLimits({ ...bulkFilters, confirmAll: isGlobal });
          notify.success(`Reset ${result.integrations} integrations`);
          void refetch();
        }, 'Failed to reset rate limits')
    );

  const resetOne = (record: AdminRateLimitItem) =>
    confirmThen([{ title: 'Reset rate limit window?', description: 'This will clear the current window counters for this integration.', actionLabel: 'Reset' }], () =>
      guarded(async () => {
        await resetAdminRateLimit(record.id);
        notify.success('Rate limit reset');
        void refetch();
      }, 'Failed to reset rate limit')
    );

  const current = ask?.steps[step];

  return (
    <PageTemplate breadcrumb={[{ label: 'Administration' }]} title="Rate limits" description="Monitor and manage per-integration rate limits across all orgs.">
      {!isAdmin ? (
        <StatePanel title="Admin access required" description="You need an admin account to manage rate limits." size="compact" />
      ) : (
        <Card padding={4}>
          <Stack gap={4}>
            <Grid columns={{ minWidth: 200, max: 4 }} gap={3} width="100%">
              <TextInput label="Search by name or type" value={search} onChange={(value) => { setSearch(value); setPage(1); }} />
              <NumberInput label="Organization ID" min={1} placeholder="Any organization" value={filterOrgId} onChange={(value) => { setFilterOrgId(value ? Number(value) : null); setPage(1); }} />
              <Selector label="Direction" placeholder="Any direction" hasClear value={filterDirection} options={DIRECTIONS} onChange={(value) => { setFilterDirection(value || null); setPage(1); }} />
              <Selector label="Status" value={filterEnabled} options={ENABLED} onChange={(value) => { setFilterEnabled(value as typeof filterEnabled); setPage(1); }} />
            </Grid>

            <Stack gap={2}>
              <Stack direction="horizontal" gap={2} wrap="wrap" align="center">
                <Button label="Refresh" variant="secondary" onClick={() => void refetch()} />
                <Text type="supporting" color="secondary">Bulk actions apply to every integration matching these filters:</Text>
              </Stack>
              <Stack direction="horizontal" gap={2} wrap="wrap">
                <Button label="Export CSV" variant="secondary" size="sm" onClick={() => void handleExportCsv()} />
                <Button label="Apply defaults" variant="secondary" size="sm" onClick={() => { setErrors({}); setBulkForm({ enabled: true, maxRequests: 100, windowSeconds: 60 }); setBulkOpen(true); }} />
                <Button label="Apply request policy" variant="secondary" size="sm" isDisabled={filterDirection === 'OUTBOUND'} onClick={() => { setErrors({}); setPolicyForm({ ips: '', origins: '', enabled: true, maxRequests: 100, windowSeconds: 60 }); setPolicyOpen(true); }} />
                <Button label="Reset usage" variant="secondary" size="sm" onClick={resetUsage} />
                <Button label="Disable limits" variant="destructive" size="sm" onClick={disableLimits} />
              </Stack>
            </Stack>

            {isError && !data ? (
              <StatePanel glyph="disrupted" tone="critical" size="compact" title="Could not load rate limits" description="The request failed." actions={<Button label="Retry" variant="secondary" size="sm" onClick={() => void refetch()} />} />
            ) : isLoading ? (
              <LoadingState />
            ) : items.length === 0 ? (
              <StatePanel glyph="searching" tone="neutral" size="compact" title="No rate limits found" description="Adjust filters or clear them." />
            ) : (
              <>
                {isError && <RateLimitRefreshNotice onRetry={() => void refetch()} />}
                <RowTable<AdminRateLimitItem>
                  label="Rate limits"
                  rows={items}
                  rowKey={(row) => String(row.id)}
                  columns={[
                    { key: 'integration', header: 'Integration', width: 'minmax(0, 2fr)', render: (row) => <RateLimitIntegrationMetadata record={row} /> },
                    { key: 'org', header: 'Org ID', width: '5rem', render: (row) => <Text>{row.orgId}</Text> },
                    { key: 'limit', header: 'Limit', width: '7rem', render: (row) => <Text>{buildLimitLabel(row)}</Text> },
                    { key: 'policy', header: 'Request policy', render: (row) => (row.direction === 'INBOUND' ? <RequestPolicySummary policy={row.requestPolicy || null} compact /> : <Text>—</Text>) },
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
                    { key: 'reset', header: 'Reset at', render: (row) => <Text>{formatResetAt(row.status?.resetAt)}</Text> },
                    {
                      key: 'actions',
                      header: 'Actions',
                      width: 'minmax(0, 1.5fr)',
                      render: (row) => (
                        <Stack direction="horizontal" gap={1} wrap="wrap">
                          <Button label="Open" variant="secondary" size="sm" aria-label={`Open ${row.name}`} onClick={() => navigate(row.direction === 'INBOUND' ? `/inbound-integrations/${row.id}` : `/integrations/${row.id}`)} />
                          <Button label="Edit" variant="secondary" size="sm" aria-label={`Edit limits for ${row.name}`} onClick={() => openEdit(row)} />
                          <Button label="Reset" variant="destructive" size="sm" aria-label={`Reset ${row.name}`} isDisabled={!row.rateLimits?.enabled} onClick={() => resetOne(row)} />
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

      <Dialog isOpen={bulkOpen} onOpenChange={setBulkOpen} aria-label="Apply default rate limits" purpose="form" width={440}>
        <Stack gap={3} padding={4}>
          <Text type="large">Apply default rate limits</Text>
          <Text color="secondary">Applies the default rate limits to all integrations matching the current filters.</Text>
          <LimitFields form={bulkForm} errors={errors} onChange={(change) => { setBulkForm((prev) => ({ ...prev, ...change })); setErrors({}); }} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setBulkOpen(false)} />
            <Button label="Apply" variant="primary" onClick={applyDefaults} />
          </Stack>
        </Stack>
      </Dialog>

      <Dialog isOpen={policyOpen} onOpenChange={setPolicyOpen} aria-label="Apply inbound request policy" purpose="form" width={620}>
        <Stack gap={3} padding={4}>
          <Text type="large">Apply inbound request policy</Text>
          <Text color="secondary">Applies the inbound request guardrails to all matching inbound integrations. Outbound integrations are never affected.</Text>
          <TextArea label="Source IP allowlist" description="One CIDR or IP per line, for example 203.0.113.10 or 203.0.113.0/24. Requests from any other IP are rejected." placeholder={'203.0.113.10\n203.0.113.0/24'} isOptional value={policyForm.ips} onChange={(value) => setPolicyForm((prev) => ({ ...prev, ips: value }))} />
          <TextArea label="Allowed browser origins" description="One origin per line, for example https://app.example.test." isOptional value={policyForm.origins} onChange={(value) => setPolicyForm((prev) => ({ ...prev, origins: value }))} />
          <LimitFields form={policyForm} errors={errors} onChange={(change) => { setPolicyForm((prev) => ({ ...prev, ...change })); setErrors({}); }} />
          <Stack direction="horizontal" gap={2} justify="end">
            <Button label="Cancel" variant="secondary" onClick={() => setPolicyOpen(false)} />
            <Button label="Apply" variant="primary" onClick={applyPolicy} />
          </Stack>
        </Stack>
      </Dialog>

      <ConfirmDialog
        isOpen={Boolean(current)}
        onClose={() => setAsk(null)}
        title={current?.title ?? ''}
        description={current?.description ?? ''}
        actionLabel={current?.actionLabel ?? 'Confirm'}
        destructive
        isBusy={asking}
        onConfirm={advance}
      />
    </PageTemplate>
  );
};
