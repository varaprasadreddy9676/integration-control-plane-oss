import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ThemeProvider } from '../app/theme-provider';

const { getOperationReceiptMock, subscribeMock } = vi.hoisted(() => ({
  getOperationReceiptMock: vi.fn(),
  subscribeMock: vi.fn(() => () => undefined),
}));

vi.mock('../services/api', () => ({
  getOperationReceipt: getOperationReceiptMock,
}));

vi.mock('../services/realtime-events', () => ({
  subscribeRealtimeEvents: subscribeMock,
}));

vi.mock('../app/auth-context', () => ({
  useAuth: () => ({ user: { id: 'operator-1', role: 'ORG_ADMIN' } }),
}));

vi.mock('../app/tenant-context', () => ({
  useTenant: () => ({ orgId: 42 }),
}));

describe('OperationReceipt and receipt reconciliation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  it.each([
    ['running', 'Pending', 'This retry is still sending'],
    ['completed', 'Completed', 'Partner accepted on this retry'],
    ['failed', 'Failed', 'Partner rejected this retry (HTTP 502)'],
    ['refused', 'Refused', 'Refused: destination changed since this delivery'],
    ['outcome_unknown', 'Outcome unknown', 'Outcome unknown: check partner status'],
  ] as const)('renders %s receipt state with operation id and message', async (state, badgeLabel, summary) => {
    const { OperationReceipt } = await import('../components/common/OperationReceipt');
    const receipt = {
      operationId: 'op_123',
      logId: 'log-1',
      state,
      ...(state === 'completed' ? { result: { partner: 'accepted' as const, logId: 'log-2' } } : {}),
      ...(state === 'failed' ? { result: { partner: 'rejected' as const, httpStatus: 502 } } : {}),
      ...(state === 'refused' ? { code: 'DESTINATION_CHANGED', reason: 'Destination changed' } : {}),
      ...(state === 'outcome_unknown' ? { result: { partner: 'unknown' as const } } : {}),
    };

    render(
      <ThemeProvider>
        <MemoryRouter initialEntries={['/logs?orgId=42']}>
          <OperationReceipt receipt={receipt} />
        </MemoryRouter>
      </ThemeProvider>
    );

    const region = screen.getByRole('region', { name: 'Operation receipt' });
    expect(region).toHaveTextContent('op_123');
    expect(region).toHaveTextContent(badgeLabel);
    expect(region).toHaveTextContent(summary);
    if (state === 'completed') {
      expect(screen.getByRole('link', { name: /View delivery/i })).toHaveAttribute(
        'href',
        expect.stringContaining('/logs/log-2?orgId=42')
      );
    }
  });

  it('persists a pending receipt across reload and reconciles on mount, focus, and reconnect without polling', async () => {
    const { OperationReceipt, useOperationReceipts } = await import('../components/common/OperationReceipt');

    function Harness() {
      const { receipts, recordReceipt, checkReceipt, dismissReceipt } = useOperationReceipts({
        userId: 'operator-1',
        orgId: 42,
      });
      return (
        <div>
          <button
            type="button"
            onClick={() => recordReceipt('log-a', { operationId: 'op_reload', state: 'running' })}
          >
            Record pending
          </button>
          {receipts.map((item) => (
            <OperationReceipt
              key={item.operationId}
              receipt={item}
              onCheckStatus={() => checkReceipt(item)}
              onDismiss={() => dismissReceipt(item.operationId)}
            />
          ))}
        </div>
      );
    }

    getOperationReceiptMock.mockResolvedValue({ operationId: 'op_reload', state: 'running' });

    const renderHarness = () =>
      render(
        <ThemeProvider>
          <MemoryRouter initialEntries={['/logs?orgId=42']}>
            <Harness />
          </MemoryRouter>
        </ThemeProvider>
      );

    renderHarness();
    fireEvent.click(screen.getByRole('button', { name: 'Record pending' }));
    expect(await screen.findByText('op_reload')).toBeInTheDocument();
    expect(getOperationReceiptMock).not.toHaveBeenCalled();

    cleanup();
    renderHarness();

    await waitFor(() => expect(getOperationReceiptMock).toHaveBeenCalledWith('log-a', 'op_reload'));
    expect(getOperationReceiptMock).toHaveBeenCalledTimes(1);

    fireEvent.focus(window);
    await waitFor(() => expect(getOperationReceiptMock).toHaveBeenCalledTimes(2));

    getOperationReceiptMock.mockResolvedValueOnce({
      operationId: 'op_reload',
      state: 'completed',
      result: { partner: 'accepted', logId: 'log-b' },
    });
    fireEvent(window, new Event('online'));
    await screen.findByText('Completed');
    expect(getOperationReceiptMock).toHaveBeenCalledTimes(3);
  });
});
