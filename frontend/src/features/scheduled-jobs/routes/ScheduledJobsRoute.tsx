import { useState, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { useNavigateWithParams } from '../../../utils/navigation';
import { useObjectLink } from '../../../utils/object-links';
import { Select, Grid } from '@/components/common/controls';
import { Text } from '@astryxdesign/core/Text';
import { Button } from '@astryxdesign/core/Button';
import { JobActions, JobState, JobSwitch, type Job } from '../components/JobControls';
import { scheduleText } from '../components/schedule';
import '../scheduled-jobs.css';

import { ListPager } from '../../../components/common/ListPager';
import { RowTable, type RowTableColumn } from '../../../components/common/RowTable';
import { ListActions, SearchInput } from '../../../components/common/ListControls';
import { PageTemplate } from '../../../components/common/PageTemplate';
import { StatePanel } from '../../../components/common/StatePanel';
import { StatusBadge } from '../../../components/common/StatusBadge';

import { getAllScheduledJobs } from '../../../services/api';
import { RelativeTime } from '../../../components/common/RelativeTime';
import { formatDateTime } from '../../../utils/format';
import { markMorphSource } from '../../../design-system/view-transition';
import { prefetchDetailRoute } from '../../../app/route-prefetch';

import { useAuth } from '../../../app/auth-context';

interface ScheduledJobsRouteProps {
  hideHeader?: boolean;
  isActive?: boolean;
}

export const ScheduledJobsRoute = ({ hideHeader = false, isActive = true }: ScheduledJobsRouteProps = {}) => {
  const navigate = useNavigateWithParams();
  const [searchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const { user } = useAuth();
  const readOnly = user?.role === 'VIEWER';

  const screens = Grid.useBreakpoint();
  const isNarrow = !screens.md;
  const orgId = searchParams.get('orgId');
  const objectLink = useObjectLink(orgId ? Number(orgId) : undefined);

  const [sort, setSort] = useState('default');
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(20);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'active' | 'paused' | undefined>();

  // Fetch scheduled jobs
  const { data: jobs = [], isLoading, isError, error, refetch } = useQuery({
    queryKey: ['scheduled-jobs', orgId],
    queryFn: () => getAllScheduledJobs(orgId!),
    enabled: isActive,
    staleTime: 30_000, // backend batch-fetches last execution per job — avoid redundant N+1 round trips
  });

  // Filter jobs
  const filteredJobs = useMemo(() => {
    let filtered = jobs;

    // Apply status filter
    if (statusFilter === 'active') {
      filtered = filtered.filter((job: any) => job.isActive);
    } else if (statusFilter === 'paused') {
      filtered = filtered.filter((job: any) => !job.isActive);
    }

    // Apply search filter
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (job: any) =>
          job.name.toLowerCase().includes(query) ||
          job.type?.toLowerCase().includes(query) ||
          job.targetUrl?.toLowerCase().includes(query)
      );
    }

    if (sort === 'default') return filtered;
    const order = sort.endsWith('desc') ? -1 : 1;
    const time = (row: Job) => (row.lastExecution?.startedAt ? Date.parse(row.lastExecution.startedAt) : 0);
    return [...filtered].sort(
      (a, b) => order * (sort.startsWith('name') ? a.name.localeCompare(b.name) : time(a) - time(b))
    );
  }, [jobs, searchQuery, statusFilter, sort]);

  const lastPage = Math.max(1, Math.ceil(filteredJobs.length / size));
  const current = Math.min(page, lastPage);
  const columns: RowTableColumn<Job>[] = [
    {
      key: 'name',
      header: 'Name',
      width: 'minmax(10rem, 1.6fr)',
      render: (record) => (
        <>
          <Link
            to={objectLink({ type: 'job', id: record._id })}
            state={{ title: record.name }}
            onClick={(event) => markMorphSource(event.currentTarget)}
            onMouseEnter={() => prefetchDetailRoute('scheduledJob')}
            onFocus={() => prefetchDetailRoute('scheduledJob')}
            className="console-text-accent console-type-control console-font-weight-semibold"
          >
            {record.name}
          </Link>
          <div>
            <Text type="supporting" color="secondary">
              {record.type === 'SCRIPT_JOB' || (!record.type && record.direction === 'SCRIPT_JOB')
                ? 'Script job'
                : record.type?.replace(/_/g, ' ')}
            </Text>
          </div>
        </>
      ),
    },
    {
      key: 'schedule',
      header: 'What it does',
      width: 'minmax(12rem, 2fr)',
      render: ({ schedule }) => (
        <>
          <Text>{scheduleText(schedule)}</Text>
          {schedule?.expression && (
            <div>
              <Text type="code" maxLines={1} hasTruncateTooltip>{schedule.expression}</Text>
            </div>
          )}
        </>
      ),
    },
    { key: 'state', header: 'State', width: '6rem', render: (job) => <JobState active={job.isActive} /> },
    {
      key: 'run',
      header: 'Last run',
      width: 'minmax(9rem, 1fr)',
      render: ({ lastExecution: run }) =>
        run ? (
          <>
            <StatusBadge
              status={run.status}
              label={run.status === 'SUCCESS' ? 'Succeeded' : run.status === 'RUNNING' ? 'Running' : undefined}
              size="small"
            />
            <div><RelativeTime value={run.startedAt} /></div>
          </>
        ) : (
          'Never run'
        ),
    },
    {
      key: 'change',
      header: 'Last change',
      width: 'minmax(8rem, 1fr)',
      render: (job) => (job.updatedAt ? formatDateTime(job.updatedAt) : '—'),
    },
    {
      key: 'switch',
      header: 'On/off',
      width: '4rem',
      render: (job) => <JobSwitch job={job} orgId={orgId} disabled={readOnly} />,
    },
    {
      key: 'actions',
      header: 'Actions',
      width: '6rem',
      render: (job) =>
        readOnly ? null : (
          <JobActions job={job} orgId={orgId} onEdit={() => navigate(`/scheduled-jobs/${job._id}?edit=1`)} />
        ),
    },
  ];
  const create = !readOnly && (
    <Button label="Create scheduled job" variant="primary" onClick={() => navigate('/scheduled-jobs/new')} />
  );
  return (
    <PageTemplate
      className="scheduled-jobs-template"
      {...(hideHeader ? {} : { title: 'Scheduled jobs' })}
      description="Jobs that run on a schedule or at fixed intervals."
      compact
      actions={create}
    >
      <div className="job-toolbar">
        <Text color="secondary">
          {isLoading || isError
            ? ''
            : `${jobs.length} total · ${jobs.filter((job) => job.isActive).length} active`}
        </Text>
        <SearchInput
          value={searchQuery}
          onChange={(value) => {
            setSearchQuery(value);
            setPage(1);
          }}
          isNarrow={isNarrow}
          label="Search scheduled jobs"
        />
        <Select
          aria-label="Filter scheduled jobs by status"
          placeholder="State"
          allowClear
          value={statusFilter}
          onChange={(value) => {
            setStatusFilter(value);
            setPage(1);
          }}
          options={[
            { label: 'Active', value: 'active' },
            { label: 'Off', value: 'paused' },
          ]}
        />
        <Select
          aria-label="Sort scheduled jobs"
          value={sort}
          onChange={(value) => {
            setSort(value);
            setPage(1);
          }}
          options={[
            { label: 'Default order', value: 'default' },
            { label: 'Name A–Z', value: 'name' },
            { label: 'Name Z–A', value: 'name-desc' },
            { label: 'Last run, newest first', value: 'run-desc' },
            { label: 'Last run, oldest first', value: 'run' },
          ]}
        />
        <ListActions
          onReset={() => {
            setSearchQuery('');
            setStatusFilter(undefined);
            setSort('default');
            setPage(1);
          }}
          onRefresh={() => queryClient.invalidateQueries({ queryKey: ['scheduled-jobs'] })}
          refreshLabel="Refresh scheduled jobs"
        />
      </div>
      {isError ? (
        <StatePanel
          glyph="disrupted"
          tone="critical"
          title="Scheduled jobs could not be loaded"
          description={`${error instanceof Error ? error.message : 'The request failed.'} Jobs that are on keep running.`}
          actions={<Button label="Try again" variant="secondary" onClick={() => void refetch()} />}
        />
      ) : (
      <>
      <RowTable
        label="Scheduled jobs"
        columns={columns}
        rowKey={(job) => job._id}
        rows={filteredJobs.slice((current - 1) * size, current * size)}
        emptyText={isLoading ? 'Loading jobs…' : jobs.length ? 'No matching jobs' : 'No scheduled jobs yet'}
      />
      <ListPager
        page={current}
        lastPage={lastPage}
        summary={`${filteredJobs.length} scheduled ${filteredJobs.length === 1 ? 'job' : 'jobs'}`}
        pageSize={size}
        pageSizes={[10, 20, 50, 100]}
        onPage={setPage}
        onPageSize={(value) => {
          setSize(value);
          setPage(1);
        }}
      />
      </>
      )}
    </PageTemplate>
  );
};
