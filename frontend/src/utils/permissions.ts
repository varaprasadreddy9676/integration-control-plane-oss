/**
 * Feature-Based Permissions - Frontend
 *
 * Simple permission system matching backend
 * Just check: Can this role access this feature with this operation?
 */

// ==========================================
// FEATURES (must match backend)
// ==========================================

export const FEATURES = {
  DASHBOARD: 'dashboard',
  INTEGRATIONS: 'integrations',
  LOGS: 'logs',
  EVENTS: 'events',
  EXECUTION_LOGS: 'execution_logs',
  DLQ: 'dlq',
  SCHEDULED_JOBS: 'scheduled_jobs',
  LOOKUP_TABLES: 'lookup_tables',
  TEMPLATES: 'templates',
  USERS: 'users',
  ANALYTICS: 'analytics',
  SETTINGS: 'settings',
  SYSTEM_HEALTH: 'system_health',
  AUDIT_LOGS: 'audit_logs',
  API_KEYS: 'api_keys',
  ALERTS: 'alerts',
  DAILY_REPORTS: 'daily_reports',
  EVENT_SOURCE: 'event_source',
  EVENT_CATALOGUE: 'event_catalogue'
} as const;

export type Feature = typeof FEATURES[keyof typeof FEATURES];

// ==========================================
// OPERATIONS (must match backend)
// ==========================================

export const OPERATIONS = {
  READ: 'read',
  WRITE: 'write',
  DELETE: 'delete',
  EXECUTE: 'execute',
  CONFIGURE: 'configure',
  EXPORT: 'export'
} as const;

export type Operation = typeof OPERATIONS[keyof typeof OPERATIONS];

// ==========================================
// ROLE FEATURES (must match backend)
// ==========================================

type RoleFeatures = {
  [feature: string]: Operation[];
};

const ROLE_FEATURES: Record<string, RoleFeatures> = {
  SUPER_ADMIN: {
    [FEATURES.EVENT_SOURCE]: ['read', 'write', 'delete', 'configure'],
    [FEATURES.EVENT_CATALOGUE]: ['read', 'write', 'delete'],
    [FEATURES.DASHBOARD]: ['read', 'export'],
    [FEATURES.INTEGRATIONS]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.LOGS]: ['read', 'export', 'delete'],
    [FEATURES.EVENTS]: ['read', 'write', 'delete'],
    [FEATURES.EXECUTION_LOGS]: ['read', 'export'],
    [FEATURES.DLQ]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.SCHEDULED_JOBS]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.LOOKUP_TABLES]: ['read', 'write', 'delete', 'export'],
    [FEATURES.TEMPLATES]: ['read', 'write', 'delete'],
    [FEATURES.USERS]: ['read', 'write', 'delete'],
    [FEATURES.ANALYTICS]: ['read', 'export'],
    [FEATURES.SETTINGS]: ['read', 'write', 'configure'],
    [FEATURES.SYSTEM_HEALTH]: ['read'],
    [FEATURES.AUDIT_LOGS]: ['read', 'export'],
    [FEATURES.API_KEYS]: ['read', 'write', 'delete'],
    [FEATURES.ALERTS]: ['read', 'write', 'configure'],
    [FEATURES.DAILY_REPORTS]: ['read', 'write', 'configure']
  },

  ADMIN: {
    [FEATURES.EVENT_SOURCE]: ['read', 'write', 'delete', 'configure'],
    [FEATURES.EVENT_CATALOGUE]: ['read', 'write', 'delete'],
    [FEATURES.DASHBOARD]: ['read', 'export'],
    [FEATURES.INTEGRATIONS]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.LOGS]: ['read', 'export', 'delete'],
    [FEATURES.EVENTS]: ['read', 'write', 'delete'],
    [FEATURES.EXECUTION_LOGS]: ['read', 'export'],
    [FEATURES.DLQ]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.SCHEDULED_JOBS]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.LOOKUP_TABLES]: ['read', 'write', 'delete', 'export'],
    [FEATURES.TEMPLATES]: ['read', 'write', 'delete'],
    [FEATURES.USERS]: ['read', 'write', 'delete'],
    [FEATURES.ANALYTICS]: ['read', 'export'],
    [FEATURES.SETTINGS]: ['read', 'write'],
    [FEATURES.SYSTEM_HEALTH]: ['read'],
    [FEATURES.AUDIT_LOGS]: ['read', 'export'],
    [FEATURES.API_KEYS]: ['read', 'write', 'delete'],
    [FEATURES.ALERTS]: ['read', 'write', 'configure'],
    [FEATURES.DAILY_REPORTS]: ['read', 'write', 'configure']
  },

  ORG_ADMIN: {
    [FEATURES.EVENT_SOURCE]: ['read', 'write', 'delete', 'configure'],
    [FEATURES.EVENT_CATALOGUE]: ['read', 'write', 'delete'],
    [FEATURES.DASHBOARD]: ['read', 'export'],
    [FEATURES.INTEGRATIONS]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.LOGS]: ['read', 'export', 'delete'],
    [FEATURES.EVENTS]: ['read', 'write'],
    [FEATURES.EXECUTION_LOGS]: ['read', 'export'],
    [FEATURES.DLQ]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.SCHEDULED_JOBS]: ['read', 'write', 'delete', 'execute'],
    [FEATURES.LOOKUP_TABLES]: ['read', 'write', 'delete', 'export'],
    [FEATURES.TEMPLATES]: ['read', 'write', 'delete'],
    [FEATURES.USERS]: ['read', 'write', 'delete'],
    [FEATURES.ANALYTICS]: ['read', 'export'],
    [FEATURES.SETTINGS]: ['read'],
    [FEATURES.SYSTEM_HEALTH]: ['read'],
    [FEATURES.API_KEYS]: ['read', 'write', 'delete'],
    [FEATURES.ALERTS]: ['read', 'write', 'configure'],
    [FEATURES.DAILY_REPORTS]: ['read', 'write', 'configure']
  },

  INTEGRATION_EDITOR: {
    [FEATURES.EVENT_CATALOGUE]: ['read'],
    [FEATURES.DASHBOARD]: ['read'],
    [FEATURES.INTEGRATIONS]: ['read', 'write', 'execute'],
    [FEATURES.LOGS]: ['read', 'export'],
    [FEATURES.EVENTS]: ['read'],
    [FEATURES.EXECUTION_LOGS]: ['read'],
    [FEATURES.DLQ]: ['read', 'execute'],
    [FEATURES.SCHEDULED_JOBS]: ['read', 'write', 'execute'],
    [FEATURES.LOOKUP_TABLES]: ['read', 'write', 'export'],
    [FEATURES.TEMPLATES]: ['read', 'write'],
    [FEATURES.ANALYTICS]: ['read'],
    [FEATURES.SYSTEM_HEALTH]: ['read'],
    [FEATURES.ALERTS]: ['read']
  },

  VIEWER: {
    [FEATURES.EVENT_CATALOGUE]: ['read'],
    [FEATURES.DASHBOARD]: ['read'],
    [FEATURES.INTEGRATIONS]: ['read'],
    [FEATURES.LOGS]: ['read'],
    [FEATURES.EVENTS]: ['read'],
    [FEATURES.EXECUTION_LOGS]: ['read'],
    [FEATURES.DLQ]: ['read'],
    [FEATURES.SCHEDULED_JOBS]: ['read'],
    [FEATURES.LOOKUP_TABLES]: ['read'],
    [FEATURES.TEMPLATES]: ['read'],
    [FEATURES.ANALYTICS]: ['read'],
    [FEATURES.SYSTEM_HEALTH]: ['read']
  },

  ORG_USER: {
    [FEATURES.DASHBOARD]: ['read'],
    [FEATURES.INTEGRATIONS]: ['read'],
    [FEATURES.LOGS]: ['read'],
    [FEATURES.ANALYTICS]: ['read'],
    [FEATURES.SYSTEM_HEALTH]: ['read']
  }
};

// ==========================================
// PERMISSION CHECKER
// ==========================================

/**
 * Check if a role has access to a feature with specific operation
 */
export function hasFeatureAccess(
  role: string | undefined,
  feature: Feature,
  operation: Operation
): boolean {
  if (!role) return false;

  // SUPER_ADMIN always has access
  if (role === 'SUPER_ADMIN') return true;

  const roleFeatures = ROLE_FEATURES[role];
  if (!roleFeatures) return false;

  const featureOps = roleFeatures[feature];
  if (!featureOps) return false;

  return featureOps.includes(operation);
}

type Access = [Feature, Operation];

// What each page of the menu reads, as the server checks it. Pages that are not listed have no check of their own.
const PAGE_ACCESS: Record<string, Access> = {
  '/integrations': [FEATURES.INTEGRATIONS, 'read'],
  '/flow-builder': [FEATURES.INTEGRATIONS, 'read'],
  '/bulk': [FEATURES.INTEGRATIONS, 'write'],
  '/settings/providers': [FEATURES.INTEGRATIONS, 'read'],
  '/logs': [FEATURES.LOGS, 'read'],
  '/events': [FEATURES.EVENTS, 'read'],
  '/events/catalog': [FEATURES.EVENT_CATALOGUE, 'read'],
  '/templates': [FEATURES.TEMPLATES, 'read'],
  '/lookups': [FEATURES.LOOKUP_TABLES, 'read'],
  '/scheduled': [FEATURES.SCHEDULED_JOBS, 'read'],
  '/scheduled-jobs': [FEATURES.SCHEDULED_JOBS, 'read'],
  '/dlq': [FEATURES.DLQ, 'read'],
  '/alert-center': [FEATURES.ALERTS, 'write'],
  '/settings/event-source': [FEATURES.EVENT_SOURCE, 'read'],
  // Credentials have no feature of their own here; the server lets the same roles read both.
  '/settings/sender-profiles': [FEATURES.TEMPLATES, 'read'],
};

// Creating a record at `<page>/new` needs more than reading the list.
const CREATE_ACCESS: Record<string, Access> = {
  '/integrations/new': [FEATURES.INTEGRATIONS, 'write'],
  '/inbound-integrations/new': [FEATURES.INTEGRATIONS, 'write'],
  '/flow-builder/new': [FEATURES.INTEGRATIONS, 'write'],
  '/scheduled-jobs/new': [FEATURES.SCHEDULED_JOBS, 'write'],
  '/templates/new': [FEATURES.TEMPLATES, 'write'],
  '/lookups/new': [FEATURES.LOOKUP_TABLES, 'write'],
};

// The server answers these only for administrators.
const ORG_ADMIN_PAGES = ['/admin/audit-logs', '/admin/user-activity', '/admin/api-keys'];

/** Whether a role may use a console address. For menus and links, so they offer only what the server allows. */
export function canOpenPage(role: string | undefined, path: string): boolean {
  const page = path.split('?')[0];
  const access = CREATE_ACCESS[page] ?? PAGE_ACCESS[page];
  return !access || hasFeatureAccess(role, ...access);
}

/** Whether a role may read what an open address shows: detail pages follow the list they belong to. */
export function canReadAddress(role: string | undefined, path: string): boolean {
  if (ORG_ADMIN_PAGES.some((page) => path.startsWith(page))) return ['SUPER_ADMIN', 'ADMIN', 'ORG_ADMIN'].includes(role ?? '');
  if (path in CREATE_ACCESS || path in PAGE_ACCESS) return canOpenPage(role, path);
  const parent = Object.keys(PAGE_ACCESS).filter((page) => path.startsWith(`${page}/`)).sort((a, b) => b.length - a.length)[0];
  return !parent || canOpenPage(role, parent);
}

/**
 * Check if role is global (can access all organizations)
 */
export function isGlobalRole(role: string | undefined): boolean {
  return role === 'SUPER_ADMIN';
}

/**
 * Get all features for a role
 */
export function getRoleFeatures(role: string | undefined): RoleFeatures {
  if (!role) return {};
  return ROLE_FEATURES[role] || {};
}

/**
 * Only global admin roles (or users with explicit system:config permission)
 * can call GET /config/ui and /config/ui/entity without triggering 403.
 */
/**
 * Whether deliveries come without what was sent and answered. The server leaves it out for the same people
 * (hide-delivery-bodies.js); the public demo holds only made-up data, so its visitors do see it.
 */
export function bodiesHiddenFor(user?: { role?: string; isPortalSession?: boolean; isDemo?: boolean } | null): boolean {
  return Boolean(user && (user.isPortalSession || user.role === 'VIEWER') && user.isDemo !== true);
}

export function canReadUiConfig(
  user?: { role?: string; permissions?: string[]; isPortalSession?: boolean } | null
): boolean {
  if (!user || user.isPortalSession) return false;
  if (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') return true;
  return Array.isArray(user.permissions) && user.permissions.includes('system:config');
}
