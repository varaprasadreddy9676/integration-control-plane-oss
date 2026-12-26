import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useWorkspacePreferences } from '../hooks/useWorkspacePreferences';
import { createEmptyWorkspacePreferences, fetchWorkspacePreferences, patchWorkspacePreferences } from '../services/workspace-preferences';

const auth = vi.hoisted(() => ({ user: { id: 'viewer', role: 'VIEWER', isDemo: true }, isAuthenticated: true }));
vi.mock('../app/auth-context', () => ({ useAuth: () => auth }));
vi.mock('../app/tenant-context', () => ({ useTenant: () => ({ orgId: 1 }) }));
vi.mock('../services/workspace-preferences', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/workspace-preferences')>()),
  fetchWorkspacePreferences: vi.fn(),
  patchWorkspacePreferences: vi.fn(),
}));

const open = () => {
  const client = new QueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useWorkspacePreferences('logs'), { wrapper });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchWorkspacePreferences).mockResolvedValue(createEmptyWorkspacePreferences());
  vi.mocked(patchWorkspacePreferences).mockResolvedValue(createEmptyWorkspacePreferences());
});

it("keeps a demo visitor's filters in their own browser", async () => {
  auth.user.isDemo = true;
  const { result } = open();
  expect(result.current.isReady).toBe(true);
  act(() => result.current.updateFilters({ status: 'FAILED' }));
  await waitFor(() => expect(result.current.preferences.filters).toMatchObject({ status: 'FAILED' }));
  expect(fetchWorkspacePreferences).not.toHaveBeenCalled();
  expect(patchWorkspacePreferences).not.toHaveBeenCalled();
});

it("saves everyone else's filters to their account", async () => {
  auth.user.isDemo = false;
  const { result } = open();
  await waitFor(() => expect(result.current.isReady).toBe(true));
  act(() => result.current.updateFilters({ status: 'FAILED' }));
  await waitFor(() => expect(patchWorkspacePreferences).toHaveBeenCalledTimes(1));
});
