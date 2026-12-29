import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { deriveOverallServiceState, deriveServiceRows, type GatewayHealthPayload } from '../features/system-status/service-health';
import { ServiceStatusStrip } from '../features/system-status/ServiceStatusStrip';

const mocks = vi.hoisted(() => ({ response: { data: null as GatewayHealthPayload | null, isLoading: true, isError: false } }));

const healthy = (): GatewayHealthPayload => ({
  status: 'healthy',
  checks: {
    mongodb: { status: 'healthy', replicaSet: 'rs0' },
    clickhouse: { status: 'healthy' },
    stageRunner: { status: 'healthy' },
    workers: Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`worker${index}`, { status: 'healthy', enabled: true }])),
    queueLag: { status: 'healthy', seconds: 0 },
  },
  logShipper: { queued: 0, lagSeconds: 0 },
  metrics: { system: { uptime: { seconds: 3600 } } },
});

vi.mock('../features/system-status/useGatewayHealth', () => ({
  useGatewayHealth: () => mocks.response,
}));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ADMIN' }, isAuthenticated: true }) }));
vi.mock('../hooks/useRealtimeInvalidation', () => ({ useRealtimeState: () => 'connected' }));

describe('services strip', () => {
  beforeEach(() => {
    mocks.response = { data: healthy(), isLoading: false, isError: false };
  });

  it('renders all healthy services and the overall state', () => {
    render(<MemoryRouter><ServiceStatusStrip role="ADMIN" /></MemoryRouter>);
    expect(screen.getByText('All systems working')).toBeInTheDocument();
    expect(screen.getByText('Database (MongoDB)')).toBeInTheDocument();
    expect(screen.getByText('Connected · replica set rs0')).toBeInTheDocument();
    expect(screen.getByText('All running (6)')).toBeInTheDocument();
    expect(screen.getByText('No backlog')).toBeInTheDocument();
    expect(screen.getByText('Live')).toBeInTheDocument();
  });

  it('maps a real health sample with optional ClickHouse and a critical stage runner', () => {
    const sample = {
      ...healthy(),
      checks: {
        ...healthy().checks,
        clickhouse: { status: 'disabled' },
        stageRunner: { status: 'critical' },
      },
    };
    const rows = deriveServiceRows(sample, true);
    expect(rows.find((row) => row.key === 'clickhouse')).toMatchObject({ state: 'disabled', label: 'Not enabled (optional)' });
    expect(rows.find((row) => row.key === 'stageRunner')).toMatchObject({ state: 'critical', label: 'Needs attention · runner health check failed' });
  });

  it.each([
    ['mongo down', { checks: { mongodb: { status: 'critical' } } }, 'Not reachable'],
    ['clickhouse disabled', { checks: { clickhouse: { status: 'disabled' } } }, 'Not enabled (optional)'],
    ['clickhouse down', { checks: { clickhouse: { status: 'warning' } } }, 'Unavailable · log reads are using MongoDB'],
    ['runner critical', { checks: { stageRunner: { status: 'critical' } } }, 'Needs attention · runner health check failed'],
    ['workers stopped', { checks: { workers: { delivery: { status: 'critical', enabled: true } } }, logShipper: { queued: 4, lagSeconds: 125 } }, '1 stopped'],
  ] as const)('renders %s as a named service row', (_name, override, expected) => {
    const payload = { ...healthy(), ...override } as GatewayHealthPayload;
    mocks.response = { data: payload, isLoading: false, isError: false };
    render(<MemoryRouter><ServiceStatusStrip role="ADMIN" /></MemoryRouter>);
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it('treats a dependency failure during the process grace period as starting up', () => {
    const health = { ...healthy(), checks: { ...healthy().checks, mongodb: { status: 'critical' } }, metrics: { system: { uptime: { seconds: 20 } } } };
    expect(deriveOverallServiceState(health)).toBe('starting');
    mocks.response = { data: health, isLoading: false, isError: false };
    render(<MemoryRouter><ServiceStatusStrip role="ADMIN" /></MemoryRouter>);
    expect(screen.getByText('Starting up')).toBeInTheDocument();
  });

  it('shows an error state for every service after a health request error', () => {
    mocks.response = { data: null, isLoading: false, isError: true };
    render(<MemoryRouter><ServiceStatusStrip role="ADMIN" /></MemoryRouter>);
    expect(within(screen.getByRole('list', { name: 'Service health' })).getAllByText('Status unavailable')).toHaveLength(7);
    expect(deriveOverallServiceState(undefined, true)).toBe('unavailable');
  });

  it('shows a loading state for every service before the first response', () => {
    mocks.response = { data: null, isLoading: true, isError: false };
    render(<MemoryRouter><ServiceStatusStrip role="ADMIN" /></MemoryRouter>);
    expect(screen.getAllByText('Checking…')).toHaveLength(7);
    expect(screen.getByText('Starting up')).toBeInTheDocument();
  });

  it('shows the ClickHouse checkpoint delay and disk warning in plain words', () => {
    const payload = {
      ...healthy(),
      checks: {
        ...healthy().checks,
        logCopyLag: { status: 'warning', seconds: 181 },
        diskUsage: { status: 'warning', percent: 82 },
      },
    };
    mocks.response = { data: payload, isLoading: false, isError: false };
    render(<MemoryRouter><ServiceStatusStrip role="ADMIN" /></MemoryRouter>);
    expect(screen.getByText('Log copy is lagging by 3 min')).toBeInTheDocument();
    expect(screen.getByText('82% used')).toBeInTheDocument();
  });
});
