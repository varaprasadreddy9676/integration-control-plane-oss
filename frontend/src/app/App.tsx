import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import {
  Space,
  Grid,
  Select,
  Modal,
  Dropdown,
  Avatar,
  Tooltip,
  Spin,
} from '@/components/common/LegacyAntdControls';
import { Icon as GatewayIcon } from '../components/common/Icon';
import { useLocation, Routes, Route, Navigate } from 'react-router-dom';
import { ErrorBoundary } from '../components/common/ErrorBoundary';
import { getOrgSwitchDestination, shouldConfirmOrgSwitch, useNavigateWithParams } from '../utils/navigation';
import { shortTenantName } from '../utils/tenant-display';
import { useTenant } from './tenant-context';
import { useThemeMode } from './theme-provider';
import { useBranding } from './branding-provider';
import { THEME_PACK_LIST, isThemePackId } from '../design-system/theme/packs';
import { useAuth } from './auth-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePageViewTracking } from '../hooks/useActivityTracker';
import { useRealtimeInvalidation, useRealtimeIsConnected } from '../hooks/useRealtimeInvalidation';
import { PortalScopeBadge } from '../components/portal/PortalScopeBadge';
import { TenantLoadingState } from '../components/common/TenantLoadingState';
import { TenantErrorState } from '../components/common/TenantErrorState';
import { ToastHost } from '../components/common/ToastHost';
import { OrgContextGuard } from '../components/OrgContextGuard';
import { cssVar, useDesignTokens, spacingToNumber } from '../design-system/utils';
import { listAdminOrgSummaries } from '../services/api';
import { isFeatureEnabled } from '../utils/featureFlags';
const CommandPalette = lazy(() =>
  import('../components/layout/CommandPalette').then((m) => ({ default: m.CommandPalette }))
);
import { AppSidebar } from '../components/layout/AppSidebar';
import { getActiveNavigationKey } from './navigation-state';
import { AppShell } from '@astryxdesign/core/AppShell';
import { MobileNav } from '@astryxdesign/core/MobileNav';
import { SideNavRenderContext } from '@astryxdesign/core/SideNav';
import { TopNav } from '@astryxdesign/core/TopNav';
import '../design-system/theme/responsive-dashboard.css';
import { Button } from '../components/common/LegacyButton';
import { Typography } from '../components/common/LegacyTypography';
import { LANDING_PUBLIC_MODE } from '../features/landing/landing-config';
import { Button as AstryxButton } from '@astryxdesign/core/Button';
import { ActivityCentre, useActivity } from '../features/activity/ActivityCentre';
import { useWorkspacePreferences } from '../hooks/useWorkspacePreferences';
import { shellNavigation } from './shell-navigation';
import { DemoViewerBanner } from '../components/common/DemoViewerBanner';
import { useGatewayHealth } from '../features/system-status/useGatewayHealth';
import { SendingPausedBanner } from './SendingPausedBanner';

// ── Lazy-loaded route chunks ────────────────────────────────────────────────
// Each import() becomes a separate bundle chunk loaded only when first visited.
//
// If a chunk request hangs or fails (most commonly because a new deploy removed the
// old chunk file this tab's manifest still points to), Suspense would otherwise show
// its fallback spinner forever with no way to recover short of a manual refresh. Race
// the import against a timeout and force one reload to pick up the current manifest.
const CHUNK_RELOAD_KEY = 'igw_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 10_000;
const CHUNK_LOAD_TIMEOUT_MS = 20_000;

const n = <K extends string>(mod: Promise<Record<K, React.ComponentType>>, key: K) => {
  const withTimeout = Promise.race([
    mod,
    new Promise<Record<K, React.ComponentType>>((_, reject) =>
      setTimeout(() => reject(new Error(`Chunk load timed out: ${key}`)), CHUNK_LOAD_TIMEOUT_MS)
    ),
  ]);

  return withTimeout
    .then((m) => ({ default: m[key] }))
    .catch((error) => {
      const lastReload = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
      const now = Date.now();
      if (now - lastReload > CHUNK_RELOAD_COOLDOWN_MS) {
        sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
        window.location.reload();
        // Never resolves — the reload takes over before React would try to render this.
        return new Promise<{ default: React.ComponentType }>(() => {});
      }
      throw error;
    });
};

const DocsPage = lazy(() => n(import('../features/landing/DocsPage'), 'DocsPage'));
const LandingPage = lazy(() => n(import('../features/landing/LandingPage'), 'LandingPage'));
const LoginRoute = lazy(() => n(import('../features/auth/LoginRoute'), 'LoginRoute'));
const LoginSsoRoute = lazy(() => n(import('../features/auth/LoginSsoRoute'), 'LoginSsoRoute'));
const SetupWizard = lazy(() => import('../features/setup/SetupWizard').then((m) => ({ default: m.SetupWizard })));
const PortalLaunchRoute = lazy(() => n(import('../features/auth/PortalLaunchRoute'), 'PortalLaunchRoute'));
const DashboardRoute = lazy(() => n(import('../features/dashboard/DashboardRoute'), 'DashboardRoute'));
const UnifiedIntegrationsRoute = lazy(() =>
  n(import('../features/integrations/routes/UnifiedIntegrationsRoute'), 'UnifiedIntegrationsRoute')
);
const IntegrationDetailRoute = lazy(() =>
  n(import('../features/integrations/routes/IntegrationDetailRoute'), 'IntegrationDetailRoute')
);
const InboundIntegrationDetailRoute = lazy(() =>
  import('../features/inbound-integrations').then((m) => ({ default: m.InboundIntegrationDetailRoute }))
);
const DLQRoute = lazy(() => n(import('../features/integrations/routes/DLQRoute'), 'DLQRoute'));
const FlowBuilderListRoute = lazy(() =>
  n(import('../features/flowBuilder/routes/FlowBuilderListRoute'), 'FlowBuilderListRoute')
);
const FlowBuilderRoute = lazy(() => n(import('../features/flowBuilder/routes/FlowBuilderRoute'), 'FlowBuilderRoute'));
const LogsRoute = lazy(() => n(import('../features/logs/routes/LogsRoute'), 'LogsRoute'));
const LogDetailRoute = lazy(() => n(import('../features/logs/routes/LogDetailRoute'), 'LogDetailRoute'));
const SystemLogsRoute = lazy(() =>
  import('../features/system-logs/routes/SystemLogsRoute').then((m) => ({ default: m.default }))
);
const EventAuditRoute = lazy(() => n(import('../features/events/routes/EventAuditRoute'), 'EventAuditRoute'));
const EventCatalogRoute = lazy(() => n(import('../features/events/routes/EventCatalogRoute'), 'EventCatalogRoute'));
const AlertCenterRoute = lazy(() => n(import('../features/alert-center/routes/AlertCenterRoute'), 'AlertCenterRoute'));
const BulkOperationsRoute = lazy(() => n(import('../features/bulk/routes/BulkOperationsRoute'), 'BulkOperationsRoute'));
const ScheduledIntegrationsRoute = lazy(() =>
  n(import('../features/scheduled/routes/ScheduledIntegrationsRoute'), 'ScheduledIntegrationsRoute')
);
const ScheduledJobsRoute = lazy(() =>
  n(import('../features/scheduled-jobs/routes/ScheduledJobsRoute'), 'ScheduledJobsRoute')
);
const ScheduledJobDetailRoute = lazy(() =>
  n(import('../features/scheduled-jobs/routes/ScheduledJobDetailRoute'), 'ScheduledJobDetailRoute')
);
const TemplatesRoute = lazy(() => n(import('../features/templates/routes/TemplatesRoute'), 'TemplatesRoute'));
const ExamplesRoute = lazy(() => n(import('../features/examples/ExamplesRoute'), 'ExamplesRoute'));
const TemplateDetailRoute = lazy(() =>
  n(import('../features/templates/routes/TemplateDetailRoute'), 'TemplateDetailRoute')
);
const LookupsRoute = lazy(() => n(import('../features/lookups/routes/LookupsRoute'), 'LookupsRoute'));
const LookupDetailRoute = lazy(() => n(import('../features/lookups/routes/LookupDetailRoute'), 'LookupDetailRoute'));
const LookupStatsRoute = lazy(() => n(import('../features/lookups/routes/LookupStatsRoute'), 'LookupStatsRoute'));
const VersionsRoute = lazy(() => n(import('../features/versions/routes/VersionsRoute'), 'VersionsRoute'));
const SettingsRoute = lazy(() => n(import('../features/settings/SettingsRoute'), 'SettingsRoute'));
const AppearanceRoute = lazy(() => n(import('../features/settings/AppearanceRoute'), 'AppearanceRoute'));
const EventSourceSettingsRoute = lazy(() =>
  n(import('../features/settings/EventSourceSettingsRoute'), 'EventSourceSettingsRoute')
);
const MysqlPoolSettingsRoute = lazy(() =>
  n(import('../features/settings/MysqlPoolSettingsRoute'), 'MysqlPoolSettingsRoute')
);
const BackupsRoute = lazy(() => n(import('../features/settings/BackupsRoute'), 'BackupsRoute'));
const UpdatesRoute = lazy(() => n(import('../features/settings/UpdatesRoute'), 'UpdatesRoute'));
const SendingRoute = lazy(() => n(import('../features/settings/SendingRoute'), 'SendingRoute'));
const HealthCheckRoute = lazy(() => n(import('../features/settings/HealthCheckRoute'), 'HealthCheckRoute'));
const SenderProfilesRoute = lazy(() => n(import('../features/settings/SenderProfilesRoute'), 'SenderProfilesRoute'));
const ProvidersRoute = lazy(() => n(import('../features/settings/ProvidersRoute'), 'ProvidersRoute'));
const UserManagementRoute = lazy(() => n(import('../features/settings/UserManagementRoute'), 'UserManagementRoute'));
const HelpRoute = lazy(() => n(import('../features/help/routes/HelpRoute'), 'HelpRoute'));
const LookupGuideRoute = lazy(() => n(import('../features/help/routes/LookupGuideRoute'), 'LookupGuideRoute'));
const OrgDirectoryRoute = lazy(() => n(import('../features/admin/OrgDirectoryRoute'), 'OrgDirectoryRoute'));
const UserActivityRoute = lazy(() => n(import('../features/admin/UserActivityRoute'), 'UserActivityRoute'));
const StorageStatsRoute = lazy(() => n(import('../features/admin/StorageStatsRoute'), 'StorageStatsRoute'));
const AuditLogsRoute = lazy(() => n(import('../features/admin/AuditLogsRoute'), 'AuditLogsRoute'));
const RoleManagementRoute = lazy(() => n(import('../features/admin/RoleManagementRoute'), 'RoleManagementRoute'));
const PermissionsDemoRoute = lazy(() => n(import('../features/admin/PermissionsDemoRoute'), 'PermissionsDemoRoute'));
const AdminRateLimitsRoute = lazy(() => n(import('../features/settings/AdminRateLimitsRoute'), 'AdminRateLimitsRoute'));
const InstanceSettingsRoute = lazy(() => n(import('../features/admin/InstanceSettingsRoute'), 'InstanceSettingsRoute'));
const ComponentsRoute = lazy(() => n(import('../features/admin/ComponentsRoute'), 'ComponentsRoute'));
const ApiKeysRoute = lazy(() => n(import('../features/settings/ApiKeysRoute'), 'ApiKeysRoute'));
const SystemStatusRoute = lazy(() =>
  import('../features/system-status/routes/SystemStatusRoute').then((m) => ({ default: m.default }))
);

const RouteFallback = () => (
  // data-route-loading: page transitions wait for this to go (view-transition.ts).
  <div data-route-loading className="ui-extracted-d0b5df9733">
    <Spin size="large" />
  </div>
);

export function ShellEnvironment() {
  const environment = import.meta.env.VITE_ENVIRONMENT?.trim();
  return environment ? <span className="shell-environment">{environment}</span> : null;
}

export const App = () => {
  useRealtimeInvalidation();
  const { token, spacing, zIndex: zIndexTokens } = useDesignTokens();
  const screens = Grid.useBreakpoint();
  const isMobile = !screens.md;
  const location = useLocation();
  const navigate = useNavigateWithParams();
  const { tenant, isLoading, error, orgId, retryTenant, setManualOrgId, clearOrgId } = useTenant();
  const { isAuthenticated, user, exitImpersonation, logout } = useAuth();
  const isSuperAdmin = user?.role === 'SUPER_ADMIN';
  const isAdmin = user?.role === 'ADMIN';
  const isImpersonating = user?.impersonated;
  const isPortalSession = !!(user as any)?.isPortalSession;
  const portalAllowedViews: string[] = useMemo(() => {
    if (!isPortalSession) return [];
    try {
      const stored = localStorage.getItem('integration_gateway_user');
      return stored ? (JSON.parse(stored)?.allowedViews ?? []) : [];
    } catch {
      return [];
    }
  }, [isPortalSession, user]);
  const { mode, setMode, toggleMode, pack, setPack } = useThemeMode();
  const { branding } = useBranding();
  const queryClient = useQueryClient();
  const [activityOpen, setActivityOpen] = useState(false);
  const activity = useActivity(isAuthenticated && !isPortalSession);
  const runningActivity = activity.data?.running?.length ?? 0;

  // -------- PORTAL EMBED LOGIC --------
  const searchParams = new URLSearchParams(location.search);
  const embeddedParam = searchParams.get('embedded') === 'true';
  const tokenParam = searchParams.get('token');
  const [isEmbedded] = useState(() => {
    // Check URL param or if loaded inside an actual iframe
    return embeddedParam || window.self !== window.top;
  });

  // If a magic link token is in the URL, decode it and hydrate the auth context
  // in-place — no page reload, no redirect (which would break Vite's base path).
  useEffect(() => {
    if (!tokenParam) return;
    // Only inject if this token is different from what's already stored
    const existingToken = localStorage.getItem('integration_gateway_token');
    if (existingToken === tokenParam) return;

    try {
      // Decode JWT payload (middle segment) — no signature verification needed here,
      // the backend will validate it on every API call.
      const base64Payload = tokenParam.split('.')[1];
      const payload = JSON.parse(atob(base64Payload)) as {
        sub: string;
        email: string;
        role: string;
        orgId?: number;
        isPortalSession?: boolean;
        profileId?: string;
        allowedIntegrationIds?: string[];
        allowedTags?: string[];
        allowedViews?: string[];
        tokenVersion?: number;
        type?: string;
      };

      // Write token + synthetic user into localStorage so auth-context picks them up
      localStorage.setItem('integration_gateway_token', tokenParam);
      localStorage.setItem(
        'integration_gateway_user',
        JSON.stringify({
          id: payload.sub,
          email: payload.email,
          role: payload.role,
          orgId: payload.orgId ?? null,
          isPortalSession: payload.isPortalSession ?? false,
          ...(payload.profileId
            ? {
                profileId: payload.profileId,
                allowedIntegrationIds: payload.allowedIntegrationIds ?? [],
                allowedTags: payload.allowedTags ?? [],
                allowedViews: payload.allowedViews ?? ['dashboard', 'logs'],
              }
            : {}),
        })
      );

      // Persist orgId so tenant-context resolves the right org
      if (payload.orgId) {
        localStorage.setItem('integration_gateway_org_id', String(payload.orgId));
      }

      // Fire the custom event so auth-context and tenant-context re-read localStorage
      window.dispatchEvent(new Event('auth-storage'));
    } catch (err) {
      console.warn('[Portal] Failed to decode magic link token', err);
    }
  }, [tokenParam, token]);

  // Remove the token from the browser URL immediately after bootstrap so it
  // does not appear in server logs, browser history, or get copied accidentally.
  useEffect(() => {
    if (!tokenParam) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url.toString());
    } catch {
      // ignore — replaceState not critical
    }
  }, [tokenParam]);
  // ------------------------------------

  // Automatic page view and navigation tracking
  usePageViewTracking();

  const { preferences, updateFilters } = useWorkspacePreferences('shell');
  const [localCollapsed, setCollapsed] = useState(() => {
    const saved = localStorage.getItem('sidebar-collapsed');
    return saved ? JSON.parse(saved) : false;
  });

  const collapsed = typeof preferences.filters.compactRail === 'boolean'
    ? preferences.filters.compactRail : localCollapsed;

  useEffect(() => {
    localStorage.setItem('sidebar-collapsed', JSON.stringify(localCollapsed));
  }, [localCollapsed]);

  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setCmdPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, []);

  // Handle logout with complete cache clearing
  const handleLogout = () => {
    // Clear React Query cache
    queryClient.clear();

    // Clear all localStorage items (except theme preference)
    const themeMode = localStorage.getItem('theme-mode');
    localStorage.clear();
    if (themeMode) {
      localStorage.setItem('theme-mode', themeMode);
    }

    // Clear sessionStorage
    sessionStorage.clear();

    // Call auth logout (clears auth tokens and user state)
    logout();

    // Navigate to login page
    navigate('/login');
  };

  const navGroups = useMemo(() => shellNavigation({
    role: user?.role,
    hasOrg: orgId > 0,
    portal: isPortalSession,
    views: portalAllowedViews,
    flows: isFeatureEnabled('integrationFlowBuilderEnabled'),
  }), [user?.role, orgId, isPortalSession, portalAllowedViews]);
  const activeKey = getActiveNavigationKey(location.pathname, navGroups, location.search) ?? '';

  const isLoginRoute = location.pathname.startsWith('/login');
  const isSetupRoute = location.pathname === '/setup';
  const isLandingRoute = location.pathname === '/';
  const isDocsRoute = location.pathname.startsWith('/docs');
  const isPortalLaunchRoute = location.pathname.startsWith('/portal/launch');
  useEffect(() => {
    if (!isLoginRoute || isAuthenticated) return;
    let active = true;
    const api = new URL(import.meta.env.VITE_API_BASE_URL || '/api/v1', window.location.origin);
    fetch(`${api.toString().replace(/\/$/, '')}/setup/status`)
      .then((response) => response.json())
      .then((result: { needsSetup?: boolean; adminExists?: boolean }) => {
        if (active && result.needsSetup && !result.adminExists) navigate('/setup', { replace: true });
      })
      .catch(() => undefined);
    return () => { active = false; };
  }, [isLoginRoute, isAuthenticated, navigate]);
  const isSystemStatusStandaloneRoute = location.pathname.startsWith('/status/system');
  const isAdminRoute = location.pathname.startsWith('/admin');
  // Portal launch route should bypass tenant checks (orgId set after auth)
  const canSkipTenant = ((isSuperAdmin || isAdmin) && isAdminRoute) || isPortalLaunchRoute;

  // On initial login, redirect SUPER_ADMIN to admin dashboard
  useEffect(() => {
    if (isAuthenticated && isSuperAdmin && location.pathname === '/') {
      navigate('/admin/orgs');
    }
  }, [isAuthenticated, isSuperAdmin, location.pathname, navigate]);

  const realtimeConnected = useRealtimeIsConnected();
  const { data: gatewayHealth } = useGatewayHealth(user?.role);
  const { data: adminOrgs = [] } = useQuery({
    queryKey: ['adminOrgsSummary'],
    queryFn: listAdminOrgSummaries,
    enabled: isSuperAdmin || isAdmin,
    staleTime: 30 * 1000,
  });

  const canCreate = !isPortalSession && user?.role !== 'VIEWER' && orgId > 0;

  const handleOrgChange = (value?: number) => {
    if (!value) {
      Modal.confirm({
        title: 'Clear org context?',
        content: 'You will return to the global admin view.',
        okText: 'Clear',
        okButtonProps: { danger: true },
        cancelText: 'Cancel',
        onOk: () => clearOrgId(),
      });
      return;
    }

    if (Number(value) === orgId) return;
    const orgSwitchDestination = getOrgSwitchDestination(location.pathname);
    if (!shouldConfirmOrgSwitch(orgId)) {
      setManualOrgId(Number(value), orgSwitchDestination || undefined);
      return;
    }

    Modal.confirm({
      title: 'Switch organization?',
      content: orgSwitchDestination
        ? `Switch context to Org ${value}? This record belongs to the current organization, so you will return to its list. Unsaved changes will be lost.`
        : `Switch context to Org ${value}? Unsaved changes may be lost.`,
      okText: 'Switch',
      cancelText: 'Cancel',
      onOk: () => setManualOrgId(Number(value), orgSwitchDestination || undefined),
    });
  };

  const createMenuItems = [
    {
      key: 'integration',
      icon: <GatewayIcon name="ApiOutlined" />,
      label: 'New integration',
      onClick: () => navigate('/integrations/new'),
    },
    {
      key: 'inbound',
      icon: <GatewayIcon name="CloudServerOutlined" />,
      label: 'New inbound integration',
      onClick: () => navigate('/inbound-integrations/new'),
    },
    {
      key: 'scheduled-job',
      icon: <GatewayIcon name="CalendarOutlined" />,
      label: 'New scheduled job',
      onClick: () => navigate('/scheduled-jobs/new'),
    },
    {
      key: 'template',
      icon: <GatewayIcon name="AppstoreOutlined" />,
      label: 'New template',
      onClick: () => navigate('/templates/new'),
    },
    {
      key: 'lookup',
      icon: <GatewayIcon name="DatabaseOutlined" />,
      label: 'New lookup mapping',
      onClick: () => navigate('/lookups/new'),
    },
    ...(isFeatureEnabled('integrationFlowBuilderEnabled')
      ? [
          {
            key: 'flow',
            icon: <GatewayIcon name="BlockOutlined" />,
            label: 'New flow',
            onClick: () => navigate('/flow-builder/new'),
          },
        ]
      : []),
  ];
  const mobileMoreMenuItems = [
    { key: 'user', label: user?.email ?? 'Account', disabled: true },
    ...(canCreate ? [{ type: 'group' as const, label: 'Create', children: createMenuItems }] : []),
    { type: 'divider' as const },
    ...(!isPortalSession ? [{ key: 'activity', label: 'Background activity', onClick: () => setActivityOpen(true) }] : []),
    ...(!isPortalSession
      ? [
          {
            key: 'settings',
            icon: <GatewayIcon name="SettingOutlined" />,
            label: 'Organization settings',
            onClick: () => navigate('/settings'),
          },
          {
            key: 'permissions',
            icon: <GatewayIcon name="IdcardOutlined" />,
            label: 'My permissions',
            onClick: () => navigate('/admin/permissions'),
          },
        ]
      : []),
    {
      key: 'theme',
      icon: mode === 'dark' ? <GatewayIcon name="SunOutlined" /> : <GatewayIcon name="MoonOutlined" />,
      label: mode === 'dark' ? 'Light mode' : 'Dark mode',
      onClick: toggleMode,
    },
    { type: 'divider' as const },
  ];

  // Appearance menu — the packs plus the two modes, so a theme is one click away
  // from anywhere. The full screen holds density and the contrast details.
  const appearanceMenuItems = [
    {
      key: 'mode',
      type: 'group' as const,
      label: 'Mode',
      children: [
        {
          key: 'mode-light',
          icon: mode === 'light' ? <GatewayIcon name="CheckOutlined" /> : <span className="global-menu-spacer" />,
          label: 'Light',
        },
        {
          key: 'mode-dark',
          icon: mode === 'dark' ? <GatewayIcon name="CheckOutlined" /> : <span className="global-menu-spacer" />,
          label: 'Dark',
        },
      ],
    },
    { type: 'divider' as const },
    {
      key: 'packs',
      type: 'group' as const,
      label: 'Theme',
      children: THEME_PACK_LIST.map((entry) => ({
        key: `pack-${entry.id}`,
        icon: pack === entry.id ? <GatewayIcon name="CheckOutlined" /> : <span className="global-menu-spacer" />,
        label: entry.name,
      })),
    },
    { type: 'divider' as const },
    { key: 'appearance-settings', label: 'All appearance settings…' },
  ];

  const onAppearanceMenuClick = ({ key }: { key: string }) => {
    if (key === 'mode-light') return setMode('light');
    if (key === 'mode-dark') return setMode('dark');
    if (key === 'appearance-settings') return navigate('/settings/appearance');
    if (key.startsWith('pack-')) {
      const next = key.slice('pack-'.length);
      if (isThemePackId(next)) setPack(next);
    }
  };

  // User profile dropdown items
  const userMenuItems = [
    {
      key: 'user-info',
      label: (
        <div className="ui-extracted-ea0765548d">
          <Typography.Text strong className="ui-extracted-991c3e85b7">
            {user?.email}
          </Typography.Text>
          <Typography.Text type="secondary" className="console-type-caption">
            {user?.role?.replace(/_/g, ' ')}
          </Typography.Text>
        </div>
      ),
      disabled: true,
    },
    { type: 'divider' as const },
    ...(!isPortalSession
      ? [
          {
            key: 'settings',
            icon: <GatewayIcon name="SettingOutlined" />,
            label: 'Organization settings',
            onClick: () => navigate('/settings'),
          },
          {
            key: 'permissions',
            icon: <GatewayIcon name="IdcardOutlined" />,
            label: 'My permissions',
            onClick: () => navigate('/admin/permissions'),
          },
          { type: 'divider' as const },
        ]
      : []),
  ];

  useEffect(() => {
    if (!isAuthenticated && !isLoginRoute && !isLandingRoute && !isDocsRoute) {
      sessionStorage.setItem('auth_redirect', `${location.pathname}${location.search}`);
    }
  }, [isAuthenticated, isLoginRoute, location.pathname, location.search]);

  // Toggle sidebar (for hamburger button)
  const toggleSidebar = () => {
    setCollapsed(!collapsed);
    updateFilters({ compactRail: !collapsed });
  };

  const sidebarProps = {
    collapsed,
    isMobile,
    navGroups,
    activeKey,
    onNavigate: (path: string) => {
      navigate(path, path.split('?')[0] === '/logs' ? { state: { applyFilters: Date.now() } } : undefined);
    },
    onToggle: toggleSidebar,
  };

  const searchLabel = !isPortalSession && orgId > 0 ? 'Search pages and records' : 'Search pages';
  const hasAppNavigation = !isEmbedded && !isSystemStatusStandaloneRoute;
  const renderShell = () => (
    <div className="app-shell">
      <ToastHost />
      {hasAppNavigation && !realtimeConnected && <div role="status" className="shell-connection">Reconnecting…</div>}
      <SendingPausedBanner paused={gatewayHealth?.sending?.paused === true} />
      {cmdPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            key={JSON.stringify([user?.id, user?.role, isPortalSession])}
            orgId={isPortalSession ? undefined : orgId}
            open={cmdPaletteOpen}
            onClose={() => setCmdPaletteOpen(false)}
            navGroups={navGroups}
            onNavigate={sidebarProps.onNavigate}
          />
        </Suspense>
      )}

      <AppShell
        className="product-app-shell"
        variant="section"
        height="auto"
        contentPadding={0}
        mobileNav={{
          content: (
            <MobileNav className="product-mobile-nav" header={branding.productName} label="Workspace navigation">
              <SideNavRenderContext value="drawer-content">
                <AppSidebar {...sidebarProps} isMobile />
              </SideNavRenderContext>
            </MobileNav>
          ),
        }}
        sideNav={hasAppNavigation ? <AppSidebar {...sidebarProps} /> : undefined}
        topNav={
          hasAppNavigation ? (
            <TopNav
              className="product-top-nav"
              startContent={
                <div className="product-top-nav-content">
                  <div className="shell-organization">
                    {!((isSuperAdmin || isAdmin) && !isImpersonating) && (
                      <strong className="shell-organization-name">{shortTenantName(tenant?.tenantName) ?? 'Organization'}</strong>
                    )}
                    {isPortalSession && <PortalScopeBadge />}

                    {(isSuperAdmin || isAdmin) && !isImpersonating && (
                      <Select
                        size="small"
                        placeholder="Select organization"
                        value={orgId && orgId > 0 ? orgId : undefined}
                        className="global-org-switcher"
                        aria-label="Organization context"
                        style={isMobile ? { flex: 1, minWidth: 0 } : undefined}
                        allowClear
                        options={adminOrgs.map((org) => ({
                          label: org.name ? `${org.name} (Org ${org.orgId})` : `Org ${org.orgId}`,
                          value: org.orgId,
                        }))}
                        onChange={handleOrgChange}
                      />
                    )}
                    <ShellEnvironment />
                  </div>

                  {/* Right: Actions */}
                  <Space className="product-top-nav-actions" size={spacingToNumber(spacing[2])}>
                    <Tooltip title={`${searchLabel} (⌘K)`}>
                      <Button
                        className="global-search-trigger"
                        type="default"
                        icon={<GatewayIcon name="SearchOutlined" />}
                        onClick={() => setCmdPaletteOpen(true)}
                        aria-label={searchLabel}
                      >
                        <span>{searchLabel}</span>
                        {!isMobile && <kbd>⌘K</kbd>}
                      </Button>
                    </Tooltip>

                    {canCreate && (
                      <Dropdown trigger={['click']} menu={{ items: createMenuItems }}>
                        <Button
                          className="global-create-trigger"
                          type="primary"
                          icon={<GatewayIcon name="PlusOutlined" />}
                          aria-label="Create"
                        >
                          <span className="global-create-label">{!isMobile && 'Create'}</span>
                        </Button>
                      </Dropdown>
                    )}

                    {!isPortalSession && (
                      <AstryxButton
                        label={runningActivity ? `Background activity, ${runningActivity} running` : 'Background activity'}
                        tooltip={runningActivity ? `${runningActivity} running` : 'Background activity'}
                        icon={<GatewayIcon name="HistoryOutlined" />}
                        variant="ghost"
                        isIconOnly
                        onClick={() => setActivityOpen(true)}
                      />
                    )}
                    {!isPortalSession && <ActivityCentre open={activityOpen} onOpenChange={setActivityOpen} />}

                    {/* Appearance: packs and mode */}
                    <Dropdown
                      trigger={['click']}
                      placement="bottomRight"
                      menu={{ items: appearanceMenuItems, onClick: onAppearanceMenuClick }}
                    >
                      <Button
                        type="text"
                        icon={mode === 'dark' ? <GatewayIcon name="SunOutlined" /> : <GatewayIcon name="MoonOutlined" />}
                        aria-label="Appearance and theme"
                        title="Appearance"
                        className="global-header-icon-button"
                      />
                    </Dropdown>

                    {/* User profile dropdown */}
                    <Dropdown menu={{ items: userMenuItems }} placement="bottomRight" trigger={['click']}>
                      <Button type="text" className="global-user-menu-trigger" aria-label="Account">
                        <Avatar
                          size={28}
                          style={{
                            background: 'var(--color-accent)',
                            color: 'var(--color-on-accent)',
                            fontSize: 'var(--console-type-caption)',
                            fontWeight: 600,
                            flexShrink: 0,
                          }}
                        >
                          {(user?.email?.[0] ?? 'U').toUpperCase()}
                        </Avatar>
                        {!isMobile && (
                          <Typography.Text
                            style={{
                              fontSize: 'var(--console-type-body)',
                              color: token.colorText,
                              maxWidth: 120,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {user?.email?.split('@')[0]}
                          </Typography.Text>
                        )}
                        <GatewayIcon name="DownOutlined" aria-hidden="true" />
                      </Button>
                    </Dropdown>
                    <Tooltip title="Log out">
                      <Button
                        type="default"
                        icon={<GatewayIcon name="LogoutOutlined" />}
                        className="global-logout-trigger"
                        aria-label="Log out"
                        onClick={handleLogout}
                      >
                        <span className="global-logout-label">Log out</span>
                      </Button>
                    </Tooltip>
                  </Space>
                </div>
              }
              endContent={
                isMobile ? (
                  <Space className="mobile-top-actions" size={spacingToNumber(spacing[1])}>
                    <div className="shell-mobile-context">
                      {(isSuperAdmin || isAdmin) && !isImpersonating ? (
                        <Select
                          className="mobile-org-switcher"
                          size="small"
                          aria-label="Switch organization"
                          placeholder="Select org"
                          value={orgId > 0 ? orgId : undefined}
                          allowClear
                          options={adminOrgs.map((org) => ({
                            label: org.name ? `${org.name} (Org ${org.orgId})` : `Org ${org.orgId}`,
                            value: org.orgId,
                          }))}
                          onChange={handleOrgChange}
                        />
                      ) : tenant?.tenantName ? (
                        <Typography.Text className="mobile-tenant-name" ellipsis>
                          {shortTenantName(tenant.tenantName)}
                        </Typography.Text>
                      ) : null}
                      <ShellEnvironment />
                    </div>
                    <Tooltip title={searchLabel}>
                      <Button
                        type="text"
                        icon={<GatewayIcon name="SearchOutlined" />}
                        aria-label={searchLabel}
                        onClick={() => setCmdPaletteOpen(true)}
                      />
                    </Tooltip>
                    <Dropdown menu={{ items: mobileMoreMenuItems }} trigger={['click']} placement="bottomRight">
                      <Button type="text" icon={<GatewayIcon name="EllipsisOutlined" />} aria-label="Account and more actions" />
                    </Dropdown>
                    <Tooltip title="Log out">
                      <Button
                        type="default"
                        className="global-logout-trigger global-logout-trigger--mobile"
                        aria-label="Log out"
                        onClick={handleLogout}
                      >
                        <span className="global-logout-label">Log out</span>
                      </Button>
                    </Tooltip>
                  </Space>
                ) : undefined
              }
            />
          ) : undefined
        }
      >
        <div
          id="main-content"
          tabIndex={-1}
          style={{
            padding: isEmbedded ? 0 : isMobile ? spacing[4] : spacing[5],
            minHeight: isEmbedded ? '100vh' : 'calc(100vh - 64px)',
            background: isEmbedded ? 'transparent' : cssVar.bg.base,
            outline: 'none',
          }}
        >
          <div className="content-shell">
            <DemoViewerBanner />
            {isImpersonating && (
              <div className="console-margin-bottom-4">
                <div
                  style={{
                    padding: `${spacing[3]} ${spacing[4]}`,
                    borderRadius: 8,
                    border: `1px solid ${cssVar.warning.border}`,
                    background: cssVar.warning.bg,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: spacing[4],
                  }}
                >
                  <div>
                    <Typography.Text strong>Impersonation active</Typography.Text>
                    <Typography.Paragraph className="console-margin-none">
                      You are acting as org {user?.orgId ?? 'unknown'} ({user?.role}).
                    </Typography.Paragraph>
                  </div>
                  <Button onClick={exitImpersonation}>Exit impersonation</Button>
                </div>
              </div>
            )}
            <div className="content-stack">
              <ErrorBoundary>
                <Suspense fallback={<RouteFallback />}>
                  <Routes>
                    <Route path="/" element={<Navigate to="/dashboard" replace />} />
                    <Route path="/dashboard" element={<DashboardRoute />} />
                    <Route path="/integrations" element={<UnifiedIntegrationsRoute />} />
                    <Route path="/integrations/:id" element={<IntegrationDetailRoute />} />
                    <Route path="/inbound-integrations" element={<Navigate to="/integrations?tab=inbound" replace />} />
                    <Route path="/inbound-integrations/:id" element={<InboundIntegrationDetailRoute />} />
                    {isFeatureEnabled('integrationFlowBuilderEnabled') && (
                      <>
                        <Route path="/flow-builder" element={<FlowBuilderListRoute />} />
                        <Route path="/flow-builder/new" element={<FlowBuilderRoute />} />
                        <Route path="/flow-builder/:integrationId" element={<FlowBuilderRoute />} />
                      </>
                    )}
                    <Route path="/events" element={<EventAuditRoute />} />
                    <Route path="/events/catalog" element={<EventCatalogRoute />} />
                    <Route path="/lookups" element={<LookupsRoute />} />
                    <Route path="/lookups/stats" element={<LookupStatsRoute />} />
                    <Route path="/lookups/:id" element={<LookupDetailRoute />} />
                    <Route path="/logs" element={<LogsRoute />} />
                    <Route path="/logs/:id" element={<LogDetailRoute />} />
                    <Route path="/dlq" element={<DLQRoute />} />
                    <Route path="/scheduled" element={<ScheduledIntegrationsRoute />} />
                    <Route path="/scheduled-jobs" element={<ScheduledJobsRoute />} />
                    <Route path="/scheduled-jobs/:id" element={<ScheduledJobDetailRoute />} />
                    <Route path="/alert-center" element={<AlertCenterRoute />} />
                    <Route path="/system-logs" element={<SystemLogsRoute />} />
                    <Route path="/templates" element={<TemplatesRoute />} />
                    <Route path="/examples" element={<ExamplesRoute />} />
                    <Route path="/templates/new" element={<TemplateDetailRoute />} />
                    <Route path="/templates/:id" element={<TemplateDetailRoute />} />
                    <Route path="/bulk" element={<BulkOperationsRoute />} />
                    <Route path="/versions/:integrationName" element={<VersionsRoute />} />
                    <Route path="/settings" element={<SettingsRoute />} />
                    <Route path="/settings/appearance" element={<AppearanceRoute />} />
                    <Route path="/settings/event-source" element={<EventSourceSettingsRoute />} />
                    <Route path="/settings/mysql-pool" element={<MysqlPoolSettingsRoute />} />
                    <Route path="/settings/backups" element={<BackupsRoute />} />
                    <Route path="/settings/updates" element={<UpdatesRoute />} />
                    <Route path="/settings/sending" element={<SendingRoute />} />
                    <Route path="/settings/health-check" element={<HealthCheckRoute />} />
                    <Route path="/settings/sender-profiles" element={<SenderProfilesRoute />} />
                    <Route path="/settings/providers" element={<ProvidersRoute />} />
                    <Route path="/admin/users" element={<UserManagementRoute />} />
                    <Route path="/admin/orgs" element={<OrgDirectoryRoute />} />
                    <Route path="/admin/roles" element={<RoleManagementRoute />} />
                    <Route path="/admin/api-keys" element={<ApiKeysRoute />} />
                    <Route path="/admin/permissions" element={<PermissionsDemoRoute />} />
                    <Route path="/admin/rate-limits" element={<AdminRateLimitsRoute />} />
                    <Route path="/admin/audit-logs" element={<AuditLogsRoute />} />
                    <Route path="/admin/user-activity" element={<UserActivityRoute />} />
                    <Route path="/admin/storage" element={<StorageStatsRoute />} />
                    <Route path="/admin/system-status" element={<SystemStatusRoute mode="admin" />} />
                    <Route path="/admin/instance/:section?" element={<InstanceSettingsRoute />} />
                    <Route path="/admin/components" element={<ComponentsRoute />} />
                    <Route path="/status/system" element={<SystemStatusRoute mode="standalone" />} />
                    <Route path="/help" element={<HelpRoute />} />
                    <Route path="/help/lookup-guide" element={<LookupGuideRoute />} />
                    <Route path="*" element={<Navigate to="/dashboard" replace />} />
                  </Routes>
                </Suspense>
              </ErrorBoundary>
            </div>
          </div>
        </div>
      </AppShell>
    </div>
  );

  if (isSetupRoute) {
    return isAuthenticated && user?.role !== 'SUPER_ADMIN' ? <Navigate to="/dashboard" replace /> : <SetupWizard />;
  }

  // Only public builds expose the marketing page; private builds open at sign-in.
  if (isLandingRoute && !isAuthenticated) {
    return LANDING_PUBLIC_MODE ? <LandingPage /> : <LoginRoute />;
  }

  // Public docs — no auth required
  if (isDocsRoute) {
    return (
      <ErrorBoundary>
        <Routes>
          <Route path="/docs" element={<DocsPage />} />
          <Route path="/docs/:slug" element={<DocsPage />} />
        </Routes>
      </ErrorBoundary>
    );
  }

  // Portal launch — public exchange route, no auth required
  if (isPortalLaunchRoute) {
    return (
      <ErrorBoundary>
        <Routes>
          <Route path="/portal/launch" element={<PortalLaunchRoute />} />
        </Routes>
      </ErrorBoundary>
    );
  }

  if (isLoginRoute) {
    if (isAuthenticated && location.pathname !== '/login/sso') return <Navigate to="/dashboard" replace />;
    return location.pathname === '/login/sso' ? <LoginSsoRoute /> : <LoginRoute />;
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return (
    <OrgContextGuard>
      {canSkipTenant ? (
        renderShell()
      ) : error ? (
        <TenantErrorState
          error={error}
          orgId={orgId}
          userOrgId={user?.orgId}
          canBrowseOrgs={isSuperAdmin || isAdmin}
          onRetry={retryTenant}
          onOpenOrgDirectory={() => clearOrgId('/admin/orgs')}
          onGoToOwnOrg={() => user?.orgId && setManualOrgId(user.orgId, '/dashboard')}
          onSignOut={handleLogout}
        />
      ) : isLoading || !tenant ? (
        <TenantLoadingState
          variant="loading"
          title="Preparing your workspace"
          description="Loading tenant context"
          onRetry={retryTenant}
        />
      ) : (
        renderShell()
      )}
    </OrgContextGuard>
  );
};
