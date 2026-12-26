import { useCallback, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '../app/auth-context';
import { useTenant } from '../app/tenant-context';
import {
  createEmptyWorkspacePreferences,
  deleteWorkspacePreferences,
  fetchWorkspacePreferences,
  patchWorkspacePreferences,
  recordWorkspaceRecentlyViewed,
  sanitizeColumnPreferences,
  sanitizeInspectorPreferences,
  sanitizeRecentlyViewedItem,
  sanitizeWorkspaceFilters,
  type ColumnPreferences,
  type InspectorPreferences,
  type RecentlyViewedItem,
  type WorkspaceFilters,
  type WorkspacePreferences,
  type WorkspacePreferencesPatch,
} from '../services/workspace-preferences';

export function useWorkspacePreferences(view: string) {
  const { user, isAuthenticated } = useAuth();
  const { orgId } = useTenant();
  const queryClient = useQueryClient();

  const userId = user?.id ? String(user.id) : '';
  const enabled = Boolean(isAuthenticated && userId && orgId > 0);
  // Every visitor of the public demo is the same user, so what one of them picks stays in their browser.
  const persisted = enabled && user?.isDemo !== true;
  const scopeKey = `${userId || 'anonymous'}:${orgId || 0}:${view}`;
  const queryKey = useMemo(
    () => ['workspace-preferences', userId || 'anonymous', orgId || 0, view] as const,
    [userId, orgId, view]
  );

  // Scoped local state prevents an old org's optimistic updates from ever displaying under a new scope.
  const [scopedOverride, setScopedOverride] = useState<{
    scopeKey: string;
    preferences: WorkspacePreferences;
  } | null>(null);

  const { data, isLoading, isFetched } = useQuery({
    queryKey,
    queryFn: () => fetchWorkspacePreferences(view, { userId, orgId }),
    enabled: persisted,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const preferences = useMemo<WorkspacePreferences>(() => {
    if (!enabled) return createEmptyWorkspacePreferences();
    if (scopedOverride?.scopeKey === scopeKey) return scopedOverride.preferences;
    if (isLoading || !data) return createEmptyWorkspacePreferences();
    return data;
  }, [data, enabled, isLoading, scopeKey, scopedOverride]);

  const applyOptimistic = useCallback(
    (updater: (current: WorkspacePreferences) => WorkspacePreferences) => {
      if (!enabled) return;
      const base =
        scopedOverride?.scopeKey === scopeKey
          ? scopedOverride.preferences
          : (data ?? createEmptyWorkspacePreferences());
      const next = updater(base);
      setScopedOverride({ scopeKey, preferences: next });
      queryClient.setQueryData(queryKey, next);
      return next;
    },
    [data, enabled, queryClient, queryKey, scopeKey, scopedOverride]
  );

  const patchMutation = useMutation({
    mutationFn: async (vars: { patch: WorkspacePreferencesPatch; targetScopeKey: string; targetOrgId: number; targetUserId: string }) =>
      patchWorkspacePreferences(view, vars.patch, { userId: vars.targetUserId, orgId: vars.targetOrgId }),
    onSuccess: (saved, vars) => {
      const targetQueryKey = ['workspace-preferences', vars.targetUserId, vars.targetOrgId, view] as const;
      queryClient.setQueryData(targetQueryKey, saved);
      setScopedOverride((current) =>
        current?.scopeKey === vars.targetScopeKey ? { scopeKey: vars.targetScopeKey, preferences: saved } : current
      );
    },
  });

  const recentMutation = useMutation({
    mutationFn: async (vars: {
      item: Omit<RecentlyViewedItem, 'viewedAt'> & { viewedAt?: string };
      targetScopeKey: string;
      targetOrgId: number;
      targetUserId: string;
    }) => recordWorkspaceRecentlyViewed(view, vars.item, { userId: vars.targetUserId, orgId: vars.targetOrgId }),
    onSuccess: (saved, vars) => {
      const targetQueryKey = ['workspace-preferences', vars.targetUserId, vars.targetOrgId, view] as const;
      queryClient.setQueryData(targetQueryKey, saved);
      setScopedOverride((current) =>
        current?.scopeKey === vars.targetScopeKey ? { scopeKey: vars.targetScopeKey, preferences: saved } : current
      );
    },
  });

  const updateFilters = useCallback(
    (nextFilters: WorkspaceFilters) => {
      if (!enabled) return;
      const sanitized = sanitizeWorkspaceFilters(nextFilters);
      applyOptimistic((current) => ({ ...current, filters: sanitized }));
      if (persisted) patchMutation.mutate({
        patch: { filters: sanitized },
        targetScopeKey: scopeKey,
        targetOrgId: orgId,
        targetUserId: userId,
      });
    },
    [applyOptimistic, enabled, orgId, patchMutation, persisted, scopeKey, userId]
  );

  const updateColumns = useCallback(
    (partialColumns: Partial<ColumnPreferences>) => {
      if (!enabled) return;
      const sanitized = sanitizeColumnPreferences(partialColumns);
      const patchColumns: Partial<ColumnPreferences> = {};
      if (partialColumns.visibility !== undefined) patchColumns.visibility = sanitized.visibility;
      if (partialColumns.order !== undefined) patchColumns.order = sanitized.order;
      if (partialColumns.widths !== undefined) patchColumns.widths = sanitized.widths;

      applyOptimistic((current) => ({
        ...current,
        columns: {
          visibility: patchColumns.visibility ?? current.columns.visibility,
          order: patchColumns.order ?? current.columns.order,
          widths: patchColumns.widths ?? current.columns.widths,
        },
      }));
      if (persisted) patchMutation.mutate({
        patch: { columns: patchColumns as ColumnPreferences },
        targetScopeKey: scopeKey,
        targetOrgId: orgId,
        targetUserId: userId,
      });
    },
    [applyOptimistic, enabled, orgId, patchMutation, persisted, scopeKey, userId]
  );

  const setColumnVisibility = useCallback(
    (columnKey: string, visible: boolean) => {
      const nextVisibility = { ...preferences.columns.visibility, [columnKey]: visible };
      updateColumns({ visibility: nextVisibility });
    },
    [preferences.columns.visibility, updateColumns]
  );

  const setColumnOrder = useCallback(
    (order: string[]) => {
      updateColumns({ order });
    },
    [updateColumns]
  );

  const setColumnWidth = useCallback(
    (columnKey: string, width: number) => {
      const nextWidths = { ...preferences.columns.widths, [columnKey]: width };
      updateColumns({ widths: nextWidths });
    },
    [preferences.columns.widths, updateColumns]
  );

  const updateInspector = useCallback(
    (partialInspector: Partial<InspectorPreferences>) => {
      if (!enabled) return;
      const sanitized = sanitizeInspectorPreferences(partialInspector);
      applyOptimistic((current) => ({
        ...current,
        inspector: { ...current.inspector, ...sanitized },
      }));
      if (persisted) patchMutation.mutate({
        patch: { inspector: sanitized },
        targetScopeKey: scopeKey,
        targetOrgId: orgId,
        targetUserId: userId,
      });
    },
    [applyOptimistic, enabled, orgId, patchMutation, persisted, scopeKey, userId]
  );

  const recordRecentlyViewed = useCallback(
    (item: Omit<RecentlyViewedItem, 'viewedAt'> & { viewedAt?: string }) => {
      if (!enabled) return;
      const sanitized = sanitizeRecentlyViewedItem(item);
      if (!sanitized) return;
      applyOptimistic((current) => {
        const key = `${sanitized.type}:${sanitized.id}`;
        return {
          ...current,
          recentlyViewed: [
            sanitized,
            ...current.recentlyViewed.filter((existing) => `${existing.type}:${existing.id}` !== key),
          ].slice(0, 20),
        };
      });
      if (persisted) recentMutation.mutate({
        item: sanitized,
        targetScopeKey: scopeKey,
        targetOrgId: orgId,
        targetUserId: userId,
      });
    },
    [applyOptimistic, enabled, orgId, persisted, recentMutation, scopeKey, userId]
  );

  const resetPreferences = useCallback(async () => {
    if (!enabled) return;
    const empty = createEmptyWorkspacePreferences();
    setScopedOverride({ scopeKey, preferences: empty });
    queryClient.setQueryData(queryKey, empty);
    if (persisted) await deleteWorkspacePreferences(view, { userId, orgId });
  }, [enabled, orgId, persisted, queryClient, queryKey, scopeKey, userId, view]);

  return {
    preferences,
    isLoading: enabled && isLoading,
    isReady: enabled && (!persisted || (!isLoading && isFetched)),
    updateFilters,
    updateColumns,
    setColumnVisibility,
    setColumnOrder,
    setColumnWidth,
    updateInspector,
    recordRecentlyViewed,
    resetPreferences,
  };
}
