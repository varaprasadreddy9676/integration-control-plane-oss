import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getUIConfig, updateAdminUiConfig } from '../services/api';
import { getAuthToken, getAuthUser, isAuthChange, type AuthUser } from '../utils/auth-storage';
import { canReadUiConfig } from '../utils/permissions';
import { useTenant } from './tenant-context';
import {
  DEFAULT_BRANDING,
  brandingDocumentTitle,
  normalizeBranding,
  type Branding,
} from './branding';

interface BrandingContextValue {
  branding: Branding;
  /** Persists the branding of the whole gateway, for all organizations (administrators). */
  updateBranding: (next: Partial<Branding>) => Promise<void>;
  isSaving: boolean;
}

// A default keeps presentational components renderable outside the provider
// (unit tests, isolated previews); updates simply resolve without persisting.
const BrandingContext = createContext<BrandingContextValue>({
  branding: DEFAULT_BRANDING,
  updateBranding: async () => undefined,
  isSaving: false,
});

export const BrandingProvider = ({ children }: { children: ReactNode }) => {
  const queryClient = useQueryClient();
  const { orgId } = useTenant();
  const [isSaving, setIsSaving] = useState(false);
  const [authState, setAuthState] = useState<{ token: string | null; user: AuthUser | null }>(() => ({
    token: getAuthToken(),
    user: getAuthUser(),
  }));

  useEffect(() => {
    const syncAuth = (event: Event) => {
      if (!isAuthChange(event)) return;
      setAuthState({ token: getAuthToken(), user: getAuthUser() });
    };
    window.addEventListener('storage', syncAuth);
    window.addEventListener('auth-storage', syncAuth);
    return () => {
      window.removeEventListener('storage', syncAuth);
      window.removeEventListener('auth-storage', syncAuth);
    };
  }, []);

  const canFetchUiConfig = Boolean(authState.token) && canReadUiConfig(authState.user);

  const { data } = useQuery({
    queryKey: ['ui-branding', authState.user?.role ?? null, orgId],
    queryFn: getUIConfig,
    enabled: canFetchUiConfig,
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const branding = useMemo(
    () => normalizeBranding((data as { branding?: unknown } | undefined)?.branding),
    [data]
  );

  useEffect(() => {
    document.title = brandingDocumentTitle(branding);
  }, [branding]);

  const updateBranding = async (next: Partial<Branding>) => {
    setIsSaving(true);
    try {
      await updateAdminUiConfig({ branding: normalizeBranding({ ...branding, ...next }) });
      await queryClient.invalidateQueries({ queryKey: ['ui-branding'] });
    } finally {
      setIsSaving(false);
    }
  };

  const value = useMemo(
    () => ({ branding, updateBranding, isSaving }),
    [branding, isSaving]
  );

  return <BrandingContext.Provider value={value}>{children}</BrandingContext.Provider>;
};

export const useBranding = () => useContext(BrandingContext);
