import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { HeaderSystemStatus } from '../features/system-status/ServiceStatusStrip';

vi.mock('../features/system-status/useGatewayHealth', () => ({
  useGatewayHealth: () => ({ data: { status: 'healthy', checks: {} }, isLoading: false, isError: false }),
}));
vi.mock('../app/auth-context', () => ({ useAuth: () => ({ user: { role: 'ADMIN' }, isAuthenticated: true }) }));
vi.mock('../hooks/useRealtimeInvalidation', () => ({ useRealtimeState: () => 'connected' }));

describe('header status dot', () => {
  it('shows the overall state in its tooltip and links to Admin System Status', () => {
    render(<MemoryRouter><HeaderSystemStatus /></MemoryRouter>);
    const link = screen.getByRole('link', { name: 'System status: All systems working. Open Admin, System Status' });
    expect(link).toHaveAttribute('href', '/admin/system-status');
    expect(link).toHaveAttribute('title', 'System status: All systems working');
  });
});
