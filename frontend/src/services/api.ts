import type {
  AlertCenterLog,
  DashboardSummary,
  DeliveryFollowUpConfig,
  DeliveryLog,
  FollowUpHttpCall,
  FollowUpStatus,
  ScheduledIntegration,
  TenantInfo,
  IntegrationConfig,
  EventAuditRecord,
  SubjectExtraction,
  LifecycleRule,
  ConditionConfig,
} from '../mocks/types';
import { getAuthToken, clearAuthStorage } from '../utils/auth-storage';
import { resolveApiBase } from '../utils/api-base';
import { newOperationKey, type ReplayResponse } from '../features/logs/utils/replayOutcome';
import type { ReplayEligibility } from '../features/logs/utils/replayEligibility';
import { isRealtimeConnected, subscribeRealtimeEvents } from './realtime-events';

const _resolveApiBaseUrl = (): string => {
  const hostname = typeof window !== 'undefined' ? window.location.hostname : '';
  if (hostname.startsWith('validation.') && import.meta.env.VITE_API_BASE_URL_val) {
    return resolveApiBase(import.meta.env.VITE_API_BASE_URL_val as string);
  }
  return resolveApiBase(import.meta.env.VITE_API_BASE_URL as string);
};
const API_BASE_URL = _resolveApiBaseUrl();
const SERVICE_BASE_URL = API_BASE_URL.replace(/\/api\/v\d+\/?$/, '');

export const createRealtimeTicket = async (): Promise<{ ticket: string; expiresInMs: number }> =>
  // The caller has its own reconnect delay, so a refusal is reported straight away.
  request<{ ticket: string; expiresInMs: number }>('/realtime/ticket', { method: 'POST', retries: 0 });

export const getRealtimeStreamUrl = (ticket: string, lastEventId?: string): string => {
  const params = new URLSearchParams({ ticket });
  if (lastEventId) params.set('lastEventId', lastEventId);
  return `${API_BASE_URL}/realtime/stream?${params.toString()}`;
};

// The console authenticates with the signed-in session only. It never sends a
// gateway API key: anything compiled into the bundle is public.

const buildAuthHeaders = (extra: HeadersInit = {}) => {
  const authToken = getAuthToken();
  return {
    'Content-Type': 'application/json',
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    ...extra,
  } as HeadersInit;
};

const buildAuthHeadersNoContentType = (extra: HeadersInit = {}) => {
  const authToken = getAuthToken();
  return {
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    ...extra,
  } as HeadersInit;
};

// Store the current orgId for automatic inclusion in all API requests
let currentOrgId: number | null = null;

// Guard against concurrent portal token refresh attempts
let portalRefreshPromise: Promise<boolean> | null = null;

// Error types for better error handling
export class APIError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public code?: string,
    public details?: any
  ) {
    super(message);
    this.name = 'APIError';
  }
}

export class NetworkError extends Error {
  constructor(
    message: string,
    public originalError?: any
  ) {
    super(message);
    this.name = 'NetworkError';
  }
}

export class TimeoutError extends Error {
  constructor(message: string = 'Request timeout') {
    super(message);
    this.name = 'TimeoutError';
  }
}

/**
 * Set the orgId to be automatically included in all API requests.
 * This should be called by the TenantProvider when extracting the value from the URL.
 */
export const setCurrentOrgId = (orgId: number | null) => {
  currentOrgId = orgId;
};

/**
 * Get the current orgId
 */
export const getCurrentOrgId = (): number | null => currentOrgId;

export interface SearchRecord {
  kind: 'integration' | 'job' | 'delivery' | 'event';
  id: string;
  title: string;
  subtitle: string;
  link: string;
}

export interface RecordSearchResponse {
  orgId: number;
  results: SearchRecord[];
  limited: boolean;
  restricted?: { reason: 'IDENTIFIER_NOT_SEARCHABLE'; message: string };
}

// The GET variant requires a URL query. Keep private input in the POST body only.
export const searchRecords = (orgId: number, term: string) =>
  request<RecordSearchResponse>(`/search?orgId=${orgId}`, {
    method: 'POST',
    body: JSON.stringify({ q: term }),
    cache: 'no-store',
    retries: 0,
  });

export interface DeliveryHealthSummary {
  scope: 'delivery';
  informational: true;
  orgId: number;
  status: string;
  metrics?: { delivery?: { total24h?: number; successRate24h?: number; failedCount24h?: number } };
  alerts?: Array<{ severity: string; message: string }>;
}

export const getDeliveryHealthSummary = async (orgId: number): Promise<DeliveryHealthSummary> => {
  const url = new URL(`${SERVICE_BASE_URL}/health/delivery`);
  url.searchParams.set('orgId', String(orgId));
  const response = await fetchWithTimeout(url.toString(), { headers: buildAuthHeaders() });
  const payload = await safeParseResponse(response);
  if (!response.ok) throw new APIError(payload?.error || 'Could not load delivery health', response.status, payload?.code, payload?.details);
  return payload as DeliveryHealthSummary;
};

/** Public process readiness endpoint. A 503 is a valid health result, so keep its body. */
export const getGatewayHealth = async (includeDetails = false): Promise<Record<string, any>> => {
  const healthPath = `${API_BASE_URL}/health${includeDetails ? '/details' : ''}`;
  const response = await fetchWithTimeout(healthPath, { headers: buildAuthHeaders() }, 60_000);
  const payload = await safeParseResponse(response);
  if (!response.ok && response.status !== 503) {
    throw new APIError(payload?.error || 'Could not load system health', response.status, payload?.code, payload?.details);
  }
  if (!payload || typeof payload !== 'object') throw new APIError('System health response was empty', response.status);
  return payload;
};

const withExplicitOrgId = (path: string, orgId?: string | number | null): string => {
  if (orgId === undefined || orgId === null || String(orgId).trim() === '') return path;
  const separator = path.includes('?') ? '&' : '?';
  return `${path}${separator}orgId=${encodeURIComponent(String(orgId))}`;
};

/**
 * Configuration for retry logic
 */
interface RetryConfig {
  maxRetries: number;
  retryDelay: number;
  retryableStatuses: number[];
  backoffMultiplier: number;
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxRetries: 3,
  retryDelay: 1000, // 1 second
  retryableStatuses: [408, 429, 500, 502, 503, 504], // Timeout, rate limit, server errors
  backoffMultiplier: 2, // Exponential backoff
};

/**
 * Sleep for specified milliseconds
 */
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Check if error is retryable
 */
const SAFE_TO_REPEAT = new Set(['GET', 'HEAD', 'OPTIONS']);

export const isRetryable = (error: any, statusCode?: number, method = 'GET'): boolean => {
  // A request the server refused before doing anything (rate limited) is safe to repeat for any method.
  if (statusCode === 429) return true;
  // Creating, saving, testing or deleting must not be repeated on a server error or a dropped
  // connection: the first attempt may already have done it.
  if (!SAFE_TO_REPEAT.has(String(method).toUpperCase())) return false;

  // Network errors are retryable
  if (error instanceof NetworkError) {
    return true;
  }

  // Timeout errors are retryable
  if (error instanceof TimeoutError) {
    return true;
  }

  // Check status codes
  if (statusCode && DEFAULT_RETRY_CONFIG.retryableStatuses.includes(statusCode)) {
    return true;
  }

  return false;
};

/**
 * Fetch with timeout support
 */
const fetchWithTimeout = async (
  url: string,
  options: RequestInit = {},
  timeoutMs: number = 30000
): Promise<Response> => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    clearTimeout(timeoutId);
    return response;
  } catch (error: any) {
    clearTimeout(timeoutId);
    if (error.name === 'AbortError') {
      throw new TimeoutError(`Request timeout after ${timeoutMs}ms`);
    }
    throw error;
  }
};

/**
 * Safely parse a fetch response, handling non-JSON responses gracefully
 */
async function safeParseResponse(response: Response): Promise<any> {
  const contentType = response.headers.get('content-type');
  const text = await response.text();
  let data;

  if (text && contentType?.includes('application/json')) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  } else {
    data = text;
  }

  if (typeof data === 'string' && text.trim().startsWith('<')) {
    throw new Error(`Server returned an invalid response (${response.status}). The service might be unavailable.`);
  }

  return data;
}

/**
 * Attempt to refresh a portal access token using the stored refresh token.
 * Returns true if refresh succeeded and new tokens have been stored.
 * Deduplicates concurrent refresh attempts.
 */
async function attemptPortalRefresh(refreshToken: string): Promise<boolean> {
  if (portalRefreshPromise) return portalRefreshPromise;

  portalRefreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/auth/portal/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) return false;
      const data = await safeParseResponse(res);
      localStorage.setItem('integration_gateway_token', data.accessToken);
      localStorage.setItem('portal_refresh_token', data.refreshToken);
      window.dispatchEvent(new Event('auth-storage'));
      return true;
    } catch {
      return false;
    } finally {
      portalRefreshPromise = null;
    }
  })();

  return portalRefreshPromise;
}

/**
 * Make HTTP request with retry logic and enhanced error handling
 */
interface RequestOptions extends RequestInit {
  /**
   * Set on deletes: the id of the record this call removes (its table row key).
   * After success the app-wide removal effect plays on that row before callers
   * refresh, so every delete looks the same. Leave unset when the record stays
   * listed (revoke, deactivate, clear).
   */
  removes?: string | number | Array<string | number>;
  /** Retries after the first attempt (default 3). Lower it where someone is waiting on a blocking screen. */
  retries?: number;
}

/** Ids actually removed: a bulk delete can partly fail, and failed rows stay. */
function removedIds(removes: RequestOptions['removes'], response: any): string[] {
  if (removes === undefined) return [];
  if (!Array.isArray(removes)) return [String(removes)];
  const failed = new Set<string>(
    [
      ...(Array.isArray(response?.failedIds) ? response.failedIds : []),
      ...(Array.isArray(response?.data?.failed) ? response.data.failed.map((f: any) => f?.dlqId) : []),
    ].map(String)
  );
  return removes.map(String).filter((id) => !failed.has(id));
}

type RemovalEffect = (recordId: string) => Promise<void>;
let removalEffect: RemovalEffect | null = null;

/** Registered once at startup (main.tsx); kept here so this module has no DOM code. */
export const setRemovalEffect = (effect: RemovalEffect | null): void => {
  removalEffect = effect;
};

async function request<T>(path: string, requestOptions: RequestOptions = {}): Promise<T> {
  const { removes, retries, ...options } = requestOptions;
  const maxRetries = retries ?? DEFAULT_RETRY_CONFIG.maxRetries;
  // Build the URL with orgId automatically appended if available
  let url = `${API_BASE_URL}${path}`;

  const shouldAppendOrgId =
    currentOrgId &&
    currentOrgId > 0 &&
    !path.startsWith('/admin') &&
    // Don't append if the caller already supplied orgId in the path/query
    !/[?&]orgId=/.test(path);

  if (shouldAppendOrgId) {
    const separator = url.includes('?') ? '&' : '?';
    url = `${url}${separator}orgId=${currentOrgId}`;
  }

  const headers = buildAuthHeaders(options.headers || {});

  let lastError: Error | null = null;

  // Retry loop with exponential backoff
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetchWithTimeout(url, { ...options, headers });

      // Parse response
      let data: any;
      const contentType = response.headers.get('content-type');
      const text = await response.text();

      if (text && contentType?.includes('application/json')) {
        try {
          data = JSON.parse(text);
        } catch (e) {
          // If JSON parsing fails, use text as-is
          data = text;
        }
      } else {
        data = text;
      }

      // Handle non-OK responses
      if (!response.ok) {
        const errorBody = data as any;

        // Extract error message with better fallbacks
        const message =
          errorBody?.error ||
          errorBody?.message ||
          (errorBody?.errors && Array.isArray(errorBody.errors) ? errorBody.errors.join(', ') : null) ||
          `Request failed with status ${response.status}`;

        const error = new APIError(message, response.status, errorBody?.code, errorBody);

        // Check if we should retry
        if (attempt < maxRetries && isRetryable(error, response.status, options.method)) {
          const delay = DEFAULT_RETRY_CONFIG.retryDelay * Math.pow(DEFAULT_RETRY_CONFIG.backoffMultiplier, attempt);
          console.warn(
            `API request failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms...`,
            {
              url,
              status: response.status,
              error: message,
            }
          );
          await sleep(delay);
          continue;
        }

        // Only 401 means the session is over. A 403 is "signed in, but not
        // allowed this" (a permission, or another org) and must not sign out.
        if (response.status === 401) {
          // For portal sessions, attempt token refresh before clearing auth
          const portalRefreshToken = localStorage.getItem('portal_refresh_token');
          if (portalRefreshToken) {
            const refreshed = await attemptPortalRefresh(portalRefreshToken);
            if (refreshed) {
              // Retry original request with new token
              const retryHeaders = buildAuthHeaders(options.headers || {});
              const retryResponse = await fetchWithTimeout(url, { ...options, headers: retryHeaders });
              const retryText = await retryResponse.text();
              let retryData: any;
              const retryContentType = retryResponse.headers.get('content-type');
              if (retryText && retryContentType?.includes('application/json')) {
                try {
                  retryData = JSON.parse(retryText);
                } catch {
                  retryData = retryText;
                }
              } else {
                retryData = retryText;
              }
              if (retryResponse.ok) return retryData as T;
            }
            clearAuthStorage();
            console.error('Portal session expired and refresh failed');
          } else {
            clearAuthStorage();
            console.error('Authentication error:', message);
          }
        }

        throw error;
      }

      if (removalEffect) {
        const effect = removalEffect;
        await Promise.all(removedIds(removes, data).map((id) => effect(id).catch(() => undefined)));
      }
      return data as T;
    } catch (error: any) {
      lastError = error;

      // If it's already an APIError, just rethrow
      if (error instanceof APIError || error instanceof TimeoutError) {
        if (attempt < maxRetries && isRetryable(error, undefined, options.method)) {
          const delay = DEFAULT_RETRY_CONFIG.retryDelay * Math.pow(DEFAULT_RETRY_CONFIG.backoffMultiplier, attempt);
          console.warn(
            `Request failed (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms...`,
            {
              url,
              error: error.message,
            }
          );
          await sleep(delay);
          continue;
        }
        throw error;
      }

      // Network errors (fetch failures)
      if (error instanceof TypeError || error.message.includes('fetch') || error.message.includes('network')) {
        const networkError = new NetworkError('Network error - please check your internet connection', error);

        if (attempt < maxRetries) {
          const delay = DEFAULT_RETRY_CONFIG.retryDelay * Math.pow(DEFAULT_RETRY_CONFIG.backoffMultiplier, attempt);
          console.warn(
            `Network error (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms...`,
            {
              url,
              error: error.message,
            }
          );
          await sleep(delay);
          continue;
        }

        throw networkError;
      }

      // Unknown errors
      if (attempt < maxRetries) {
        const delay = DEFAULT_RETRY_CONFIG.retryDelay * Math.pow(DEFAULT_RETRY_CONFIG.backoffMultiplier, attempt);
        console.warn(
          `Unexpected error (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${delay}ms...`,
          {
            url,
            error: error.message,
          }
        );
        await sleep(delay);
        continue;
      }

      throw error;
    }
  }

  // If we exhausted all retries, throw the last error
  throw lastError || new Error('Request failed after all retries');
}

export const getPasswordEmailsEnabled = async (): Promise<boolean> => {
  const response = await request<{ enabled?: boolean }>('/auth/password-emails', {
    retries: 0,
  });
  return response?.enabled === true;
};

export const requestForgotPassword = async (email: string): Promise<{ message: string }> =>
  request<{ message: string }>('/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email }),
    retries: 0,
  });

export const setPasswordWithToken = async (
  token: string,
  password: string
): Promise<{ message: string }> =>
  request<{ message: string }>('/auth/set-password', {
    method: 'POST',
    body: JSON.stringify({ token, password }),
    retries: 0,
  });

// ── Two-step sign-in (MFA / TOTP) ────────────────────────────────────────────

export interface MfaStatus {
  enabled: boolean;
  required: boolean;
  backupCodesLeft: number;
  available: boolean;
}

export interface MfaSetupResponse {
  secret: string;
  otpauthUrl: string;
}

export interface MfaAuthUser {
  id: string;
  email: string;
  role: string;
  orgId?: number | null;
  isActive?: boolean;
  isDemo?: boolean;
}

export interface MfaLoginSuccess {
  accessToken: string;
  user: MfaAuthUser;
  impersonatedBy?: string | null;
}

export interface MfaEnableResponse {
  backupCodes: string[];
  accessToken?: string;
  user?: MfaAuthUser;
}

/**
 * Calls an MFA endpoint without retries, console logging, or clearing stored
 * auth on 401 (a wrong/expired MFA code must not wipe session state or log secrets).
 */
async function mfaRequest<T>(
  path: string,
  options: { method?: string; body?: unknown; includeAuth?: boolean } = {}
): Promise<T> {
  const { method = 'GET', body, includeAuth = false } = options;
  const authToken = includeAuth ? getAuthToken() : null;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
  };
  const response = await fetchWithTimeout(`${API_BASE_URL}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store',
  });
  const data = await safeParseResponse(response);
  if (!response.ok) {
    const errorBody = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
    const message =
      (typeof errorBody?.error === 'string' && errorBody.error) ||
      (typeof errorBody?.message === 'string' && errorBody.message) ||
      `Request failed with status ${response.status}`;
    throw new APIError(
      message,
      response.status,
      typeof errorBody?.code === 'string' ? errorBody.code : undefined,
      errorBody
    );
  }
  return data as T;
}

export const verifyMfaLogin = (mfaToken: string, code: string): Promise<MfaLoginSuccess> =>
  mfaRequest<MfaLoginSuccess>('/auth/mfa/verify', {
    method: 'POST',
    body: { mfaToken, code },
    includeAuth: false,
  });

export const getMfaStatus = (): Promise<MfaStatus> =>
  mfaRequest<MfaStatus>('/auth/mfa', {
    method: 'GET',
    includeAuth: true,
  });

/** Don't use two-step sign-in for this account; signs in. */
export const skipMfaSetup = (mfaToken: string): Promise<MfaLoginSuccess> =>
  mfaRequest<MfaLoginSuccess>('/auth/mfa/skip', { method: 'POST', body: { mfaToken }, includeAuth: false });

export const startMfaSetup = (mfaToken?: string): Promise<MfaSetupResponse> =>
  mfaRequest<MfaSetupResponse>('/auth/mfa/setup', {
    method: 'POST',
    body: mfaToken ? { mfaToken } : {},
    includeAuth: !mfaToken,
  });

export const enableMfa = (code: string, mfaToken?: string): Promise<MfaEnableResponse> =>
  mfaRequest<MfaEnableResponse>('/auth/mfa/enable', {
    method: 'POST',
    body: mfaToken ? { code, mfaToken } : { code },
    includeAuth: !mfaToken,
  });

export const disableMfa = (password: string, code: string): Promise<{ ok: true }> =>
  mfaRequest<{ ok: true }>('/auth/mfa/disable', {
    method: 'POST',
    body: { password, code },
    includeAuth: true,
  });

export const regenerateMfaBackupCodes = (code: string): Promise<{ backupCodes: string[] }> =>
  mfaRequest<{ backupCodes: string[] }>('/auth/mfa/backup-codes', {
    method: 'POST',
    body: { code },
    includeAuth: true,
  });

export const createPortalSession = async (data: {
  orgId: number;
  role?: 'VIEWER' | 'INTEGRATION_EDITOR';
  expiresInHours?: number;
}): Promise<{
  accessToken: string;
  portalUrl: string;
  expiresIn: string;
  session: { orgId: number; role: string };
}> =>
  request('/auth/portal-session', {
    method: 'POST',
    body: JSON.stringify(data),
  });

// ── Portal Access Profiles (new scoped system) ────────────────────────────────

export interface PortalAccessProfile {
  id: string;
  orgId: number;
  name: string;
  role: 'VIEWER' | 'INTEGRATION_EDITOR';
  allowedIntegrationIds: string[];
  allowedTags: string[];
  allowedViews: Array<'dashboard' | 'logs' | 'system_status' | string>;
  allowedOrigins: string[];
  isActive: boolean;
  tokenVersion: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  lastUsedAt: string | null;
}

export interface CreatePortalProfileInput {
  orgId: number;
  name: string;
  role?: 'VIEWER' | 'INTEGRATION_EDITOR';
  allowedIntegrationIds?: string[];
  allowedTags?: string[];
  allowedViews?: Array<'dashboard' | 'logs' | 'system_status' | string>;
  allowedOrigins?: string[];
  isActive?: boolean;
}

export const listPortalProfiles = async (orgId: number): Promise<PortalAccessProfile[]> => {
  const res = await request<{ profiles: PortalAccessProfile[] }>(`/portal-profiles?orgId=${orgId}`);
  return res.profiles;
};

export const createPortalProfile = async (
  input: CreatePortalProfileInput
): Promise<{ profile: PortalAccessProfile; linkSecret: string; launchUrl: string }> =>
  request('/portal-profiles', { method: 'POST', body: JSON.stringify(input) });

export const updatePortalProfile = async (
  id: string,
  updates: Partial<
    Pick<
      PortalAccessProfile,
      'name' | 'role' | 'allowedIntegrationIds' | 'allowedTags' | 'allowedViews' | 'allowedOrigins' | 'isActive'
    >
  >
): Promise<{ profile: PortalAccessProfile }> =>
  request(`/portal-profiles/${id}`, { method: 'PATCH', body: JSON.stringify(updates) });

export const rotatePortalProfileLink = async (
  id: string
): Promise<{ profile: PortalAccessProfile; linkSecret: string; launchUrl: string; message: string }> =>
  request(`/portal-profiles/${id}/rotate-link`, { method: 'POST' });

export const revokePortalProfileSessions = async (
  id: string
): Promise<{ profile: PortalAccessProfile; message: string }> =>
  request(`/portal-profiles/${id}/revoke-sessions`, { method: 'POST' });

export const deletePortalProfile = async (id: string): Promise<{ message: string }> =>
  request(`/portal-profiles/${id}`, { method: 'DELETE', removes: id });

export const exchangePortalLaunchCredential = async (
  pid: string,
  secret: string
): Promise<{
  accessToken: string;
  refreshToken: string;
  expiresIn: string;
  profile: {
    id: string;
    orgId: number;
    role: string;
    allowedIntegrationIds: string[];
    allowedTags: string[];
    allowedViews: Array<'dashboard' | 'logs' | 'system_status' | string>;
  };
}> =>
  request('/auth/portal/launch', {
    method: 'POST',
    body: JSON.stringify({ pid, secret }),
  });

export const refreshPortalToken = async (
  refreshToken: string
): Promise<{ accessToken: string; refreshToken: string; expiresIn: string }> =>
  request('/auth/portal/refresh', {
    method: 'POST',
    body: JSON.stringify({ refreshToken }),
  });

export const serializeIntegrationInput = (input: IntegrationConfig) => ({
  name: input.name,
  eventType: input.eventType,
  targetUrl: input.targetUrl,
  httpMethod: input.httpMethod,
  scope: input.scope,
  excludedOrgUnits: input.excludedOrgUnits,
  outgoingAuthType: input.outgoingAuthType,
  outgoingAuthConfig: input.outgoingAuthConfig,
  isActive: input.isActive,
  timeoutMs: input.timeoutMs,
  retryCount: input.retryCount,
  retryDelaySeconds: input.retryDelaySeconds,
  transformationMode: input.transformationMode,
  transformation: input.transformation,
  responseTransformation: input.responseTransformation,
  customHeaders: input.customHeaders,
  requestPolicy: input.requestPolicy,
  deliveryMode: input.deliveryMode,
  schedulingConfig: input.schedulingConfig,
  rateLimits: input.rateLimits,
  provider: input.provider,
  resourceType: input.resourceType,
  subjectExtraction: input.subjectExtraction,
  lifecycleRules: input.lifecycleRules,
  conditionConfig: input.conditionConfig,
  actions: input.actions, // Support multi-action integrations
  lookups: input.lookups, // Support lookup configurations
  // What happens around a delivery: left out, edits to them would be dropped here. Untouched stays undefined
  // (not sent), and steps sent back unchanged are not counted as a change by the server.
  preDeliveryChecks: input.preDeliveryChecks,
  deliveryFollowUp: input.deliveryFollowUp,
  stages: input.stages,
  send: input.send,
  stagesPaused: input.stagesPaused,
  actionDelayMs: input.actionDelayMs,
});

// One quick retry only: this call holds the whole console on a loading screen.
export const getTenantInfo = async (): Promise<TenantInfo> => request('/tenant', { retries: 1 });

export const getDashboardSummary = async (): Promise<DashboardSummary> => request('/dashboard');

export const sendDashboardEmail = async (data: {
  recipients: string[];
  days: number;
}): Promise<{
  success: boolean;
  message: string;
  recipients: string[];
  messageId: string;
}> =>
  request('/dashboard/send-email', {
    method: 'POST',
    body: JSON.stringify(data),
  });

export const getIntegrations = async (orgId?: string | number | null): Promise<IntegrationConfig[]> =>
  request(withExplicitOrgId('/outbound-integrations', orgId));

export interface GalleryExample {
  id: string;
  order: number;
  title: string;
  goal: string;
  audience: string;
  tags: string[];
  sampleEvent: { event_type: string; payload: Record<string, unknown> };
  integration: Record<string, unknown>;
  expectedOutcome: string;
  whatToLookAt: string[];
}

export interface InstalledGalleryExample {
  integration: { id: string; name: string; eventType: string; direction: string; isActive: boolean };
  existing: boolean;
}

export interface GalleryExampleRun {
  logId: string | null;
  status: string;
  traceUrl: string | null;
}

export const getGalleryExamples = (): Promise<{ examples: GalleryExample[] }> => request('/examples');

export const installGalleryExample = (id: string): Promise<InstalledGalleryExample> =>
  request(`/examples/${encodeURIComponent(id)}/install`, { method: 'POST', body: JSON.stringify({}) });

export const runGalleryExample = (id: string, integrationId: string, replayLogId?: string): Promise<GalleryExampleRun> =>
  request(`/examples/${encodeURIComponent(id)}/run`, { method: 'POST', body: JSON.stringify({ integrationId, ...(replayLogId ? { replayLogId } : {}) }) });

export const getIntegrationById = async (id: string): Promise<IntegrationConfig | undefined> =>
  request(`/outbound-integrations/${id}`);

/** Super admin only; the server audits every call. Returns unmasked credentials. */
export const getIntegrationCredentials = async (id: string): Promise<IntegrationConfig> =>
  request(`/outbound-integrations/${id}/credentials`);

export const createIntegration = async (payload: IntegrationConfig): Promise<IntegrationConfig> =>
  request('/outbound-integrations', {
    method: 'POST',
    body: JSON.stringify(serializeIntegrationInput(payload)),
  });

export const updateIntegration = async (id: string, payload: IntegrationConfig): Promise<IntegrationConfig> =>
  request(`/outbound-integrations/${id}`, {
    method: 'PUT',
    body: JSON.stringify(serializeIntegrationInput(payload)),
  });

/**
 * Narrow state changes (issue #33): each changes one thing and carries the version the person was
 * looking at, so a stale screen cannot overwrite newer changes. They never send the whole record.
 */
export interface HeldPreviewResponse {
  integrationId: string;
  holding: boolean;
  waiting: number;
  cap: number;
  ttlHours: number;
  nearCap: boolean;
  full: boolean;
  byEventType: { eventType: string; count: number }[];
}

const postState = <T>(id: string, action: string, body: Record<string, unknown>): Promise<T> =>
  request(`/outbound-integrations/${id}/${action}`, { method: 'POST', body: JSON.stringify(body) });

export const holdIntegration = (id: string, expectedUpdatedAt?: string) => postState<{ held: true; waiting: number }>(id, 'hold', { expectedUpdatedAt });
export const disableIntegration = (id: string, expectedUpdatedAt?: string) => postState<{ isActive: false; heldWaiting: number }>(id, 'disable', { expectedUpdatedAt });
export const enableIntegration = (id: string, expectedUpdatedAt?: string) => postState<{ isActive: true }>(id, 'enable', { expectedUpdatedAt });
/** Send held now: starts a background release at a controlled rate. */
export const sendHeldNow = (id: string, expectedUpdatedAt?: string, ratePerSecond = 5) =>
  postState<{ total: number }>(id, 'resume', { expectedUpdatedAt, ratePerSecond });
export const getHeldPreview = (id: string): Promise<HeldPreviewResponse> => request(`/outbound-integrations/${id}/held`);
export const cancelHeld = (id: string, expectedCount: number) => postState<{ cancelled: number }>(id, 'held/cancel', { expectedCount });

export interface ActionsToStepsPreview {
  integrationId: string;
  integrationName: string;
  optIn: boolean;
  defaultRemainsActions: true;
  actionCount: number;
  stepCount: number;
  diff: { before: Array<Record<string, unknown>>; after: Array<Record<string, unknown>> };
}

export const getActionsToStepsPreview = (id: string): Promise<ActionsToStepsPreview> =>
  request(`/outbound-integrations/${encodeURIComponent(id)}/actions-to-steps/preview`);

export const setActionsToStepsOptIn = (id: string, enabled: boolean): Promise<{ integrationId: string; useStepsForActions: boolean }> =>
  request(`/outbound-integrations/${encodeURIComponent(id)}/actions-to-steps/opt-in`, {
    method: 'PUT',
    body: JSON.stringify({ enabled }),
  });

export interface RecoveryJob {
  _id: string;
  status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'CANCELLED';
  total: number;
  done: number;
  failed: number;
  skipped: number;
  createdAt: string;
}

export const previewBulkRecovery = (payload: { orgId: number; logIds: string[]; status: 'FAILED' | 'MISSING'; reason: string }) =>
  request<{ data: { candidates: number } }>('/ops/recover', { method: 'POST', body: JSON.stringify({ ...payload, dryRun: true }) });

export const startBulkRecovery = (payload: { orgId: number; logIds: string[]; status: 'FAILED' | 'MISSING'; reason: string; ratePerSecond?: number }) =>
  request<{ data: RecoveryJob & { jobId: string } }>('/ops/recover', { method: 'POST', body: JSON.stringify({ ...payload, dryRun: false }) });

export const getBulkRecoveryJob = (jobId: string) => request<{ data: RecoveryJob }>(`/ops/recover/${encodeURIComponent(jobId)}`);

export const cancelBulkRecoveryJob = (jobId: string) => request<{ data: RecoveryJob }>(`/ops/recover/${encodeURIComponent(jobId)}/cancel`, { method: 'POST', body: JSON.stringify({}) });

export const deleteIntegration = async (id: string): Promise<void> =>
  request(`/outbound-integrations/${id}`, { method: 'DELETE', removes: id });

export const duplicateIntegration = async (id: string): Promise<IntegrationConfig> =>
  request(`/outbound-integrations/${id}/duplicate`, { method: 'POST' });

export const testIntegration = async (id: string, payload?: unknown) =>
  request(`/outbound-integrations/${id}/test`, {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  });

/** Sends one test delivery with unsaved settings; nothing is stored (no integration, log or audit entry). */
export const testDraftIntegration = async (integration: Record<string, unknown>, payload: unknown) =>
  request('/outbound-integrations/test-draft', {
    method: 'POST',
    body: JSON.stringify({ integration, payload }),
  });

export const createOutboundIntegrationRaw = async (payload: any): Promise<any> =>
  request('/outbound-integrations', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const updateOutboundIntegrationRaw = async (id: string, payload: any): Promise<any> =>
  request(`/outbound-integrations/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });

export const testOutboundSchedule = async (
  id: string,
  payload: { script: string; deliveryMode: string; eventType?: string; payload?: any }
) =>
  request(`/outbound-integrations/${id}/test-schedule`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export interface SubjectPreviewResult {
  subject: {
    subjectType?: string | null;
    action?: string | null;
    eventType?: string | null;
    data?: Record<string, unknown> | null;
    warnings?: string[];
  } | null;
  extractedKeys: string[];
  warnings: string[];
}

export interface CancellationPreviewResult {
  subject: SubjectPreviewResult['subject'];
  wouldCancel: Array<{
    id: string;
    integrationName?: string | null;
    scheduledFor?: string;
    status?: string;
    matchedOn?: string;
  }>;
  matchedOn: string[];
  warnings: string[];
}

export interface ConditionPreviewResult {
  subject: SubjectPreviewResult['subject'];
  action?: string | null;
  wouldAffect: Array<{
    id: string;
    integrationName?: string | null;
    status?: string;
    createdAt?: string;
    matchedOn?: string;
    eventType?: string;
  }>;
  matchedOn: string[];
  warnings: string[];
}

export const previewSubjectExtraction = async (payload: {
  eventType?: string;
  resourceType?: string | null;
  subjectExtraction?: SubjectExtraction | null;
  samplePayload?: unknown;
}): Promise<SubjectPreviewResult> =>
  request('/outbound-integrations/preview-subject', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const previewLifecycleCancellation = async (payload: {
  integrationId?: string;
  eventType: string;
  resourceType?: string | null;
  subjectExtraction?: SubjectExtraction | null;
  lifecycleRules?: LifecycleRule[];
  samplePayload?: unknown;
}): Promise<CancellationPreviewResult> =>
  request('/outbound-integrations/preview-cancellation', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const previewConditionRelease = async (payload: {
  integrationId?: string;
  eventType: string;
  resourceType?: string | null;
  subjectExtraction?: SubjectExtraction | null;
  conditionConfig?: ConditionConfig | null;
  samplePayload?: unknown;
}): Promise<ConditionPreviewResult> =>
  request('/outbound-integrations/preview-condition', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export interface SchedulingTestResult {
  success: boolean;
  deliveryMode: 'DELAYED' | 'RECURRING';
  result: {
    timestamp?: number;
    scheduledFor?: string;
    delayFromNow?: string;
    isPastDue?: boolean;
    firstOccurrence?: number;
    firstOccurrenceDate?: string;
    intervalMs?: number;
    intervalHuman?: string;
    maxOccurrences?: number;
    endDate?: number;
    endDateFormatted?: string;
    totalDuration?: string;
    sampleOccurrences?: Array<{
      occurrence: number;
      scheduledFor: string;
    }>;
  };
  executionTimeMs: number;
}

export const testSchedulingScript = async (
  id: string,
  options?: {
    script?: string;
    deliveryMode?: 'DELAYED' | 'RECURRING';
    eventType?: string;
    payload?: unknown;
  }
): Promise<SchedulingTestResult> =>
  request(`/outbound-integrations/${id}/test-schedule`, {
    method: 'POST',
    body: JSON.stringify(options || {}),
  });

// Integration signing API functions
export const rotateIntegrationSecret = async (
  id: string
): Promise<{ message: string; newSecret: string; signingSecrets: string[] }> =>
  request(`/outbound-integrations/${id}/signing/rotate`, {
    method: 'POST',
  });

export const removeIntegrationSecret = async (
  id: string,
  secret: string
): Promise<{ message: string; signingSecrets: string[] }> =>
  request(`/outbound-integrations/${id}/signing/remove`, {
    method: 'POST',
    body: JSON.stringify({ secret }),
  });

// Inbound Integration API functions
export const getInboundIntegrations = async (orgId?: string | number | null): Promise<any[]> =>
  request(withExplicitOrgId('/inbound-integrations', orgId));

export const getInboundIntegration = async (id: string): Promise<any> => request(`/inbound-integrations/${id}`);

// ─── Integration history (outbound, inbound and scheduled) ───────────────────

export interface IntegrationRevisionSummary {
  revision: number;
  source: 'BASELINE' | 'CREATED' | 'UPDATED' | 'RESTORED';
  restoredFrom: number | null;
  changedBy: { id: string | null; email: string | null } | null;
  changedFields: string[];
  createdAt: string;
  configUpdatedAt?: string;
}

export interface IntegrationRevisionChange {
  path: string;
  kind: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
  secret?: boolean;
}

export interface IntegrationRevisionDiff {
  from: number;
  to: number | 'current';
  changes: IntegrationRevisionChange[];
  fromSnapshot: Record<string, unknown>;
  toSnapshot: Record<string, unknown>;
}

export const getIntegrationRevisions = async (
  integrationId: string
): Promise<{ integration: { id: string; name: string; direction: string }; revisions: IntegrationRevisionSummary[] }> =>
  request(`/integration-history/${encodeURIComponent(integrationId)}/revisions`);

export const getIntegrationRevisionDiff = async (
  integrationId: string,
  revision: number,
  against: number | 'current' = 'current'
): Promise<IntegrationRevisionDiff> =>
  request(
    `/integration-history/${encodeURIComponent(integrationId)}/revisions/${revision}/diff?against=${encodeURIComponent(String(against))}`
  );

export interface ShadowDifference {
  kind: 'status' | 'added' | 'removed' | 'runs' | 'outcome';
  stepId?: string;
  name?: string;
  current: string | number | null;
  candidate: string | number | null;
}

export interface ShadowCompare {
  comparableHooks: string[];
  current: { outcome: string; status: string | null; durationMs: number; steps: Array<Record<string, unknown>> };
  candidate: { outcome: string; status: string | null; durationMs: number; steps: Array<Record<string, unknown>> };
  differences: ShadowDifference[];
  same: boolean;
}

/** Run a saved revision and the live configuration on the same sample event (stubbed HTTP). */
export const compareIntegrationRevision = async (
  integrationId: string,
  revision: number,
  sample?: Record<string, unknown>
): Promise<ShadowCompare> =>
  request(`/integration-history/${encodeURIComponent(integrationId)}/revisions/${revision}/shadow`, {
    method: 'POST',
    body: JSON.stringify({ sample: sample || {} }),
  });

export const restoreIntegrationRevision = async (
  integrationId: string,
  revision: number,
  options?: { expectedRevision?: number; expectedUpdatedAt?: string }
): Promise<{ restoredFrom: number; revision: number | null }> =>
  request(`/integration-history/${encodeURIComponent(integrationId)}/revisions/${revision}/restore`, {
    method: 'POST',
    ...(options ? { body: JSON.stringify(options) } : {}),
  });

export interface IntegrationRestoreReview {
  integrationId: string;
  revision: number;
  liveRevision: number;
  liveUpdatedAt?: string | null;
  changes: IntegrationRevisionChange[];
  affectedDestinations: Array<{ id: string | null; name: string; targetUrl?: string | null }>;
  destinationChanges: Array<{ id: string | null; name: string; kind: string; changedFields?: string[] }>;
  warnings: string[];
  hasActiveDraft: boolean;
}

export const getIntegrationRestoreReview = async (
  integrationId: string,
  revision: number
): Promise<IntegrationRestoreReview> =>
  request(`/integration-history/${encodeURIComponent(integrationId)}/revisions/${revision}/restore-review`);

// ─── Server-owned integration drafts (issue #32) ─────────────────────────────

export type DraftResourceKind = 'outbound' | 'inbound' | 'scheduled';

const draftBasePath = (kind: DraftResourceKind, integrationId: string): string => {
  const id = encodeURIComponent(integrationId);
  if (kind === 'inbound') return `/inbound-integrations/${id}/draft`;
  if (kind === 'scheduled') return `/scheduled-jobs/${id}/draft`;
  return `/outbound-integrations/${id}/draft`;
};

export interface IntegrationDraftCheck {
  kind: 'simulation' | 'live';
  status: 'passed' | 'failed';
  fingerprint: string;
  checkedAt: string;
  checkedBy?: { id: string | null; email: string | null } | null;
  summary: string;
  errors: Array<{ path: string; message: string; code?: string }>;
}

export interface IntegrationDraft {
  id: string;
  integrationId: string;
  baseRevision: number;
  baseUpdatedAt: string | null;
  staleBase: boolean;
  version: number;
  author: { id: string | null; email: string | null } | null;
  lastSavedBy: { id: string | null; email: string | null } | null;
  lastSavedAt: string | null;
  patch: Record<string, unknown>;
  clearedPaths: string[];
  clearedSecrets: string[];
  replacedSecrets: string[];
  envVarStates?: Array<{ key: string; state: 'unset' | 'stored' | 'replaced' | 'removed' }>;
  changedFields: string[];
  changeKind: 'none' | 'label_only' | 'behaviour';
  requiresSimulation: boolean;
  fingerprint: string | null;
  checkStatus: 'passed' | 'failed' | 'stale' | 'untested' | 'not_required';
  lastCheck: IntegrationDraftCheck | null;
}

export interface IntegrationDraftState {
  integrationId: string;
  liveRevision: number;
  liveUpdatedAt: string | null;
  draft: IntegrationDraft | null;
}

export interface IntegrationDraftThreeWayField {
  path: string;
  base: unknown;
  live: unknown;
  draft: unknown;
  conflict: boolean;
  secret?: boolean;
}

export interface IntegrationDraftPublishConflict {
  conflict: true;
  code: 'PUBLISH_CONFLICT' | 'DRAFT_CONFLICT' | 'BASE_REVISION_CHANGED';
  error: string;
  baseRevision?: number;
  liveRevision?: number;
  liveUpdatedAt?: string | null;
  currentDraft?: IntegrationDraft | null;
  threeWay?: {
    baseRevision: number;
    liveRevision: number;
    hasConflicts: boolean;
    fields: IntegrationDraftThreeWayField[];
  };
}

export interface IntegrationDraftReview {
  integrationId: string;
  liveRevision: number;
  liveUpdatedAt: string | null;
  draft: IntegrationDraft | null;
  changedFields: string[];
  changes: IntegrationRevisionChange[];
  changeKind: 'none' | 'label_only' | 'behaviour';
  requiresSimulation: boolean;
  affectedDestinations: Array<{ id: string | null; name: string; targetUrl?: string | null }>;
  destinationChanges: Array<{ id: string | null; name: string; kind: string; reordered?: boolean; changedFields?: string[] }>;
  pendingWork: {
    stageJobs: {
      stages: Array<{ stageId: string; name: string; change: string; keepOldVersion: number; paused: number; resumed: number; cancelled: number }>;
      totals: { keepOldVersion: number; paused: number; resumed: number; cancelled: number };
    };
    queuedDeliveries: number;
    note: string;
  };
  permissions: { ok: boolean; missing: string[] };
  validation: { valid: boolean; errors: Array<{ path: string; message: string; code?: string }> };
  checks: {
    status: IntegrationDraft['checkStatus'];
    fingerprint: string | null;
    requiresSimulation: boolean;
    lastCheck: IntegrationDraftCheck | null;
  };
  conflict: {
    staleBase: boolean;
    baseRevision: number;
    liveRevision: number;
    threeWay: { hasConflicts: boolean; fields: IntegrationDraftThreeWayField[] };
  } | null;
  canPublish: boolean;
  blockingReasons: string[];
}

export interface IntegrationDraftSimulateResponse {
  passed: boolean;
  status: 'passed' | 'failed';
  fingerprint: string;
  check: IntegrationDraftCheck;
  declaration: {
    kind: 'simulation' | 'live';
    target: string | null;
    stepsRun: string[];
    stubbed: string[];
    omitted: string[];
    networkEffects: 'none' | 'live_partner' | 'audit_trail';
    destinations?: { tested: number; total: number };
  };
  validation?: { valid: boolean; errors: Array<{ path: string; message: string }> };
  shadowComparison?: ShadowCompare | null;
  nextRuns?: string[];
}

export const getIntegrationDraft = async (
  integrationId: string,
  kind: DraftResourceKind = 'outbound'
): Promise<IntegrationDraftState> => request(draftBasePath(kind, integrationId));

export const saveIntegrationDraft = async (
  integrationId: string,
  payload: {
    changes: Record<string, unknown>;
    clearedSecrets?: string[];
    clearedPaths?: string[];
    revertedSecrets?: string[];
    keepReplacedSecrets?: string[];
    envVarChanges?: Array<{ key: string; action: 'replace' | 'remove' | 'keep'; value?: string }>;
    replacePatch?: boolean;
    expectedDraftVersion?: number;
    expectedBaseRevision?: number;
    expectedBaseUpdatedAt?: string | null;
  },
  kind: DraftResourceKind = 'outbound'
): Promise<{ conflict: false; draft: IntegrationDraft } | IntegrationDraftPublishConflict> => {
  try {
    return await request(draftBasePath(kind, integrationId), {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (err instanceof APIError && err.statusCode === 409 && err.details) {
      return err.details as IntegrationDraftPublishConflict;
    }
    throw err;
  }
};

export const discardIntegrationDraft = async (
  integrationId: string,
  expectedDraftVersion?: number,
  kind: DraftResourceKind = 'outbound'
): Promise<{ discarded: boolean }> => {
  const qs = expectedDraftVersion !== undefined ? `?expectedDraftVersion=${expectedDraftVersion}` : '';
  return request(`${draftBasePath(kind, integrationId)}${qs}`, { method: 'DELETE' });
};

export const simulateIntegrationDraft = async (
  integrationId: string,
  sample?: Record<string, unknown>,
  kind: DraftResourceKind = 'outbound'
): Promise<IntegrationDraftSimulateResponse> =>
  request(`${draftBasePath(kind, integrationId)}/simulate`, {
    method: 'POST',
    body: JSON.stringify({ sample: sample || {} }),
  });

export const getIntegrationDraftReview = async (
  integrationId: string,
  kind: DraftResourceKind = 'outbound'
): Promise<IntegrationDraftReview> => request(`${draftBasePath(kind, integrationId)}/review`);

export const publishIntegrationDraft = async (
  integrationId: string,
  payload: { expectedRevision?: number; expectedUpdatedAt?: string | null; expectedDraftVersion?: number },
  kind: DraftResourceKind = 'outbound'
): Promise<{ conflict: false; published: true; revision: number; integration: any } | IntegrationDraftPublishConflict> => {
  try {
    return await request(`${draftBasePath(kind, integrationId)}/publish`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (err instanceof APIError && err.statusCode === 409 && err.details) {
      return err.details as IntegrationDraftPublishConflict;
    }
    throw err;
  }
};

export const rebaseIntegrationDraft = async (
  integrationId: string,
  expectedDraftVersion?: number,
  kind: DraftResourceKind = 'outbound'
): Promise<{ conflict: false; droppedSensitivePaths: string[]; draft: IntegrationDraft } | IntegrationDraftPublishConflict> =>
  request(`${draftBasePath(kind, integrationId)}/rebase`, {
    method: 'POST',
    body: JSON.stringify({ expectedDraftVersion }),
  });

export const validateScheduledJob = async (
  jobId: string,
  changes?: Record<string, unknown>
): Promise<{ valid: boolean; errors: Array<{ path: string; message: string }>; declaration?: any }> =>
  request(`/scheduled-jobs/${encodeURIComponent(jobId)}/validate`, {
    method: 'POST',
    body: JSON.stringify({ changes: changes || {} }),
  });

/** Super admin only; the server audits every call. Returns unmasked credentials. */
export const getInboundIntegrationCredentials = async (id: string): Promise<any> =>
  request(`/inbound-integrations/${id}/credentials`);

export const createInboundIntegration = async (payload: any): Promise<any> =>
  request('/inbound-integrations', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const updateInboundIntegration = async (id: string, payload: any): Promise<any> =>
  request(`/inbound-integrations/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });

export const deleteInboundIntegration = async (id: string): Promise<void> =>
  request(`/inbound-integrations/${id}`, { method: 'DELETE', removes: id });

export const testInboundIntegration = async (id: string, payload?: unknown) =>
  request(`/inbound-integrations/${id}/test`, {
    method: 'POST',
    body: JSON.stringify(payload || {}),
  });

export interface SenderProfile {
  id: string;
  orgId: number;
  key: string;
  name: string;
  fromEmail: string;
  aliases?: string[];
  channel: 'EMAIL';
  provider: string;
  providerConfig: Record<string, any>;
  isDefault: boolean;
  isActive: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export const listSenderProfiles = async (): Promise<SenderProfile[]> => {
  const response = await request<{ items: SenderProfile[] }>('/sender-profiles');
  return response.items || [];
};

export const createSenderProfile = async (payload: Partial<SenderProfile>): Promise<SenderProfile> => {
  const response = await request<{ item: SenderProfile }>('/sender-profiles', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return response.item;
};

export const updateSenderProfile = async (id: string, payload: Partial<SenderProfile>): Promise<SenderProfile> => {
  const response = await request<{ item: SenderProfile }>(`/sender-profiles/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return response.item;
};

export const deleteSenderProfile = async (id: string): Promise<void> =>
  request(`/sender-profiles/${id}`, { method: 'DELETE', removes: id });

// ── Providers ─────────────────────────────────────────────────────────────────

export interface Provider {
  id: string;
  orgId: number;
  name: string;
  slug: string;
  description: string;
  isActive: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  createdBy: string | null;
}

export const listProviders = async (activeOnly = false): Promise<Provider[]> => {
  const query = activeOnly ? '?active=true' : '';
  const response = await request<{ items: Provider[] }>(`/providers${query}`);
  return response.items || [];
};

export const createProvider = async (payload: { name: string; description?: string }): Promise<Provider> => {
  const response = await request<{ item: Provider }>('/providers', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return response.item;
};

export const updateProvider = async (
  id: string,
  payload: { name?: string; description?: string; isActive?: boolean }
): Promise<Provider> => {
  const response = await request<{ item: Provider }>(`/providers/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return response.item;
};

export const deleteProvider = async (id: string): Promise<void> => request(`/providers/${id}`, { method: 'DELETE', removes: id });

// ─────────────────────────────────────────────────────────────────────────────

export const getAllIntegrations = async (orgId?: string | number | null): Promise<any[]> => {
  const [inbound, outbound] = await Promise.all([getInboundIntegrations(orgId), getIntegrations(orgId)]);
  return [...inbound, ...outbound];
};

export const testInboundRuntime = async (integration: { type: string; httpMethod?: string }): Promise<any> => {
  const method = (integration.httpMethod || 'POST').toUpperCase();
  const path = `/integrations/${encodeURIComponent(integration.type)}`;
  if (method === 'GET') {
    return request(path, { method: 'GET' });
  }
  return request(path, {
    method: 'POST',
    body: JSON.stringify({}),
  });
};

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
  summary?: {
    total: number;
    failed: number;
    skipped: number;
    pending: number;
    success: number;
    refreshedAt?: string;
  };
  /** What the server counted: `messages`, `destination_deliveries` or `attempts` (issue #20). */
  unit?: CountUnit;
  /** The filters the server actually applied. */
  appliedFilters?: Record<string, unknown>;
  asOf?: string;
  /** True when the server could not count the total; `pagination.total` is then not a count. */
  totalUnknown?: boolean;
}

export type CountUnit = 'messages' | 'destination_deliveries' | 'attempts';

/** The three counts the server gives for one filtered set of deliveries. */
export interface UnitCounts {
  messages: number;
  destinationDeliveries: number;
  attempts: number;
}

/** What a finished export reports: the rows the server wrote, or null when it did not say. */
export interface ExportResult {
  written: number | null;
}

export const getLogs = async (filters?: {
  status?: string;
  integrationId?: string;
  provider?: string;
  search?: string;
  eventType?: string;
  direction?: string;
  triggerType?: string;
  errorCategory?: string;
  clientIp?: string;
  hour?: string;
  dayOfWeek?: string;
  timezoneOffset?: string;
  dateRange?: [string, string] | null;
  page?: number;
  limit?: number;
  groupBy?: 'message' | 'log';
}): Promise<PaginatedResponse<DeliveryLog>> => {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.integrationId) params.set('integrationId', filters.integrationId);
  if (filters?.provider) params.set('provider', filters.provider);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.eventType) params.set('eventType', filters.eventType);
  if (filters?.direction) params.set('direction', filters.direction);
  if (filters?.triggerType) params.set('triggerType', filters.triggerType);
  if (filters?.errorCategory) params.set('errorCategory', filters.errorCategory);
  if (filters?.clientIp) params.set('clientIp', filters.clientIp);
  if (filters?.hour) params.set('hour', filters.hour);
  if (filters?.dayOfWeek) params.set('dayOfWeek', filters.dayOfWeek);
  if (filters?.timezoneOffset) params.set('timezoneOffset', filters.timezoneOffset);
  if (filters?.dateRange && filters.dateRange[0] && filters.dateRange[1]) {
    params.set('startDate', filters.dateRange[0]);
    params.set('endDate', filters.dateRange[1]);
  }
  if (filters?.page) params.set('page', String(filters.page));
  if (filters?.limit) params.set('limit', String(filters.limit));
  if (filters?.groupBy) params.set('groupBy', filters.groupBy);
  const query = params.toString();
  return request(`/logs${query ? `?${query}` : ''}`);
};

export const getAlertCenterLogs = async (filters?: {
  status?: string;
  channel?: string;
  type?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
  limit?: number;
}): Promise<AlertCenterLog[]> => {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.channel) params.set('channel', filters.channel);
  if (filters?.type) params.set('type', filters.type);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.startDate) params.set('startDate', filters.startDate);
  if (filters?.endDate) params.set('endDate', filters.endDate);
  if (filters?.limit) params.set('limit', String(filters.limit));
  const query = params.toString();
  const response = await request<{ logs: AlertCenterLog[] }>(`/alert-center${query ? `?${query}` : ''}`);
  return response.logs || [];
};

export const exportAlertCenterLogsToJson = async (
  filters?: {
    status?: string;
    channel?: string;
    type?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
  },
  options?: LogExportOptions
): Promise<void> => {
  const params = new URLSearchParams();
  // Always use the server job path so export behavior does not change with row count.
  params.set('async', 'true');
  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) params.set('orgId', String(orgId));
  if (filters?.status) params.set('status', filters.status);
  if (filters?.channel) params.set('channel', filters.channel);
  if (filters?.type) params.set('type', filters.type);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.startDate) params.set('startDate', filters.startDate);
  if (filters?.endDate) params.set('endDate', filters.endDate);
  if (filters?.limit) params.set('limit', String(filters.limit));
  const query = params.toString();
  const url = `${API_BASE_URL}/alert-center/export/json${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  await handleLogExportResponse(response, `alert-center-${new Date().toISOString().split('T')[0]}.json`, options);
};

export const exportAlertCenterLogsToCsv = async (
  filters?: {
    status?: string;
    channel?: string;
    type?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
  },
  options?: LogExportOptions
): Promise<void> => {
  const params = new URLSearchParams();
  // Always use the server job path so export behavior does not change with row count.
  params.set('async', 'true');
  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) params.set('orgId', String(orgId));
  if (filters?.status) params.set('status', filters.status);
  if (filters?.channel) params.set('channel', filters.channel);
  if (filters?.type) params.set('type', filters.type);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.startDate) params.set('startDate', filters.startDate);
  if (filters?.endDate) params.set('endDate', filters.endDate);
  if (filters?.limit) params.set('limit', String(filters.limit));
  const query = params.toString();
  const url = `${API_BASE_URL}/alert-center/export/csv${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  await handleLogExportResponse(response, `alert-center-${new Date().toISOString().split('T')[0]}.csv`, options);
};

export const getAlertCenterStatus = async (): Promise<{
  enabled: boolean;
  intervalMinutes: number;
  lookbackMinutes: number;
  minFailures: number;
  maxItems: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastRunLog: {
    status: string;
    createdAt: string | null;
    totalFailures: number | null;
    recipients: string[];
    errorMessage: string | null;
  } | null;
}> => request('/alert-center/status');

export interface AlertCenterTrendPoint {
  at: string;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
}

export interface AlertCenterStatsSummary {
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  trend?: AlertCenterTrendPoint[];
}

export const getAlertCenterStatsSummary = async (filters?: {
  channel?: string;
  type?: string;
  search?: string;
  startDate?: string;
  endDate?: string;
}): Promise<AlertCenterStatsSummary> => {
  const params = new URLSearchParams();
  if (filters?.channel) params.set('channel', filters.channel);
  if (filters?.type) params.set('type', filters.type);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.startDate) params.set('startDate', filters.startDate);
  if (filters?.endDate) params.set('endDate', filters.endDate);
  const query = params.toString();
  return request(`/alert-center/stats/summary${query ? `?${query}` : ''}`);
};

export const getLogById = async (id: string): Promise<DeliveryLog | undefined> => request(`/logs/${id}`);

export const getLogStatsSummary = async (filters?: {
  integrationId?: string;
  provider?: string;
  search?: string;
  eventType?: string;
  direction?: string;
  triggerType?: string;
  errorCategory?: string;
  clientIp?: string;
  hour?: string;
  dayOfWeek?: string;
  timezoneOffset?: string;
  dateRange?: [string, string] | null;
  groupBy?: string;
}): Promise<{
  total: number;
  failed: number;
  skipped: number;
  pending: number;
  success: number;
  refreshedAt?: string;
  unit?: CountUnit;
  counts?: UnitCounts;
  asOf?: string;
  trend?: Array<{ at: string; total: number; success: number; failed: number; skipped: number; pending: number }>;
}> => {
  const params = new URLSearchParams();
  if (filters?.integrationId) params.set('integrationId', filters.integrationId);
  if (filters?.provider) params.set('provider', filters.provider);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.eventType) params.set('eventType', filters.eventType);
  if (filters?.direction) params.set('direction', filters.direction);
  if (filters?.triggerType) params.set('triggerType', filters.triggerType);
  if (filters?.errorCategory) params.set('errorCategory', filters.errorCategory);
  if (filters?.clientIp) params.set('clientIp', filters.clientIp);
  if (filters?.hour) params.set('hour', filters.hour);
  if (filters?.dayOfWeek) params.set('dayOfWeek', filters.dayOfWeek);
  if (filters?.timezoneOffset) params.set('timezoneOffset', filters.timezoneOffset);
  if (filters?.dateRange && filters.dateRange[0] && filters.dateRange[1]) {
    params.set('startDate', filters.dateRange[0]);
    params.set('endDate', filters.dateRange[1]);
  }
  if (filters?.groupBy) params.set('groupBy', filters.groupBy);
  const query = params.toString();
  return request(`/logs/stats/summary${query ? `?${query}` : ''}`);
};

export interface DeliveryFollowUpStats {
  total: number;
  /** Sends that are being followed up (total without NOT_TRACKED). */
  tracked: number;
  /** Counts by whatever status the follow-up scripts returned. */
  byStatus: Record<string, number>;
  topErrors: Array<{ code: string | null; message: string | null; count: number }>;
}

export const getDeliveryFollowUpStats = async (filters?: {
  integrationId?: string;
  dateRange?: [string, string] | null;
}): Promise<DeliveryFollowUpStats> => {
  const params = new URLSearchParams();
  if (filters?.integrationId) params.set('integrationId', filters.integrationId);
  if (filters?.dateRange && filters.dateRange[0] && filters.dateRange[1]) {
    params.set('startDate', filters.dateRange[0]);
    params.set('endDate', filters.dateRange[1]);
  }
  const query = params.toString();
  return request(`/logs/stats/delivery-follow-up${query ? `?${query}` : ''}`);
};

export interface FollowUpPreset {
  id: string;
  label: string;
  config: DeliveryFollowUpConfig;
}

/** The follow-up a provider's integrations start with, for the URL a form was just given. */
export const getFollowUpPreset = async (targetUrl: string): Promise<FollowUpPreset | null> => {
  const res = await request<{ preset: FollowUpPreset | null }>(
    `/outbound-integrations/follow-up-preset?targetUrl=${encodeURIComponent(targetUrl)}`
  );
  return res.preset;
};

export interface FollowUpTestResult {
  outcome: 'RESULT' | 'SKIPPED' | 'ERROR';
  durationMs: number;
  result?: { status: FollowUpStatus; done?: boolean; deliveredAt?: string | null; readAt?: string | null; errorCode?: string | null; errorMessage?: string | null };
  reason?: string;
  error?: string;
  httpCalls: FollowUpHttpCall[];
}

/** Run a follow-up script against a sample send response. Stores nothing. */
export const testFollowUpScript = async (
  integrationId: string,
  body: { script: string; response: unknown; statusCode?: number }
): Promise<FollowUpTestResult> =>
  request(`/outbound-integrations/${integrationId}/test-follow-up`, {
    method: 'POST',
    body: JSON.stringify(body),
  });

export const retryLog = async (
  logId: string,
  options: {
    reason?: string;
    force?: boolean;
    payload?: unknown;
    eventType?: string;
    targetUrl?: string;
    /** Sent as the Idempotency-Key. Give one per user action; the same key never sends twice. */
    operationKey?: string;
    /** The person saw the original and the current destination and chose to send to the current one. */
    confirmChangedTarget?: boolean;
  } = {}
): Promise<ReplayResponse> => {
  const { reason = 'Manual retry from UI', force = false, payload, eventType, targetUrl } = options;
  const operationKey = options.operationKey ?? newOperationKey();
  try {
    return await request<ReplayResponse>(`/logs/${logId}/replay`, {
      method: 'POST',
      headers: { 'Idempotency-Key': operationKey },
      body: JSON.stringify({ reason, force, payload, eventType, targetUrl, confirmChangedTarget: options.confirmChangedTarget === true }),
    });
  } catch (error) {
    // A refusal is an answer (nothing was sent), not a failure of the request.
    if (error instanceof APIError && (error.details as ReplayResponse | undefined)?.state === 'refused') {
      return error.details as ReplayResponse;
    }
    throw error;
  }
};

/** May this delivery be sent again? Read only: sends nothing, writes nothing. */
/** A verdict always carries its lists, so screens never crash on a partial answer. An answer without a verdict is treated as blocked. */
const completeEligibility = (raw: Partial<ReplayEligibility> | null | undefined): ReplayEligibility =>
  ({
    ...(raw ?? {}),
    eligible: Boolean(raw?.eligible),
    verdict: raw?.verdict ?? 'blocked',
    reasons: Array.isArray(raw?.reasons) ? raw.reasons : [],
    requires: Array.isArray(raw?.requires) ? raw.requires : [],
  }) as ReplayEligibility;

export const getReplayEligibility = async (logId: string): Promise<ReplayEligibility> =>
  completeEligibility(await request(`/logs/${logId}/replay-eligibility`));

/** Read the current state of an operation receipt by operationId. Read only: never triggers a send. */
export const getOperationReceipt = async (logId: string, operationId: string): Promise<ReplayResponse> =>
  request(`/logs/${encodeURIComponent(logId)}/receipts/${encodeURIComponent(operationId)}`);

export const getDlqReplayEligibility = async (dlqId: string): Promise<ReplayEligibility> =>
  completeEligibility(await request(`/dlq/${dlqId}/replay-eligibility`));

// Bulk operations for logs
export interface SkippedRetry {
  id: string;
  verdict: 'blocked' | 'check_first';
  reasons: string[];
}
export const bulkRetryLogs = async (
  ids: string[]
): Promise<{ message: string; retriedCount: number; failedIds: string[]; skipped?: SkippedRetry[] }> =>
  request('/logs/bulk/retry', {
    method: 'POST',
    body: JSON.stringify({ ids }),
  });

export const bulkDeleteLogs = async (
  ids: string[]
): Promise<{ message: string; deletedCount: number; failedIds: string[] }> =>
  request('/logs/bulk', {
    method: 'DELETE', removes: ids,
    body: JSON.stringify({ ids }),
  });

export const getEventTypes = async (): Promise<string[]> => {
  const resp = await request<{ eventTypes: string[] }>('/outbound-integrations/event-types');
  return resp.eventTypes;
};

// ─── Alert channels (plugins) ────────────────────────────────────────────────

export interface AlertChannelField {
  key: string;
  label: string;
  type: 'text' | 'url' | 'secret' | 'list' | 'integration';
  /** For type 'integration': which integrations to offer. */
  direction?: 'INBOUND' | 'OUTBOUND';
  required: boolean;
  placeholder?: string;
  help?: string;
  pattern?: string;
  patternMessage?: string;
}

export interface AlertChannelPlugin {
  type: string;
  name: string;
  description: string;
  fields: AlertChannelField[];
}

export interface AlertChannel {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
  events: string[];
  config: Record<string, string | string[]>;
  lastResult: { ok: boolean; at: string; error?: string; alertType?: string } | null;
}

export const getAlertChannelPlugins = async (): Promise<{
  plugins: AlertChannelPlugin[];
  events: { type: string; label: string }[];
}> => request('/alert-channels/plugins');

export const listAlertChannels = async (): Promise<AlertChannel[]> =>
  (await request<{ channels: AlertChannel[] }>('/alert-channels')).channels;

export const createAlertChannel = async (channel: Partial<AlertChannel>): Promise<AlertChannel> =>
  request('/alert-channels', { method: 'POST', body: JSON.stringify(channel) });

export const updateAlertChannel = async (id: string, patch: Partial<AlertChannel>): Promise<AlertChannel> =>
  request(`/alert-channels/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(patch) });

export const deleteAlertChannel = async (id: string): Promise<void> =>
  request(`/alert-channels/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const testAlertChannel = async (id: string): Promise<{ ok: boolean; error?: string }> =>
  request(`/alert-channels/${encodeURIComponent(id)}/test`, { method: 'POST' });

// ─── Built-in templates (one-step setups) ────────────────────────────────────

export interface TemplateCatalogInput {
  key: string;
  label: string;
  type: 'eventType' | 'secret' | 'url' | 'text';
  required: boolean;
  placeholder?: string;
  help?: string;
  pattern?: string;
  patternMessage?: string;
  default?: string;
}

export interface TemplateCatalogEntry {
  id: string;
  name: string;
  description: string;
  category: string;
  direction: 'OUTBOUND' | 'INBOUND';
  docsUrl?: string;
  inputs: TemplateCatalogInput[];
}

export const getTemplateCatalog = async (): Promise<TemplateCatalogEntry[]> =>
  (await request<{ templates: TemplateCatalogEntry[] }>('/templates/catalog')).templates;

export const buildFromTemplateCatalog = async (
  templateId: string,
  inputs: Record<string, string>,
  activate: boolean
): Promise<{ templateId: string; direction: 'OUTBOUND' | 'INBOUND'; payload: any }> =>
  request(`/templates/catalog/${encodeURIComponent(templateId)}/build`, {
    method: 'POST',
    body: JSON.stringify({ inputs, activate }),
  });

export const getTemplates = async (): Promise<any[]> => {
  const response = await request<{ templates?: any[]; total?: number } | any[]>('/templates');
  if (Array.isArray(response)) {
    return response;
  }
  // Backend returns { templates, total }, extract the templates array
  return response.templates || [];
};

export const getTemplateById = async (id: string): Promise<any> => {
  const response = await request<{ template?: any } | any>(`/templates/${id}`);
  // Backend returns { template }, extract the template object
  return (response as { template?: any }).template || response;
};

export const createIntegrationFromTemplate = async (data: { templateId: string; overrides: any }): Promise<any> => {
  const response = await request<{ integration?: any; message?: string; template?: any } | any>(
    `/templates/${data.templateId}/create`,
    {
      method: 'POST',
      body: JSON.stringify(data.overrides),
    }
  );
  // Backend returns { integration, message, template }, extract the integration
  return (response as { integration?: any }).integration || response;
};

export const createTemplate = async (template: any): Promise<any> =>
  request('/templates', {
    method: 'POST',
    body: JSON.stringify(template),
  });

export const updateTemplate = async (id: string, template: any): Promise<any> =>
  request(`/templates/${id}`, {
    method: 'PUT',
    body: JSON.stringify(template),
  });

export const deleteTemplate = async (id: string): Promise<void> => request(`/templates/${id}`, { method: 'DELETE', removes: id });

// Bulk operations - Enable/Disable/Delete multiple integrations
export const bulkEnableIntegrations = async (
  ids: string[]
): Promise<{ message: string; updatedCount: number; failedIds: string[] }> =>
  request('/outbound-integrations/bulk', {
    method: 'PATCH',
    body: JSON.stringify({ action: 'enable', ids }),
  });

export const bulkDisableIntegrations = async (
  ids: string[]
): Promise<{ message: string; updatedCount: number; failedIds: string[] }> =>
  request('/outbound-integrations/bulk', {
    method: 'PATCH',
    body: JSON.stringify({ action: 'disable', ids }),
  });

export const bulkDeleteIntegrations = async (
  ids: string[]
): Promise<{ message: string; deletedCount: number; failedIds: string[] }> =>
  request('/outbound-integrations/bulk', {
    method: 'DELETE', removes: ids,
    body: JSON.stringify({ ids }),
  });

export const exportIntegrations = async (options?: {
  includeInactive?: boolean;
  includeSensitive?: boolean;
  format?: string;
  integrationIds?: string[];
}): Promise<any> => {
  const params = new URLSearchParams();
  if (options?.includeInactive) params.set('includeInactive', 'true');
  if (options?.includeSensitive) params.set('includeSensitive', 'true');
  if (options?.format) params.set('format', options.format);
  if (options?.integrationIds) params.set('integrationIds', options.integrationIds.join(','));
  const query = params.toString();
  return request(`/import-export/outbound-integrations.json${query ? `?${query}` : ''}`);
};

export const downloadIntegrationExport = async (
  options: {
    format: 'csv' | 'json';
    includeInactive?: boolean;
    integrationIds?: string[];
  },
  progressOptions?: LogExportOptions
): Promise<void> => {
  const params = new URLSearchParams();
  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) params.set('orgId', String(orgId));
  if (options.includeInactive) params.set('includeInactive', 'true');
  if (options.integrationIds?.length) params.set('integrationIds', options.integrationIds.join(','));

  const query = params.toString();
  const endpoint = options.format === 'csv' ? 'outbound-integrations.csv' : 'outbound-integrations.json';
  const response = await fetch(`${API_BASE_URL}/import-export/${endpoint}${query ? `?${query}` : ''}`, {
    headers: buildAuthHeaders(),
  });
  await handleLogExportResponse(
    response,
    `outbound-integrations-${new Date().toISOString().slice(0, 10)}.${options.format}`,
    progressOptions
  );
};

export const importIntegrations = async (data: {
  importData: any;
  options?: {
    validateFirst?: boolean;
    continueOnError?: boolean;
    updateExisting?: boolean;
    preserveIds?: boolean;
    activateImported?: boolean;
  };
}): Promise<any> =>
  request('/import-export/outbound-integrations.json', {
    method: 'POST',
    body: JSON.stringify(data),
  });

export const validateBulkImport = async (data: { importData: any }): Promise<any> =>
  request('/import-export/validate', {
    method: 'POST',
    body: JSON.stringify(data),
  });

export const getIntegrationVersions = async (
  integrationName: string,
  params?: {
    limit?: number;
    includeInactive?: boolean;
    includePrerelease?: boolean;
  }
): Promise<any[]> => {
  const query = new URLSearchParams();
  if (params?.limit) query.set('limit', params.limit.toString());
  if (params?.includeInactive) query.set('includeInactive', 'true');
  if (params?.includePrerelease) query.set('includePrerelease', 'true');
  const queryString = query.toString();
  const response = await request<any>(`/versions/integration/${integrationName}/versions${queryString ? `?${queryString}` : ''}`);
  return Array.isArray(response) ? response : Array.isArray(response?.versions) ? response.versions : [];
};

export const getIntegrationVersion = async (integrationName: string, version: string): Promise<any> =>
  request(`/versions/integration/${integrationName}/version/${version}`);

export const createIntegrationVersion = async (integrationName: string, data: any): Promise<any> =>
  request(`/versions/integration/${integrationName}/version`, {
    method: 'POST',
    body: JSON.stringify(data),
  });

export const updateIntegrationVersion = async (integrationName: string, versionId: string, data: any): Promise<any> =>
  request(`/versions/integration/${integrationName}/version/${versionId}`, {
    method: 'PUT',
    body: JSON.stringify(data),
  });

export const deleteIntegrationVersion = async (integrationName: string, versionId: string): Promise<void> =>
  request(`/versions/integration/${integrationName}/version/${versionId}`, { method: 'DELETE', removes: versionId });

export const setDefaultIntegrationVersion = async (integrationName: string, versionId: string): Promise<any> =>
  request(`/versions/integration/${integrationName}/default`, {
    method: 'PUT',
    body: JSON.stringify({ versionId }),
  });

export const activateIntegrationVersion = async (
  integrationName: string,
  versionId: string,
  options?: { activate: boolean }
): Promise<any> =>
  request(`/versions/integration/${integrationName}/version/${versionId}/status`, {
    method: 'PATCH',
    body: JSON.stringify(options || { activate: true }),
  });

export const rollbackIntegrationVersion = async (
  integrationName: string,
  versionId: string,
  data?: { reason?: string; force?: boolean }
): Promise<any> =>
  request(`/versions/integration/${integrationName}/rollback/${versionId}`, {
    method: 'POST',
    body: JSON.stringify(data || {}),
  });

export const compareIntegrationVersions = async (integrationName: string, v1: string, v2: string): Promise<any> =>
  request(`/versions/integration/${integrationName}/compare/${v1}/${v2}`);

export const getIntegrationCompatibilityMatrix = async (integrationName: string): Promise<any> =>
  request(`/versions/integration/${integrationName}/compatibility`);

// Analytics endpoints
export const acknowledgeOverviewIncident = (version: string) =>
  request<{ actor: string; at: string }>('/analytics/overview/acknowledge', {
    method: 'POST', body: JSON.stringify({ version }),
  });

export const getAnalyticsOverview = async (
  days?: number,
  direction?: string,
  triggerType?: string,
  integrationId?: string,
  options?: { startDate?: string; endDate?: string; messages?: boolean },
  provider?: string
): Promise<any> => {
  const params = new URLSearchParams();
  if (days) params.set('days', String(days));
  if (options?.startDate) params.set('startDate', options.startDate);
  if (options?.endDate) params.set('endDate', options.endDate);
  if (direction) params.set('direction', direction);
  if (triggerType) params.set('triggerType', triggerType);
  if (integrationId) params.set('integrationId', integrationId);
  if (provider) params.set('provider', provider);
  if (options?.messages) {
    params.set('includeMessages', 'true');
    // The Deliveries hour filter uses the browser's current offset. Calendar
    // days use the zone so a daylight-saving change keeps local midnight.
    const minutes = -new Date().getTimezoneOffset();
    const offset = (minutes < 0 ? '-' : '+') + String(Math.floor(Math.abs(minutes) / 60)).padStart(2, '0')
      + ':' + String(Math.abs(minutes) % 60).padStart(2, '0');
    params.set('timezone', days === 1 ? offset : Intl.DateTimeFormat().resolvedOptions().timeZone);
  }
  const query = params.toString();
  return request(`/analytics/overview${query ? `?${query}` : ''}`);
};

export const getAnalyticsTimeseries = async (
  days?: number,
  interval?: string,
  direction?: string,
  triggerType?: string,
  integrationId?: string,
  options?: { startDate?: string; endDate?: string },
  provider?: string
): Promise<any> => {
  const params = new URLSearchParams();
  if (days) params.set('days', String(days));
  if (options?.startDate) params.set('startDate', options.startDate);
  if (options?.endDate) params.set('endDate', options.endDate);
  if (interval) params.set('interval', interval);
  if (direction) params.set('direction', direction);
  if (triggerType) params.set('triggerType', triggerType);
  if (integrationId) params.set('integrationId', integrationId);
  if (provider) params.set('provider', provider);
  const query = params.toString();
  return request(`/analytics/timeseries${query ? `?${query}` : ''}`);
};

export const getAnalyticsPerformance = async (
  days?: number,
  integrationId?: string,
  direction?: string,
  triggerType?: string,
  options?: { startDate?: string; endDate?: string },
  provider?: string
): Promise<any> => {
  const params = new URLSearchParams();
  if (days) params.set('days', String(days));
  if (options?.startDate) params.set('startDate', options.startDate);
  if (options?.endDate) params.set('endDate', options.endDate);
  if (integrationId) params.set('integrationId', integrationId);
  if (direction) params.set('direction', direction);
  if (triggerType) params.set('triggerType', triggerType);
  if (provider) params.set('provider', provider);
  const query = params.toString();
  return request(`/analytics/performance${query ? `?${query}` : ''}`);
};

export const getAnalyticsErrors = async (
  days?: number,
  integrationId?: string,
  direction?: string,
  triggerType?: string,
  options?: { startDate?: string; endDate?: string },
  provider?: string
): Promise<any> => {
  const params = new URLSearchParams();
  if (days) params.set('days', String(days));
  if (options?.startDate) params.set('startDate', options.startDate);
  if (options?.endDate) params.set('endDate', options.endDate);
  if (integrationId) params.set('integrationId', integrationId);
  if (direction) params.set('direction', direction);
  if (triggerType) params.set('triggerType', triggerType);
  if (provider) params.set('provider', provider);
  const query = params.toString();
  return request(`/analytics/errors${query ? `?${query}` : ''}`);
};

// Event audit endpoints
export const getEventAudit = async (filters?: {
  status?: string;
  eventType?: string;
  source?: string;
  skipCategory?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
  limit?: number;
  page?: number;
}): Promise<{ events: EventAuditRecord[]; total: number; pages: number; page: number }> => {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.eventType) params.set('eventType', filters.eventType);
  if (filters?.source) params.set('source', filters.source);
  if (filters?.skipCategory) params.set('skipCategory', filters.skipCategory);
  if (filters?.startDate) params.set('startDate', filters.startDate);
  if (filters?.endDate) params.set('endDate', filters.endDate);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.limit) params.set('limit', String(filters.limit));
  if (filters?.page) params.set('page', String(filters.page));
  const query = params.toString();
  return request(`/events${query ? `?${query}` : ''}`);
};

export const getEventAuditById = async (eventId: string): Promise<EventAuditRecord> => request(`/events/${eventId}`);

export interface EventAuditTrendPoint {
  at: string;
  total: number;
  delivered: number;
  skipped: number;
  failed: number;
  stuck: number;
}

export interface EventAuditStats {
  totalReceived: number;
  delivered: number;
  skipped: number;
  failed: number;
  stuck: number;
  byEventType: Record<string, number>;
  trend: EventAuditTrendPoint[];
}

export const getEventAuditStats = async (params?: {
  hoursBack?: number;
  status?: string;
  source?: string;
  eventType?: string;
  skipCategory?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
}): Promise<EventAuditStats> => {
  const p = new URLSearchParams();
  if (params?.hoursBack) p.set('hoursBack', String(params.hoursBack));
  if (params?.status) p.set('status', params.status);
  if (params?.source) p.set('source', params.source);
  if (params?.eventType) p.set('eventType', params.eventType);
  if (params?.skipCategory) p.set('skipCategory', params.skipCategory);
  if (params?.startDate) p.set('startDate', params.startDate);
  if (params?.endDate) p.set('endDate', params.endDate);
  if (params?.search) p.set('search', params.search);
  const query = p.toString();
  return request(`/events/stats${query ? `?${query}` : ''}`);
};

export const getEventAuditCheckpoints = async (source?: string): Promise<any[]> => {
  const params = new URLSearchParams();
  if (source) params.set('source', source);
  const query = params.toString();
  return request(`/events/checkpoints${query ? `?${query}` : ''}`);
};

export const getEventAuditGaps = async (source: string, hoursBack: number = 24): Promise<any> =>
  request(`/events/gaps?source=${encodeURIComponent(source)}&hoursBack=${hoursBack}`);

export const exportEventAuditToCsv = async (
  filters?: {
    status?: string;
    eventType?: string;
    source?: string;
    skipCategory?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    limit?: number;
    timeoutMs?: number;
  },
  options?: LogExportOptions
): Promise<void> => {
  const params = new URLSearchParams();

  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) {
    params.set('orgId', String(orgId));
  }
  // Route exports through background jobs to keep the UI responsive.
  params.set('async', 'true');

  if (filters?.status) params.set('status', filters.status);
  if (filters?.eventType) params.set('eventType', filters.eventType);
  if (filters?.source) params.set('source', filters.source);
  if (filters?.skipCategory) params.set('skipCategory', filters.skipCategory);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.startDate) params.set('startDate', filters.startDate);
  if (filters?.endDate) params.set('endDate', filters.endDate);
  if (filters?.limit) params.set('limit', String(filters.limit));
  if (filters?.timeoutMs) params.set('timeoutMs', String(filters.timeoutMs));
  params.set('async', 'true');

  const query = params.toString();
  const url = `${API_BASE_URL}/events/export${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  await handleLogExportResponse(response, `event-audit-${new Date().toISOString().split('T')[0]}.csv`, options);
};

type LogExportFormat = 'csv' | 'json';

type LogExportFilters = {
  status?: string;
  integrationId?: string;
  provider?: string;
  search?: string;
  eventType?: string;
  dateRange?: [string, string];
  direction?: string;
  triggerType?: string;
  errorCategory?: string;
  clientIp?: string;
  hour?: string;
  dayOfWeek?: string;
  timezoneOffset?: string;
};

type LogExportJobStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
type LogExportProgressStatus = LogExportJobStatus | 'DOWNLOADING';

type LogExportJobResponse = {
  jobId: string;
  status: LogExportJobStatus;
  format: LogExportFormat;
  totalRecords: number;
  processedRecords: number;
  fileSizeBytes: number;
  fileName?: string | null;
  errorMessage?: string | null;
  statusPath?: string;
  downloadPath?: string;
};

type LogExportProgress = {
  status: LogExportProgressStatus;
  processedRecords?: number;
  totalRecords?: number;
  fileSizeBytes?: number;
};

type LogExportOptions = {
  onProgress?: (progress: LogExportProgress) => void;
};

const parseFileNameFromDisposition = (contentDisposition: string | null, fallbackName: string): string => {
  if (!contentDisposition) return fallbackName;
  const utf8Match = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const basicMatch = contentDisposition.match(/filename="?([^"]+)"?/i);
  return basicMatch?.[1] || fallbackName;
};

const downloadResponseBlob = async (response: Response, fallbackName: string): Promise<void> => {
  const blob = await response.blob();
  const contentDisposition = response.headers.get('content-disposition');
  const filename = parseFileNameFromDisposition(contentDisposition, fallbackName);
  const downloadUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(downloadUrl);
};

const appendOrgIdParam = (url: string): string => {
  const orgId = getCurrentOrgId();
  if (!orgId || orgId <= 0) return url;
  if (url.includes('orgId=')) return url;
  const separator = url.includes('?') ? '&' : '?';
  return `${url}${separator}orgId=${orgId}`;
};

const normalizeExportJobUrl = (pathOrUrl: string): string => {
  if (!pathOrUrl) return pathOrUrl;
  let fullUrl;
  if (/^https?:\/\//i.test(pathOrUrl)) {
    // Already a fully-qualified URL — use as-is
    fullUrl = pathOrUrl;
  } else if (pathOrUrl.startsWith('/api/v1/')) {
    // Backend returns absolute paths like "/api/v1/logs/export/jobs/..."
    // Using new URL('/api/v1/...', API_BASE_URL) drops the sub-path prefix because
    // leading "/" resolves relative to the origin only, not the full base URL path.
    // Instead, strip the "/api/v1/" prefix and resolve relative to API_BASE_URL
    // which already ends with "/api/v1".
    const relativePath = pathOrUrl.slice('/api/v1/'.length);
    fullUrl = `${API_BASE_URL}/${relativePath}`;
  } else {
    try {
      fullUrl = new URL(pathOrUrl, API_BASE_URL).toString();
    } catch {
      fullUrl = `${API_BASE_URL}/${pathOrUrl.replace(/^\//, '')}`;
    }
  }
  return appendOrgIdParam(fullUrl);
};

const buildLogExportParams = (filters?: LogExportFilters): URLSearchParams => {
  const params = new URLSearchParams();

  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) {
    params.set('orgId', String(orgId));
  }
  // Route exports through background jobs to keep the UI responsive.
  params.set('async', 'true');

  if (filters?.status) params.set('status', filters.status);
  if (filters?.integrationId) params.set('integrationId', filters.integrationId);
  if (filters?.provider) params.set('provider', filters.provider);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.eventType) params.set('eventType', filters.eventType);
  if (filters?.direction) params.set('direction', filters.direction);
  if (filters?.triggerType) params.set('triggerType', filters.triggerType);
  if (filters?.errorCategory) params.set('errorCategory', filters.errorCategory);
  if (filters?.clientIp) params.set('clientIp', filters.clientIp);
  if (filters?.hour) params.set('hour', filters.hour);
  if (filters?.dayOfWeek) params.set('dayOfWeek', filters.dayOfWeek);
  if (filters?.timezoneOffset) params.set('timezoneOffset', filters.timezoneOffset);
  if (filters?.dateRange) {
    params.set('startDate', filters.dateRange[0]);
    params.set('endDate', filters.dateRange[1]);
  }
  return params;
};

const buildLogExportJobUrl = (jobId: string, suffix: '' | '/download' = ''): string => {
  const params = new URLSearchParams();
  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) {
    params.set('orgId', String(orgId));
  }
  const query = params.toString();
  return `${API_BASE_URL}/logs/export/jobs/${encodeURIComponent(jobId)}${suffix}${query ? `?${query}` : ''}`;
};

const EXPORT_CHECK_MS = 3_000;

const waitForExportJobCompletion = (
  statusUrl: string,
  options?: LogExportOptions
): Promise<LogExportJobResponse> => new Promise((resolve, reject) => {
  const timeout = setTimeout(() => finish(new Error('Export job timed out')), 30 * 60 * 1000);
  let requestActive = false;
  let finished = false;
  let nextCheck: ReturnType<typeof setTimeout> | undefined;
  const finish = (error?: Error, job?: LogExportJobResponse) => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    clearTimeout(nextCheck);
    unsubscribe();
    if (error) reject(error);
    else resolve(job as LogExportJobResponse);
  };
  const readProgress = async () => {
    if (requestActive || finished) return;
    clearTimeout(nextCheck);
    requestActive = true;
    try {
      const response = await fetch(statusUrl, { headers: buildAuthHeaders() });
      if (!response.ok) throw new Error(`Export job status check failed: ${response.statusText}`);
      const job = (await safeParseResponse(response)) as LogExportJobResponse;
      options?.onProgress?.({ status: job.status, processedRecords: job.processedRecords, totalRecords: job.totalRecords, fileSizeBytes: job.fileSizeBytes });
      if (job.status === 'COMPLETED') finish(undefined, job);
      else if (job.status === 'FAILED') finish(new Error(job.errorMessage || 'Export job failed'));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    } finally {
      requestActive = false;
      checkLater();
    }
  };
  // Live updates announce each change. Without them, ask again on a timer until the file is ready.
  const checkLater = () => {
    clearTimeout(nextCheck);
    if (!finished && !isRealtimeConnected()) nextCheck = setTimeout(() => void readProgress(), EXPORT_CHECK_MS);
  };
  const unsubscribe = subscribeRealtimeEvents((event) => {
    if (!event.connected) return checkLater();
    if (event.view === 'all' || event.collection?.endsWith('_export_jobs')) void readProgress();
  });
  void readProgress();
});

const handleLogExportResponse = async (
  response: Response,
  fallbackFileName: string,
  options?: LogExportOptions
): Promise<ExportResult> => {
  if (response.status === 202) {
    const queuedJob = (await safeParseResponse(response)) as LogExportJobResponse;
    options?.onProgress?.({
      status: queuedJob.status,
      processedRecords: queuedJob.processedRecords,
      totalRecords: queuedJob.totalRecords,
      fileSizeBytes: queuedJob.fileSizeBytes,
    });
    const statusUrl = queuedJob.statusPath
      ? normalizeExportJobUrl(queuedJob.statusPath)
      : buildLogExportJobUrl(queuedJob.jobId);
    const downloadUrl = queuedJob.downloadPath
      ? normalizeExportJobUrl(queuedJob.downloadPath)
      : buildLogExportJobUrl(queuedJob.jobId, '/download');
    const completedJob = await waitForExportJobCompletion(statusUrl, options);
    options?.onProgress?.({
      status: 'DOWNLOADING',
      processedRecords: completedJob.processedRecords,
      totalRecords: completedJob.totalRecords,
      fileSizeBytes: completedJob.fileSizeBytes,
    });
    const downloadResponse = await fetch(downloadUrl, {
      headers: buildAuthHeadersNoContentType(),
    });
    if (!downloadResponse.ok) {
      throw new Error(`Export download failed: ${downloadResponse.statusText}`);
    }
    await downloadResponseBlob(downloadResponse, completedJob.fileName || fallbackFileName);
    // The server's own count of rows written to the file, not the size of a page on screen.
    return { written: Number.isFinite(completedJob.processedRecords) ? Number(completedJob.processedRecords) : null };
  }

  if (!response.ok) {
    throw new Error(`Export failed: ${response.statusText}`);
  }

  options?.onProgress?.({ status: 'DOWNLOADING' });
  await downloadResponseBlob(response, fallbackFileName);
  // A streamed download carries its count in a trailer that browsers do not expose.
  return { written: null };
};

export const exportLogsToCsv = async (filters?: LogExportFilters, options?: LogExportOptions): Promise<ExportResult> => {
  const params = buildLogExportParams(filters);
  const query = params.toString();
  const url = `${API_BASE_URL}/logs/export${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  return handleLogExportResponse(response, `integration-logs-${new Date().toISOString().split('T')[0]}.csv`, options);
};

export const insertTestNotificationQueueEvents = async (input: {
  orgId: number;
  orgUnitRid: number;
  phone?: string;
  mrn?: string;
  datetime?: string;
  createdAt?: string;
  limit?: number;
  eventTypes?: string[];
  randomizeDates?: boolean;
  randomDaysBack?: number;
  randomDaysForward?: number;
}): Promise<{ inserted: number; eventTypes: string[] }> => {
  return request('/events/test-notification-queue', {
    method: 'POST',
    body: JSON.stringify(input),
  });
};

// Export selected delivery logs by IDs (server-side)
export const exportSelectedLogs = async (
  ids: string[],
  format: 'csv' | 'json' = 'json',
  options?: LogExportOptions
): Promise<ExportResult> => {
  const params = new URLSearchParams();
  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) {
    params.set('orgId', String(orgId));
  }
  params.set('async', 'true');

  const query = params.toString();
  const url = `${API_BASE_URL}/logs/export/selected${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: buildAuthHeaders(),
    body: JSON.stringify({ ids, format }),
  });

  return handleLogExportResponse(
    response,
    `integration-logs-selected-${ids.length}-${new Date().toISOString().split('T')[0]}.${format}`,
    options
  );
};

export const exportLogsToJson = async (filters?: LogExportFilters, options?: LogExportOptions): Promise<ExportResult> => {
  const params = buildLogExportParams(filters);
  const query = params.toString();
  const url = `${API_BASE_URL}/logs/export/json${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  return handleLogExportResponse(response, `integration-logs-${new Date().toISOString().split('T')[0]}.json`, options);
};

// System logs
export interface SystemLog {
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  message: string;
  meta: Record<string, any>;
  category?: 'ui_error' | 'api_error' | 'validation_error' | 'business_logic' | 'unhandled' | 'unknown' | string;
  source?: 'browser' | 'server' | string;
  stream?: 'app' | 'access' | string;
  errorCategory?: string | null;
}

export interface SystemLogsResponse {
  logs: SystemLog[];
  displayed: number;
  totalInPeriod: number;
  limit: number;
  filters: {
    level?: string;
    search?: string;
    pollId?: string;
    errorCategory?: string;
    source?: 'app' | 'access' | 'all' | string;
  };
  stats?: {
    total: number;
    error: number;
    warn: number;
    info: number;
    debug: number;
    byStream?: {
      app: number;
      access: number;
    };
    errorCategories?: {
      [key: string]: number;
    };
  };
  pollStats?: {
    total: number;
    withErrors: number;
    withWarnings: number;
    healthy: number;
  };
  pollPerformance?: Array<{
    pollId: string;
    durationMs: number;
    eventsProcessed: number;
    retriesProcessed: number;
    logCount: number;
    hasError: boolean;
    hasWarn: boolean;
  }>;
}

export interface ProcessLogTailLine {
  lineNumber: number;
  text: string;
}

export interface ProcessLogTailResponse {
  fileName: string;
  fileExists: boolean;
  updatedAt: string | null;
  sizeBytes: number;
  totalLines: number;
  returnedLines: number;
  truncated: boolean;
  lines: ProcessLogTailLine[];
}

export const getSystemLogs = async (params?: {
  limit?: number;
  level?: string;
  search?: string;
  errorCategory?: string;
  pollId?: string;
  source?: 'app' | 'access' | 'all';
}): Promise<SystemLogsResponse> => {
  const searchParams = new URLSearchParams();
  if (params?.limit) searchParams.append('limit', params.limit.toString());
  if (params?.level) searchParams.append('level', params.level);
  if (params?.search) searchParams.append('search', params.search);
  if (params?.errorCategory) searchParams.append('errorCategory', params.errorCategory);
  if (params?.pollId) searchParams.append('pollId', params.pollId);
  if (params?.source) searchParams.append('source', params.source);

  const query = searchParams.toString();
  return request<SystemLogsResponse>(`/system-logs${query ? `?${query}` : ''}`);
};

export const getSystemProcessLogTail = async (params?: { lines?: number }): Promise<ProcessLogTailResponse> => {
  const searchParams = new URLSearchParams();
  if (params?.lines) searchParams.append('lines', params.lines.toString());

  const query = searchParams.toString();
  return request<ProcessLogTailResponse>(`/system-logs/process-tail${query ? `?${query}` : ''}`);
};

// Export system logs as JSON
export const exportSystemLogsToJson = async (
  filters?: {
    level?: string;
    search?: string;
    errorCategory?: string;
    pollId?: string;
    limit?: number;
    source?: 'app' | 'access' | 'all';
    status?: string;
  },
  options?: LogExportOptions
): Promise<ExportResult> => {
  const params = new URLSearchParams();
  // Always use the server job path so export behavior does not change with row count.
  params.set('async', 'true');
  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) params.set('orgId', String(orgId));
  if (filters?.level) params.set('level', filters.level);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.errorCategory) params.set('errorCategory', filters.errorCategory);
  if (filters?.pollId) params.set('pollId', filters.pollId);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  if (filters?.source) params.set('source', filters.source);
  if (filters?.status) params.set('status', filters.status);

  const query = params.toString();
  const url = `${API_BASE_URL}/system-logs/export/json${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  return handleLogExportResponse(response, `system-logs-${new Date().toISOString().split('T')[0]}.json`, options);
};

// Export system logs as CSV
export const exportSystemLogsToCsv = async (
  filters?: {
    level?: string;
    search?: string;
    errorCategory?: string;
    pollId?: string;
    limit?: number;
    source?: 'app' | 'access' | 'all';
    status?: string;
  },
  options?: LogExportOptions
): Promise<ExportResult> => {
  const params = new URLSearchParams();
  // Always use the server job path so export behavior does not change with row count.
  params.set('async', 'true');
  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) params.set('orgId', String(orgId));
  if (filters?.level) params.set('level', filters.level);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.errorCategory) params.set('errorCategory', filters.errorCategory);
  if (filters?.pollId) params.set('pollId', filters.pollId);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  if (filters?.source) params.set('source', filters.source);
  if (filters?.status) params.set('status', filters.status);

  const query = params.toString();
  const url = `${API_BASE_URL}/system-logs/export/csv${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  return handleLogExportResponse(response, `system-logs-${new Date().toISOString().split('T')[0]}.csv`, options);
};

// Clear all system logs (with archive)
export const clearSystemLogs = async (): Promise<{ message: string; archived: string }> =>
  request('/system-logs/clear', {
    method: 'DELETE',
  });

// Event Types & Field Schemas
export interface FieldSchema {
  name: string; // Field name (e.g., "eventId")
  path: string; // Field path (e.g., "patient.MRN.printableNumber")
  type: 'string' | 'integer' | 'number' | 'boolean' | 'date' | 'datetime' | 'time' | 'object' | 'array';
  required: boolean; // Whether field is required
  description: string; // Human-readable description
  itemType?: string; // For arrays: type of items
  itemSchema?: FieldSchema[]; // For arrays of objects: nested schema
  properties?: FieldSchema[]; // For objects: nested properties
}

export interface EventType {
  eventType: string; // Event type identifier (e.g., "BILL_CREATED")
  eventTypeId?: number; // Numeric event ID from the client app (optional for custom types)
  orgId: number | null; // null = global template; number = org-specific
  label: string; // Human-readable label
  description: string; // Event description
  category: string; // Event category
  implementationClass?: string; // Java class name (optional for custom types)
  fields: FieldSchema[]; // Field schema array
  samplePayload?: any; // Sample event payload
  isActive?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EventTypeInput {
  eventType: string;
  label: string;
  description?: string;
  category?: string;
  isActive?: boolean;
  fields: FieldSchema[];
  samplePayload?: any;
}

/**
 * Get all event types with their field schemas
 * Use this for populating event type dropdowns
 */
export const getAllEventTypes = async (): Promise<EventType[]> => {
  const response = await request<{ eventTypes: EventType[]; count: number }>('/field-schemas/event-types');
  return response.eventTypes;
};

/**
 * Every event type, also the ones that are turned off. For the catalog screen, where they can be turned on again.
 */
export const getEventTypeCatalog = async (): Promise<EventType[]> => {
  const response = await request<{ eventTypes: EventType[]; count: number }>('/field-schemas/event-types?includeInactive=true');
  return response.eventTypes;
};

/**
 * Get a specific event type with its field schema
 */
export const getEventType = async (eventType: string): Promise<EventType> => {
  return request<EventType>(`/field-schemas/event-types/${eventType}`);
};

/**
 * Get field schema for a specific event type
 * Returns just the fields array
 */
export const getFieldSchema = async (eventType: string): Promise<FieldSchema[]> => {
  const response = await request<{ eventType: string; fields: FieldSchema[]; count: number }>(
    `/field-schemas?eventType=${eventType}`
  );
  return response.fields;
};

/**
 * Create a new org-specific event type
 */
export const createEventType = async (
  data: EventTypeInput
): Promise<{ success: boolean; eventType: string; message: string }> => {
  return request('/field-schemas/event-types', { method: 'POST', body: JSON.stringify(data) });
};

/**
 * Update an existing org-specific event type
 */
export const updateEventType = async (
  eventType: string,
  data: Partial<EventTypeInput>
): Promise<{ success: boolean; message: string }> => {
  return request(`/field-schemas/event-types/${eventType}`, { method: 'PUT', body: JSON.stringify(data) });
};

/**
 * Delete an org-specific event type (global templates cannot be deleted)
 */
export const deleteEventType = async (eventType: string): Promise<{ success: boolean; message: string }> => {
  return request(`/field-schemas/event-types/${eventType}`, { method: 'DELETE', removes: eventType });
};

/**
 * Import all global templates into the org's catalogue.
 * Skips event types the org already has custom entries for.
 */
export const importEventTemplates = async (): Promise<{
  success: boolean;
  imported: number;
  skipped: number;
  message: string;
}> => {
  return request('/field-schemas/event-types/import-templates', { method: 'POST', body: JSON.stringify({}) });
};

// UI Configuration
export interface UIConfig {
  httpMethods: Array<{ value: string; label: string }>;
  authTypes: Array<{ value: string; label: string }>;
  scopeTypes: Array<{ value: string; label: string }>;
  deliveryStatuses: Array<{ value: string; label: string }>;
  transformationModes: Array<{ value: string; label: string }>;
  validationRules: {
    timeout: {
      min: number;
      max: number;
      default: number;
      step: number;
      label: string;
      description: string;
    };
    retry: {
      min: number;
      max: number;
      default: number;
      step: number;
      label: string;
      description: string;
    };
  };
  pagination: {
    defaultPageSize: number;
    pageSizeOptions: number[];
  };
  analytics: {
    timeRangeOptions: Array<{ value: number; label: string }>;
  };
  notifications?: {
    failureEmailReports?: {
      enabled?: boolean;
      email?: string;
      intervalMinutes?: number;
      lookbackMinutes?: number;
      minFailures?: number;
      maxItems?: number;
    };
  };
  worker?: {
    multiActionDelayMs?: number;
  };
}

/**
 * Get UI configuration from server
 * Returns all dynamic configuration for dropdowns, validation rules, etc.
 */
export const getUIConfig = async (): Promise<UIConfig> => {
  return request<UIConfig>('/config/ui');
};

export const getUIConfigOverride = async (): Promise<any | null> => {
  const response = await request<{ override: any | null }>('/config/ui/entity');
  return response.override || null;
};

export const updateUIConfigOverride = async (override: any): Promise<any | null> => {
  const response = await request<{ override: any | null }>('/config/ui/entity', {
    method: 'PATCH',
    body: JSON.stringify({ override }),
  });
  return response.override || null;
};

export const clearUIConfigOverride = async (): Promise<void> => {
  await request('/config/ui/entity', { method: 'DELETE' });
};

// Worker Checkpoint APIs
export type CheckpointResponse = {
  lastProcessedId?: number;
  checkpoint?: { lastProcessedId: number };
  eventSource?: 'mysql' | 'kafka';
  consumerGroup?: string;
  topic?: string;
  totalLag?: number;
  partitions?: Array<{
    partition: number;
    offset: number;
    highWatermark: number;
    lag: number;
  }>;
  error?: string;
  message?: string;
};

export const getCheckpoint = async (): Promise<CheckpointResponse> => {
  return request<CheckpointResponse>('/config/checkpoint');
};

export const updateCheckpoint = async (
  lastProcessedId: number
): Promise<{ message: string; lastProcessedId: number }> => {
  return request<{ message: string; lastProcessedId: number }>('/config/checkpoint', {
    method: 'PATCH',
    body: JSON.stringify({ lastProcessedId }),
  });
};

// Scheduled Integrations APIs
export const getScheduledIntegrations = async (filters?: {
  status?: string;
  integrationConfigId?: string;
  eventType?: string;
  limit?: number;
  /** How far back finished deliveries are listed. The server's default is 2 days. */
  terminalWindowDays?: number;
}): Promise<ScheduledIntegration[]> => {
  const params = new URLSearchParams();
  if (filters?.status) params.set('status', filters.status);
  if (filters?.integrationConfigId)
    params.set('integrationConfigId', filters.integrationConfigId);
  if (filters?.eventType) params.set('eventType', filters.eventType);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  if (filters?.terminalWindowDays) params.set('terminalWindowDays', String(filters.terminalWindowDays));

  const query = params.toString();
  const response = await request<{ scheduledIntegrations: ScheduledIntegration[] }>(
    `/scheduled-integrations${query ? `?${query}` : ''}`
  );
  return response.scheduledIntegrations;
};

interface ScheduledIntegrationStats {
  total: number;
  pending: number;
  overdue: number;
  sent: number;
  failed: number;
  cancelled: number;
  /** Deliberately absent: waiting rows are always included, so totals have no single time window. */
  trend?: never;
}

export const getScheduledIntegrationStats = async (filters?: {
  integrationConfigId?: string;
  eventType?: string;
  terminalWindowDays?: number;
}): Promise<ScheduledIntegrationStats> => {
  const params = new URLSearchParams();
  if (filters?.integrationConfigId) params.set('integrationConfigId', filters.integrationConfigId);
  if (filters?.eventType) params.set('eventType', filters.eventType);
  if (filters?.terminalWindowDays) params.set('terminalWindowDays', String(filters.terminalWindowDays));

  const query = params.toString();
  const response = await request<{ stats: ScheduledIntegrationStats }>(
    `/scheduled-integrations/stats${query ? `?${query}` : ''}`
  );
  return response.stats;
};

export const exportScheduledIntegrationsToCsv = async (
  filters?: {
    status?: string;
    integrationConfigId?: string;
    eventType?: string;
  },
  options?: LogExportOptions
): Promise<void> => {
  const params = new URLSearchParams();
  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) params.set('orgId', String(orgId));
  if (filters?.status) params.set('status', filters.status);
  if (filters?.integrationConfigId) params.set('integrationConfigId', filters.integrationConfigId);
  if (filters?.eventType) params.set('eventType', filters.eventType);

  const query = params.toString();
  const response = await fetch(`${API_BASE_URL}/scheduled-integrations/export${query ? `?${query}` : ''}`, {
    headers: buildAuthHeaders(),
  });
  await handleLogExportResponse(response, `scheduled-deliveries-${new Date().toISOString().slice(0, 10)}.csv`, options);
};

export const updateScheduledIntegration = async (
  id: string,
  updates: { scheduledFor: string }
): Promise<{ message: string; scheduledFor: string }> =>
  request(`/scheduled-integrations/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });

export const deleteScheduledIntegration = async (id: string, reason?: string): Promise<{ message: string }> =>
  request(`/scheduled-integrations/${id}`, {
    method: 'DELETE', removes: id,
    body: JSON.stringify({ reason }),
  });

/** May this delayed delivery be sent again? Read only: sends nothing, writes nothing. */
export const getScheduledRetryEligibility = async (id: string): Promise<ReplayEligibility & { deliveryLogId: string | null }> => {
  const raw = await request<Partial<ReplayEligibility> & { deliveryLogId?: string | null }>(`/scheduled-integrations/${id}/retry-eligibility`);
  return { ...completeEligibility(raw), deliveryLogId: raw?.deliveryLogId ?? null };
};

export const retryScheduledIntegration = async (
  id: string,
  reason: string,
  choices: { confirmChangedTarget?: boolean } = {}
): Promise<{ message: string; scheduledFor: string }> =>
  request(`/scheduled-integrations/${id}/retry`, {
    method: 'POST',
    body: JSON.stringify({ reason, confirmChangedTarget: choices.confirmChangedTarget === true }),
  });

export const bulkDeleteScheduledIntegrations = async (
  ids: string[]
): Promise<{
  message: string;
  deletedCount: number;
  failedIds: string[];
}> =>
  request('/scheduled-integrations/bulk', {
    method: 'DELETE', removes: ids,
    body: JSON.stringify({ ids }),
  });

export const validateSchedulingScript = async (data: {
  script: string;
  deliveryMode: 'DELAYED' | 'RECURRING';
  timezone?: string;
  eventType?: string;
}): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  result?: any;
}> =>
  request('/scheduled-integrations/validate', {
    method: 'POST',
    body: JSON.stringify(data),
  });

// Lookup Tables APIs
import type { Lookup, LookupStats, LookupImportResult, LookupTestResult } from '../mocks/types';

/**
 * Get all lookups with optional filters
 */
export const getLookups = async (filters?: {
  type?: string;
  orgUnitRid?: number;
  isActive?: boolean;
  /** `parent`: organisation-wide mappings; `entity`: mappings for one unit. */
  hierarchy?: 'parent' | 'entity';
  search?: string;
  /** Rows in one answer, and which page of them (from 1). */
  limit?: number;
  page?: number;
}): Promise<{ lookups: Lookup[]; total: number; summary: { total: number; active: number } | null }> => {
  const params = new URLSearchParams();
  if (filters?.type) params.set('type', filters.type);
  if (filters?.orgUnitRid !== undefined) params.set('orgUnitRid', filters.orgUnitRid.toString());
  if (filters?.isActive !== undefined) params.set('isActive', filters.isActive.toString());
  if (filters?.hierarchy) params.set('hierarchy', filters.hierarchy);
  if (filters?.search) params.set('search', filters.search);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  if (filters?.page) params.set('page', filters.page.toString());

  const query = params.toString();
  const response = await request<{ success: boolean; data: Lookup[]; count: number; pagination?: { total?: number }; summary?: { total: number; active: number } }>(
    `/lookups${query ? `?${query}` : ''}`
  );

  // Transform backend response to frontend format
  return {
    lookups: response.data || [],
    // `count` is only the rows in this answer.
    total: response.pagination?.total ?? response.count ?? 0,
    summary: response.summary ?? null,
  };
};

/**
 * Get a single lookup by ID
 */
export const getLookup = async (id: string): Promise<Lookup> => {
  const response = await request<{ success: boolean; data: Lookup }>(`/lookups/${id}`);
  return response.data;
};

/**
 * Create a new lookup
 */
export const createLookup = async (lookup: Partial<Lookup>): Promise<Lookup> => {
  const response = await request<{ success: boolean; data: Lookup }>('/lookups', {
    method: 'POST',
    body: JSON.stringify(lookup),
  });
  return response.data;
};

/**
 * Update an existing lookup
 */
export const updateLookup = async (id: string, lookup: Partial<Lookup>): Promise<Lookup> => {
  const response = await request<{ success: boolean; data: Lookup }>(`/lookups/${id}`, {
    method: 'PUT',
    body: JSON.stringify(lookup),
  });
  return response.data;
};

/**
 * Delete a lookup
 */
export const deleteLookup = async (id: string): Promise<void> => request(`/lookups/${id}`, { method: 'DELETE', removes: id });

/**
 * Bulk create lookups
 */
export const bulkCreateLookups = async (
  lookups: Partial<Lookup>[]
): Promise<{
  message: string;
  imported: number;
  errors: Array<{ index: number; error: string }>;
}> =>
  request('/lookups/bulk', {
    method: 'POST',
    body: JSON.stringify({ lookups }),
  });

/**
 * Bulk delete lookups
 */
export const bulkDeleteLookups = async (
  ids: string[]
): Promise<{
  deletedCount: number;
  failedIds: string[];
}> => {
  const response = await request<{ data: { deletedCount: number; failedIds: string[] } }>('/lookups/bulk', {
    method: 'DELETE', removes: ids,
    body: JSON.stringify({ ids }),
  });
  return response.data;
};

/**
 * Resolve a single code mapping
 */
export const resolveLookup = async (data: {
  sourceId: string;
  type: string;
  orgUnitRid?: number;
}): Promise<{
  sourceId: string;
  targetId: string | null;
  found: boolean;
  lookupId?: string;
}> => {
  const params = new URLSearchParams();
  if (data.orgUnitRid !== undefined) params.set('orgUnitRid', String(data.orgUnitRid));
  const query = params.toString() ? `?${params.toString()}` : '';
  return request(`/lookups/resolve${query}`, {
    method: 'POST',
    body: JSON.stringify({
      sourceId: data.sourceId,
      type: data.type,
    }),
  });
};

/**
 * Resolve multiple code mappings
 */
export const resolveLookupBulk = async (data: {
  sourceIds: string[];
  type: string;
  orgUnitRid?: number;
}): Promise<{
  results: Array<{
    sourceId: string;
    type: string;
    targetId: string | null;
    found: boolean;
  }>;
}> => {
  const params = new URLSearchParams();
  if (data.orgUnitRid !== undefined) params.set('orgUnitRid', String(data.orgUnitRid));
  const query = params.toString() ? `?${params.toString()}` : '';
  return request(`/lookups/resolve-bulk${query}`, {
    method: 'POST',
    body: JSON.stringify({
      sourceIds: data.sourceIds,
      type: data.type,
    }),
  });
};

/**
 * Reverse lookup - find source from target
 */
export const reverseLookup = async (data: {
  targetId: string;
  type: string;
  orgUnitRid?: number;
}): Promise<{
  targetId: string;
  sourceIds: string[];
  found: boolean;
}> => {
  const params = new URLSearchParams();
  if (data.orgUnitRid !== undefined) params.set('orgUnitRid', String(data.orgUnitRid));
  const query = params.toString() ? `?${params.toString()}` : '';
  return request(`/lookups/reverse${query}`, {
    method: 'POST',
    body: JSON.stringify({
      targetId: data.targetId,
      type: data.type,
    }),
  });
};

/**
 * Get lookup statistics
 */
export const getLookupStats = async (): Promise<LookupStats> => {
  const response = await request<{ success: boolean; data: LookupStats }>('/lookups/stats');
  return response.data;
};

/**
 * Get all lookup types
 */
export const getLookupTypes = async (): Promise<{ types: string[] }> => {
  const response = await request<{ success: boolean; data: string[] }>('/lookups/types');
  return { types: response.data || [] };
};

/**
 * Import lookups from Excel/CSV file
 */
export const importLookups = async (
  file: File,
  options: {
    type: string;
    orgUnitRid?: number;
    format?: 'simple' | 'detailed';
  }
): Promise<LookupImportResult> => {
  const formData = new FormData();
  formData.append('file', file);
  // type is sent as query param (required by backend route)
  if (options.format) formData.append('format', options.format);

  const params = new URLSearchParams();
  params.set('type', options.type);

  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) {
    params.set('orgId', String(orgId));
  }
  if (options.orgUnitRid !== undefined) {
    params.set('orgUnitRid', String(options.orgUnitRid));
  }
  const url = `${API_BASE_URL}/lookups/import?${params.toString()}`;

  const response = await fetch(url, {
    method: 'POST',
    headers: buildAuthHeadersNoContentType(),
    body: formData,
  });

  if (!response.ok) {
    const error = await safeParseResponse(response);
    throw new APIError(error.error || 'Import failed', response.status, error.code, error);
  }

  const { data } = await safeParseResponse(response);
  // Rows that replaced a mapping are counted in both insertedCount and updatedCount.
  const inserted = data?.insertedCount ?? 0;
  const updated = data?.updatedCount ?? 0;
  const errors: LookupImportResult['errors'] = [...(data?.parseErrors ?? []), ...(data?.errors ?? [])];
  return { imported: Math.max(0, inserted - updated), updated, skipped: errors.length, errors };
};

/**
 * Export lookups to Excel
 */
export const exportLookups = async (filters?: {
  type?: string;
  orgUnitRid?: number;
  isActive?: boolean;
  /** `parent`: organisation-wide mappings; `entity`: mappings for one unit. */
  hierarchy?: 'parent' | 'entity';
  search?: string;
}, options?: LogExportOptions): Promise<ExportResult> => {
  const params = new URLSearchParams();

  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) {
    params.set('orgId', String(orgId));
  }

  if (filters?.type) params.set('type', filters.type);
  if (filters?.orgUnitRid !== undefined) params.set('orgUnitRid', filters.orgUnitRid.toString());
  if (filters?.isActive !== undefined) params.set('isActive', filters.isActive.toString());
  if (filters?.hierarchy) params.set('hierarchy', filters.hierarchy);
  if (filters?.search?.trim()) params.set('search', filters.search.trim());
  params.set('format', 'xlsx');
  params.set('async', 'true');

  const query = params.toString();
  const url = `${API_BASE_URL}/lookups/export${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeadersNoContentType(),
  });

  return handleLogExportResponse(response, `lookups-${new Date().toISOString().split('T')[0]}.xlsx`, options);
};

/**
 * Download import template
 */
export const downloadLookupTemplate = async (type: string): Promise<void> => {
  const params = new URLSearchParams();
  params.set('type', type);

  const orgId = getCurrentOrgId();
  if (orgId && orgId > 0) {
    params.set('orgId', String(orgId));
  }

  const query = params.toString();
  const url = `${API_BASE_URL}/lookups/import/template${query ? `?${query}` : ''}`;

  const response = await fetch(url, {
    headers: buildAuthHeadersNoContentType(),
  });

  if (!response.ok) {
    throw new Error(`Template download failed: ${response.statusText}`);
  }

  const blob = await response.blob();
  const downloadUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = `lookup-template-${type}.xlsx`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(downloadUrl);
};

/**
 * Test lookup configurations against sample payload
 */
export const testLookups = async (data: {
  lookupConfigs: any[];
  payload: Record<string, any>;
  orgUnitRid?: number;
}): Promise<LookupTestResult> => {
  const params = new URLSearchParams();
  if (data.orgUnitRid !== undefined) params.set('orgUnitRid', String(data.orgUnitRid));
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<LookupTestResult>(`/lookups/test${query}`, {
    method: 'POST',
    body: JSON.stringify({
      lookupConfigs: data.lookupConfigs,
      samplePayload: data.payload,
    }),
  });
};

// ==================== Admin APIs ====================

export interface AdminUser {
  id: string;
  email: string;
  role: string;
  orgId?: number | null;
  isActive: boolean;
  lastLoginAt?: string | null;
  mfaEnabled?: boolean;
}

export const listAdminUsers = async (
  filters: { orgId?: number; role?: string; search?: string; isActive?: boolean; page?: number; limit?: number } = {}
): Promise<{ users: AdminUser[]; total: number; page: number; limit: number }> => {
  const params = new URLSearchParams();
  if (filters.orgId) params.set('orgId', String(filters.orgId));
  if (filters.role) params.set('role', filters.role);
  if (filters.search) params.set('search', filters.search);
  if (filters.isActive !== undefined) params.set('isActive', String(filters.isActive));
  if (filters.page) params.set('page', String(filters.page));
  if (filters.limit) params.set('limit', String(filters.limit));
  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await request<{ users: AdminUser[]; total: number; page: number; limit: number }>(
    `/admin/users${query}`
  );
  return {
    users: response.users || [],
    total: response.total ?? (response.users ? response.users.length : 0),
    page: response.page ?? filters.page ?? 1,
    limit: response.limit ?? filters.limit ?? 50,
  };
};

export const createAdminUser = async (payload: {
  email: string;
  password?: string;
  sendInvite?: boolean;
  role: string;
  orgId?: number | null;
}): Promise<AdminUser & { inviteSent?: boolean }> => {
  const response = await request<{ user: AdminUser; inviteSent?: boolean }>('/admin/users', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return {
    ...response.user,
    ...(typeof response.inviteSent === 'boolean' ? { inviteSent: response.inviteSent } : {}),
  };
};

export const updateAdminUser = async (id: string, payload: Partial<AdminUser>): Promise<AdminUser> => {
  const response = await request<{ user: AdminUser }>(`/admin/users/${id}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return response.user;
};

export const resetAdminUserPassword = async (id: string, password: string): Promise<void> => {
  await request(`/admin/users/${id}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
};

export const resetAdminUserMfa = async (id: string): Promise<{ ok: true }> =>
  request<{ ok: true }>(`/admin/users/${encodeURIComponent(id)}/reset-mfa`, {
    method: 'POST',
    retries: 0,
  });

export const sendAdminPasswordResetLink = async (
  id: string
): Promise<{ message: string; linkSent: boolean }> =>
  request<{ message: string; linkSent: boolean }>(`/admin/users/${id}/reset-password`, {
    method: 'POST',
    body: JSON.stringify({ sendLink: true }),
  });

export const setAdminUserActive = async (id: string, isActive: boolean): Promise<AdminUser> => {
  const response = await request<{ user: AdminUser }>(`/admin/users/${id}/disable`, {
    method: 'PATCH',
    body: JSON.stringify({ isActive }),
  });
  return response.user;
};

export const listAdminOrgs = async (): Promise<number[]> => {
  const response = await request<{ orgs: number[] }>('/admin/orgs');
  return response.orgs || [];
};

export interface AdminOrgSummary {
  orgId: number;
  name?: string | null;
  code?: string | null;
  phone?: string | null;
  address?: string | null;
  tags?: string[] | null;
  region?: string | null;
  timezone?: string | null;
  email?: string | null;
}

export const listAdminOrgSummaries = async (): Promise<AdminOrgSummary[]> => {
  const response = await request<{ orgs: AdminOrgSummary[] }>('/admin/orgs/summary');
  return response.orgs || [];
};

export interface AdminOrganization extends AdminOrgSummary {
  createdAt?: string | null;
  updatedAt?: string | null;
}

export interface AdminOrgUnit {
  orgId: number;
  rid: number;
  name?: string | null;
  code?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  tags?: string[] | null;
  region?: string | null;
  timezone?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
}

export const createAdminOrg = async (
  payload: Omit<AdminOrganization, 'orgId'> & { orgId?: number }
): Promise<AdminOrganization> => {
  const response = await request<{ org: AdminOrganization }>('/admin/orgs', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return response.org;
};

export const updateAdminOrg = async (
  orgId: number,
  payload: Partial<AdminOrganization>
): Promise<AdminOrganization> => {
  const response = await request<{ org: AdminOrganization }>(`/admin/orgs/${orgId}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return response.org;
};

export interface DeleteAdminOrgResult {
  message: string;
  usersDeactivated?: number;
  integrationsDisabled?: number;
}

// Refused with 409 while the org still has users or integrations; force
// deactivates them first.
export const deleteAdminOrg = async (
  orgId: number,
  { force = false }: { force?: boolean } = {}
): Promise<DeleteAdminOrgResult> => {
  return request<DeleteAdminOrgResult>(`/admin/orgs/${orgId}${force ? '?force=true' : ''}`, {
    method: 'DELETE',
    removes: orgId,
  });
};

export const listAdminOrgUnits = async (orgId: number): Promise<AdminOrgUnit[]> => {
  const response = await request<{ units: AdminOrgUnit[] }>(`/admin/orgs/${orgId}/units`);
  return response.units || [];
};

export const createAdminOrgUnit = async (orgId: number, payload: AdminOrgUnit): Promise<AdminOrgUnit> => {
  const response = await request<{ unit: AdminOrgUnit }>(`/admin/orgs/${orgId}/units`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  return response.unit;
};

export const updateAdminOrgUnit = async (
  orgId: number,
  rid: number,
  payload: Partial<AdminOrgUnit>
): Promise<AdminOrgUnit> => {
  const response = await request<{ unit: AdminOrgUnit }>(`/admin/orgs/${orgId}/units/${rid}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
  return response.unit;
};

export const deleteAdminOrgUnit = async (orgId: number, rid: number): Promise<void> => {
  await request(`/admin/orgs/${orgId}/units/${rid}`, { method: 'DELETE', removes: `${orgId}-${rid}` });
};

export const getAdminUiConfig = async () => {
  const response = await request<{ config: any }>('/admin/ui-config');
  return response.config;
};

// Role Management
export interface RoleConfig {
  role: string;
  name: string;
  description: string;
  scope: 'global' | 'organization' | 'api';
  features: Record<string, string[]>;
  isCustom?: boolean;
}

export const getRoles = async (): Promise<RoleConfig[]> => {
  const response = await request<{ roles: RoleConfig[] }>('/admin/roles');
  return response.roles;
};

export const getRoleById = async (role: string): Promise<RoleConfig> => {
  return request<RoleConfig>(`/admin/roles/${role}`);
};

export const createRole = async (payload: Omit<RoleConfig, 'role' | 'isCustom'>): Promise<RoleConfig> => {
  return request<RoleConfig>('/admin/roles', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const updateRole = async (
  role: string,
  payload: { name?: string; description?: string; features?: Record<string, string[]> }
): Promise<RoleConfig> => {
  return request<RoleConfig>(`/admin/roles/${role}`, {
    method: 'PUT',
    body: JSON.stringify(payload),
  });
};

export const deleteRole = async (role: string): Promise<void> => {
  await request(`/admin/roles/${role}`, { method: 'DELETE', removes: role });
};

// ─── API Keys (Personal Access Tokens) ──────────────────────────────────────

export interface ApiKey {
  id: string;
  name: string;
  prefix: string;
  role: string;
  orgId: number | null;
  createdBy: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreatedApiKey extends ApiKey {
  /** Only present in the create response — the raw key is never retrievable again. */
  key: string;
}

export const listApiKeys = async (): Promise<ApiKey[]> => {
  const response = await request<{ data: ApiKey[] }>('/api-keys');
  return response.data;
};

/**
 * `scope: 'integrations'` creates a key that can only run this org's
 * integrations, for partner systems; `'user'` (default) acts as you.
 */
export const createApiKey = async (name: string, scope: 'user' | 'integrations' = 'user'): Promise<CreatedApiKey> => {
  return request<CreatedApiKey>('/api-keys', {
    method: 'POST',
    body: JSON.stringify({ name, scope }),
  });
};

export const revokeApiKey = async (id: string): Promise<void> => {
  await request(`/api-keys/${id}`, { method: 'DELETE' });
};

export const purgeApiKey = async (id: string): Promise<void> => {
  await request(`/api-keys/${id}/permanent`, { method: 'DELETE', removes: id });
};

/** The API base URL this frontend build talks to — exposed for the MCP config snippet. */
export const getApiBaseUrl = (): string => API_BASE_URL;

export const downloadMcpServer = async (): Promise<void> => {
  const response = await fetch(`${API_BASE_URL}/mcp-server/download`, {
    headers: buildAuthHeadersNoContentType(),
  });

  if (!response.ok) {
    let message = `Download failed (HTTP ${response.status})`;
    try {
      const body = await response.json();
      if (body?.error || body?.message) message = body.error || body.message;
    } catch {
      // non-JSON error body — keep the status-based message
    }
    throw new Error(message);
  }

  const blob = await response.blob();
  const downloadUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = 'icp-mcp-server.zip';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(downloadUrl);
};

export interface AdminRateLimitStatus {
  enabled: boolean;
  current: number;
  limit: number | null;
  remaining: number | null;
  resetAt?: string | null;
  windowSeconds?: number | null;
}

export interface RequestPolicyConfig {
  allowedIpCidrs?: string[];
  allowedBrowserOrigins?: string[];
  rateLimit?: {
    enabled?: boolean;
    maxRequests?: number;
    windowSeconds?: number;
  } | null;
}

export interface AdminRateLimitItem {
  id: string;
  name: string;
  type: string;
  direction: string;
  orgId: number;
  tenantId?: number;
  isActive: boolean;
  rateLimits?: {
    enabled?: boolean;
    maxRequests?: number;
    windowSeconds?: number;
  } | null;
  requestPolicy?: RequestPolicyConfig | null;
  updatedAt?: string | null;
  status?: AdminRateLimitStatus | null;
}

export const listAdminRateLimits = async (
  filters: {
    orgId?: number;
    direction?: string;
    enabled?: boolean;
    search?: string;
    page?: number;
    limit?: number;
  } = {}
): Promise<{ items: AdminRateLimitItem[]; total: number; organizations?: number; page: number; limit: number }> => {
  const params = new URLSearchParams();
  if (filters.orgId) params.set('orgId', String(filters.orgId));
  if (filters.direction) params.set('direction', filters.direction);
  if (filters.enabled !== undefined) params.set('enabled', String(filters.enabled));
  if (filters.search) params.set('search', filters.search);
  if (filters.page) params.set('page', String(filters.page));
  if (filters.limit) params.set('limit', String(filters.limit));
  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await request<{ items: AdminRateLimitItem[]; total: number; organizations?: number; page: number; limit: number }>(
    `/admin/rate-limits${query}`
  );
  return {
    items: response.items || [],
    total: response.total ?? (response.items ? response.items.length : 0),
    organizations: response.organizations,
    page: response.page ?? filters.page ?? 1,
    limit: response.limit ?? filters.limit ?? 50,
  };
};

export const updateAdminRateLimit = async (
  id: string,
  rateLimits: {
    enabled?: boolean;
    maxRequests?: number;
    windowSeconds?: number;
  }
): Promise<{ enabled: boolean; maxRequests: number; windowSeconds: number }> => {
  const response = await request<{ rateLimits: { enabled: boolean; maxRequests: number; windowSeconds: number } }>(
    `/admin/rate-limits/${id}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ rateLimits }),
    }
  );
  return response.rateLimits;
};

export const resetAdminRateLimit = async (id: string): Promise<void> => {
  await request(`/admin/rate-limits/${id}/reset`, {
    method: 'POST',
  });
};

export const bulkApplyAdminRateLimits = async (payload: {
  filters?: {
    orgId?: number;
    direction?: string;
    enabled?: boolean;
    search?: string;
  };
  rateLimits: {
    enabled?: boolean;
    maxRequests?: number;
    windowSeconds?: number;
  };
  mode?: 'override' | 'merge';
  confirmAll?: boolean;
}): Promise<{ matched: number; modified: number; mode: string; rateLimits: any }> => {
  return request('/admin/rate-limits/bulk-apply', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const bulkApplyAdminRequestPolicy = async (payload: {
  filters?: {
    orgId?: number;
    direction?: string;
    enabled?: boolean;
    search?: string;
  };
  /** A list left out keeps what each integration has; an empty list removes it. */
  requestPolicy: Partial<RequestPolicyConfig>;
  mode?: 'override' | 'merge';
  confirmAll?: boolean;
}): Promise<{
  matched: number;
  modified: number;
  mode: string;
  requestPolicy: RequestPolicyConfig;
  direction: 'INBOUND';
}> => {
  return request('/admin/request-policies/bulk-apply', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const bulkResetAdminRateLimits = async (filters?: {
  orgId?: number;
  direction?: string;
  enabled?: boolean;
  search?: string;
  confirmAll?: boolean;
}): Promise<{ integrations: number; deleted: number }> => {
  return request('/admin/rate-limits/bulk-reset', {
    method: 'POST',
    body: JSON.stringify({ filters, confirmAll: filters?.confirmAll }),
  });
};

export const exportAdminRateLimits = async (
  filters: { orgId?: number; direction?: string; enabled?: boolean; search?: string } = {}
): Promise<void> => {
  const params = new URLSearchParams();
  if (filters.orgId) params.set('orgId', String(filters.orgId));
  if (filters.direction) params.set('direction', filters.direction);
  if (filters.enabled !== undefined) params.set('enabled', String(filters.enabled));
  if (filters.search) params.set('search', filters.search);
  const query = params.toString() ? `?${params.toString()}` : '';
  const url = `${API_BASE_URL}/admin/rate-limits/export${query}`;

  const response = await fetch(url, {
    headers: buildAuthHeadersNoContentType(),
  });

  if (!response.ok) {
    throw new Error(`Export failed: ${response.statusText}`);
  }

  const blob = await response.blob();
  const downloadUrl = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = `rate-limits-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.URL.revokeObjectURL(downloadUrl);
};

export interface AdminAuditLog {
  id: string;
  action: string;
  adminId?: string | null;
  adminEmail?: string | null;
  adminRole?: string | null;
  filters?: any;
  mode?: string | null;
  rateLimits?: any;
  matched?: number | null;
  modified?: number | null;
  integrations?: number | null;
  deleted?: number | null;
  count?: number | null;
  createdAt?: string | null;
}

export const listAdminAuditLogs = async (
  filters: {
    action?: string;
    role?: string;
    adminId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
  } = {}
): Promise<{
  items: AdminAuditLog[];
  total: number;
  page: number;
  limit: number;
  summary?: {
    total: number;
    topActions: { action: string; count: number }[];
    topAdmins: { adminEmail: string; count: number }[];
    actionBreakdown: { action: string; count: number }[];
    dailyCounts: { date: string; count: number }[];
  };
}> => {
  const params = new URLSearchParams();
  if (filters.action) params.set('action', filters.action);
  if (filters.role) params.set('role', filters.role);
  if (filters.adminId) params.set('adminId', filters.adminId);
  if (filters.search) params.set('search', filters.search);
  if (filters.startDate) params.set('startDate', filters.startDate);
  if (filters.endDate) params.set('endDate', filters.endDate);
  if (filters.page) params.set('page', String(filters.page));
  if (filters.limit) params.set('limit', String(filters.limit));
  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await request<{
    items: AdminAuditLog[];
    total: number;
    page: number;
    limit: number;
    summary?: {
      total: number;
      topActions: { action: string; count: number }[];
      topAdmins: { adminEmail: string; count: number }[];
      actionBreakdown: { action: string; count: number }[];
      dailyCounts: { date: string; count: number }[];
    };
  }>(`/admin/audit-logs${query}`);
  return {
    items: response.items || [],
    total: response.total ?? (response.items ? response.items.length : 0),
    page: response.page ?? filters.page ?? 1,
    limit: response.limit ?? filters.limit ?? 50,
    summary: response.summary,
  };
};

export const exportAdminAuditLogs = async (
  filters: {
    action?: string;
    role?: string;
    adminId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    days?: number;
  } = {},
  options?: LogExportOptions
): Promise<void> => {
  const params = new URLSearchParams();
  if (filters.action) params.set('action', filters.action);
  if (filters.role) params.set('role', filters.role);
  if (filters.adminId) params.set('adminId', filters.adminId);
  if (filters.search) params.set('search', filters.search);
  if (filters.startDate) params.set('startDate', filters.startDate);
  if (filters.endDate) params.set('endDate', filters.endDate);
  if (filters.days) params.set('days', String(filters.days));
  params.set('async', 'true');
  const query = params.toString() ? `?${params.toString()}` : '';
  const url = `${API_BASE_URL}/admin/audit-logs/export${query}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  await handleLogExportResponse(response, `admin-audit-logs-${new Date().toISOString().slice(0, 10)}.csv`, options);
};

export const exportAdminAuditTrend = async (
  filters: {
    action?: string;
    role?: string;
    adminId?: string;
    search?: string;
    startDate?: string;
    endDate?: string;
    days?: number;
  } = {},
  options?: LogExportOptions
): Promise<void> => {
  const params = new URLSearchParams();
  if (filters.action) params.set('action', filters.action);
  if (filters.role) params.set('role', filters.role);
  if (filters.adminId) params.set('adminId', filters.adminId);
  if (filters.search) params.set('search', filters.search);
  if (filters.startDate) params.set('startDate', filters.startDate);
  if (filters.endDate) params.set('endDate', filters.endDate);
  if (filters.days) params.set('days', String(filters.days));
  params.set('async', 'true');
  const query = params.toString() ? `?${params.toString()}` : '';
  const url = `${API_BASE_URL}/admin/audit-logs/export-trend${query}`;

  const response = await fetch(url, {
    headers: buildAuthHeaders(),
  });

  await handleLogExportResponse(response, `admin-audit-trend-${new Date().toISOString().slice(0, 10)}.csv`, options);
};

// ==================== Execution Logs (Trace Viewer) APIs ====================

export interface ExecutionLogStep {
  name: string;
  timestamp: string;
  durationMs: number | null;
  status: string;
  metadata?: Record<string, any>;
  error?: {
    message: string;
    code?: string;
  } | null;
}

export interface ExecutionLog {
  traceId: string;
  messageId?: string | null;
  direction: 'OUTBOUND' | 'INBOUND' | 'SCHEDULED';
  triggerType: 'EVENT' | 'SCHEDULE' | 'MANUAL' | 'REPLAY';
  integrationConfigId: string;
  orgId: number;
  status: 'PENDING' | 'SUCCESS' | 'FAILED' | 'RETRYING' | 'ABANDONED';
  startedAt: string;
  finishedAt?: string | null;
  durationMs?: number | null;
  steps: ExecutionLogStep[];
  request?: {
    headers?: Record<string, any>;
    body?: any;
    url?: string | null;
    method?: string | null;
  };
  response?: {
    statusCode?: number | null;
    headers?: Record<string, any>;
    body?: any;
  };
  error?: {
    message: string;
    stack?: string | null;
    code?: string;
  } | null;
  metadata?: Record<string, any>;
  createdAt: string;
  updatedAt: string;
}

export interface ExecutionLogsListResponse {
  success: boolean;
  data: Array<ExecutionLog | Record<string, any>>;
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
}

export const listExecutionLogs = async (
  filters: {
    direction?: 'OUTBOUND' | 'INBOUND' | 'SCHEDULED';
    triggerType?: 'EVENT' | 'SCHEDULE' | 'MANUAL' | 'REPLAY';
    status?: 'PENDING' | 'SUCCESS' | 'FAILED' | 'RETRYING' | 'ABANDONED';
    integrationConfigId?: string;
    messageId?: string;
    startDate?: string;
    endDate?: string;
    groupBy?: 'log' | 'trace';
    page?: number;
    limit?: number;
    offset?: number;
  } = {}
): Promise<ExecutionLogsListResponse> => {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  });
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<ExecutionLogsListResponse>(`/execution-logs${query}`);
};

export const getExecutionLog = async (traceId: string): Promise<ExecutionLog> => {
  const response = await request<{ success: boolean; data: ExecutionLog }>(`/execution-logs/${traceId}`);
  return response.data;
};

export interface ExecutionLogTimeline {
  summary: {
    traceId: string;
    status: string;
    direction: string | null;
    triggerType: string | null;
    totalDuration: number | null;
    startedAt: string | null;
    finishedAt: string | null;
    stepCount: number;
    errorStep: string | null;
  };
  timeline: Array<
    ExecutionLogStep & {
      gapMs: number | null;
      request?: any;
      response?: any;
    }
  >;
  request: any;
  response: any;
  error: any;
  vendorResponses?: Array<{
    stage: string;
    status: string;
    timestamp: string | null;
    provider: string | null;
    channel: string | null;
    responseStatus: number | null;
    messageId: string | null;
    target: string | null;
    responseBody: any;
  }>;
  records?: Array<Record<string, any>>;
}

export const getExecutionLogTimeline = async (traceId: string): Promise<ExecutionLogTimeline> => {
  const response = await request<{ success: boolean; data: ExecutionLogTimeline }>(
    `/execution-logs/${traceId}/timeline`
  );
  return response.data;
};

export const getExecutionStats = async (
  filters: { direction?: string; integrationConfigId?: string; startDate?: string; endDate?: string } = {}
): Promise<any> => {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  });
  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await request<{ success: boolean; data: any }>(`/execution-logs/stats${query}`);
  return response.data;
};

// ==================== Dead Letter Queue (DLQ) APIs ====================

export interface DLQEntry {
  dlqId: string;
  traceId: string;
  messageId?: string | null;
  executionLogId?: string | null;
  integrationConfigId: string;
  /** Only in the list; null when the integration no longer exists. */
  integrationName?: string | null;
  orgId: number;
  direction: 'OUTBOUND' | 'INBOUND' | 'SCHEDULED';
  payload: any;
  error: {
    message: string;
    stack?: string | null;
    code: string;
    category: string;
    statusCode?: number | null;
  };
  status: 'pending' | 'retrying' | 'resolved' | 'abandoned';
  retryCount: number;
  maxRetries: number;
  nextRetryAt?: string | null;
  /** Permanent failure: never retried automatically; waits for a person. */
  permanentFailure?: boolean;
  parkedReason?: string | null;
  /** A person asked for a retry that has not run yet. */
  manualRetryRequestedAt?: string | null;
  retryStrategy: 'exponential' | 'linear' | 'fixed';
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  /** Why it is closed; the server may add reasons, so any other text is allowed too. */
  resolutionMethod?: string | null;
  resolutionNotes?: string | null;
  metadata?: Record<string, any>;
  failedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface DLQListResponse {
  success: boolean;
  data: DLQEntry[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
  };
}

export const listDLQEntries = async (
  filters: {
    status?: 'pending' | 'retrying' | 'resolved' | 'abandoned';
    integrationConfigId?: string;
    errorCategory?: string;
    errorCode?: string;
    direction?: 'OUTBOUND' | 'INBOUND' | 'SCHEDULED';
    startDate?: string;
    endDate?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<DLQListResponse> => {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  });
  const query = params.toString() ? `?${params.toString()}` : '';
  return request<DLQListResponse>(`/dlq${query}`);
};

export const getDLQEntry = async (dlqId: string): Promise<DLQEntry> => {
  const response = await request<{ success: boolean; data: DLQEntry }>(`/dlq/${dlqId}`);
  return response.data;
};

export const retryDLQEntry = async (dlqId: string, options: { confirmChangedTarget?: boolean } = {}): Promise<void> => {
  await request(`/dlq/${dlqId}/retry`, {
    method: 'POST',
    body: JSON.stringify({ confirmChangedTarget: options.confirmChangedTarget === true }),
  });
};

export const abandonDLQEntry = async (dlqId: string, notes?: string): Promise<void> => {
  await request(`/dlq/${dlqId}/abandon`, {
    method: 'POST',
    body: JSON.stringify({ notes }),
  });
};

export const deleteDLQEntry = async (dlqId: string): Promise<void> => {
  await request(`/dlq/${dlqId}`, {
    method: 'DELETE', removes: dlqId,
  });
};

export const bulkRetryDLQ = async (
  dlqIds: string[]
): Promise<{ success: string[]; failed: Array<{ dlqId: string; error: string; reasons?: string[] }> }> => {
  const response = await request<{
    success: boolean;
    data: { success: string[]; failed: Array<{ dlqId: string; error: string; reasons?: string[] }> };
  }>('/dlq/bulk/retry', {
    method: 'POST',
    body: JSON.stringify({ dlqIds }),
  });
  return response.data;
};

export const bulkAbandonDLQ = async (
  dlqIds: string[],
  notes?: string
): Promise<{ success: string[]; failed: Array<{ dlqId: string; error: string }> }> => {
  const response = await request<{
    success: boolean;
    data: { success: string[]; failed: Array<{ dlqId: string; error: string }> };
  }>('/dlq/bulk/abandon', {
    method: 'POST',
    body: JSON.stringify({ dlqIds, notes }),
  });
  return response.data;
};

export const bulkDeleteDLQ = async (
  dlqIds: string[]
): Promise<{ success: string[]; failed: Array<{ dlqId: string; error: string }> }> => {
  const response = await request<{
    success: boolean;
    data: { success: string[]; failed: Array<{ dlqId: string; error: string }> };
  }>('/dlq/bulk/delete', {
    method: 'POST', removes: dlqIds,
    body: JSON.stringify({ dlqIds }),
  });
  return response.data;
};

export const getDLQStats = async (
  filters: { integrationConfigId?: string; direction?: string; errorCategory?: string; startDate?: string; endDate?: string } = {}
): Promise<any> => {
  const params = new URLSearchParams();
  Object.entries(filters).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      params.set(key, String(value));
    }
  });
  const query = params.toString() ? `?${params.toString()}` : '';
  const response = await request<{ success: boolean; data: any }>(`/dlq/stats${query}`);
  return response.data;
};

export const getDLQSummaryForIntegration = async (integrationId: string): Promise<any> => {
  const response = await request<{ success: boolean; data: any }>(`/dlq/integration/${integrationId}/summary`);
  return response.data;
};

export const updateAdminUiConfig = async (config: any) => {
  const response = await request<{ config: any }>('/admin/ui-config', {
    method: 'PATCH',
    body: JSON.stringify({ config }),
  });
  return response.config;
};

export const getAdminSystemConfig = async () => {
  const response = await request<{ config: any }>('/admin/system-config');
  return response.config;
};

export const updateAdminSystemConfig = async (config: any) => {
  const response = await request<{ message: string; requiresRestart: boolean }>('/admin/system-config', {
    method: 'PATCH',
    body: JSON.stringify({ config }),
  });
  return response;
};

// ==================== Scheduled Jobs APIs ====================

/**
 * Get all scheduled jobs
 */
export const getAllScheduledJobs = async (orgId?: string | number | null): Promise<any[]> =>
  request(withExplicitOrgId('/scheduled-jobs', orgId));

/**
 * Get scheduled job by ID
 */
export const getScheduledJobById = async (id: string, orgId?: string | number | null): Promise<any> =>
  request(withExplicitOrgId(`/scheduled-jobs/${id}`, orgId));

/**
 * Create new scheduled job
 */
export const createScheduledJob = async (job: any, orgId?: string | number | null): Promise<any> =>
  request(withExplicitOrgId('/scheduled-jobs', orgId), {
    method: 'POST',
    body: JSON.stringify(job),
  });

/**
 * Update scheduled job
 */
export const updateScheduledJob = async (id: string, job: any, orgId?: string | number | null): Promise<any> =>
  request(withExplicitOrgId(`/scheduled-jobs/${id}`, orgId), {
    method: 'PUT',
    body: JSON.stringify(job),
  });

/**
 * Delete scheduled job
 */
export const deleteScheduledJob = async (id: string, orgId?: string | number | null): Promise<void> =>
  request(withExplicitOrgId(`/scheduled-jobs/${id}`, orgId), {
    method: 'DELETE', removes: id,
  });

/**
 * Manually trigger job execution
 */
export const executeScheduledJob = async (
  id: string,
  orgId?: string | number | null,
  options?: { dryRun?: boolean; reason?: string }
): Promise<{ message: string; dryRun?: boolean }> =>
  request(withExplicitOrgId(`/scheduled-jobs/${id}/execute`, orgId), {
    method: 'POST',
    body: JSON.stringify(options || {}),
  });

export const installScheduledJobDependencies = async (
  id: string,
  orgId?: string | number | null
): Promise<{ message: string; depsStatus: string }> =>
  request(withExplicitOrgId(`/scheduled-jobs/${id}/install-deps`, orgId), { method: 'POST' });

export const revealScheduledJobEnvVar = async (
  id: string,
  key: string,
  orgId?: string | number | null
): Promise<{ key: string; value: string }> =>
  request(withExplicitOrgId(`/scheduled-jobs/${id}/environment-variables/${encodeURIComponent(key)}/reveal`, orgId));

/**
 * Get execution logs for a scheduled job
 */
export const getScheduledJobLogs = async (
  id: string,
  filters?: {
    status?: string;
    limit?: number;
    offset?: number;
  },
  orgId?: string | number | null
): Promise<any[]> => {
  const params = new URLSearchParams();

  if (filters?.status) params.set('status', filters.status);
  if (filters?.limit) params.set('limit', filters.limit.toString());
  if (filters?.offset) params.set('offset', filters.offset.toString());

  const query = params.toString();
  return request(withExplicitOrgId(`/scheduled-jobs/${id}/logs${query ? `?${query}` : ''}`, orgId));
};

/**
 * Get single execution log detail
 */
export const getScheduledJobLogById = async (
  jobId: string,
  logId: string,
  orgId?: string | number | null
): Promise<any> => request(withExplicitOrgId(`/scheduled-jobs/${jobId}/logs/${logId}`, orgId));

/**
 * Test data source configuration and get sample data
 */
export const testDataSource = async (
  dataSource: any,
  orgId?: string | number | null,
  /** For a saved job: hidden values in `dataSource` are filled from it. */
  jobId?: string
): Promise<{
  success: boolean;
  message: string;
  recordsFetched?: number;
  sampleData?: any;
  limitedRecords?: boolean;
  error?: string;
  details?: any;
}> =>
  request(withExplicitOrgId('/scheduled-jobs/test-datasource', orgId), {
    method: 'POST',
    body: JSON.stringify({ dataSource, jobId }),
  });

/**
 * Bulk import events from file upload
 */
export const bulkImportEvents = async (
  file: File,
  dryRun = false,
  continueOnError = true
): Promise<{
  success: boolean;
  summary: {
    total: number;
    successful: number;
    failed: number;
    duplicates: number;
  };
  results: {
    successful: any[];
    failed: any[];
    duplicates: any[];
  };
  parseErrors?: any[];
}> => {
  const formData = new FormData();
  formData.append('file', file);

  const params = new URLSearchParams();
  params.set('dryRun', dryRun.toString());
  params.set('continueOnError', continueOnError.toString());

  const response = await fetch(`${API_BASE_URL}/events/import?${params.toString()}`, {
    method: 'POST',
    headers: buildAuthHeadersNoContentType(),
    body: formData,
  });

  if (!response.ok) {
    const error = await safeParseResponse(response);
    throw new APIError(error.error || 'Import failed', response.status, error.code, error);
  }

  return safeParseResponse(response);
};

/**
 * Bulk import events from JSON data
 */
export const bulkImportEventsJSON = async (
  events: any[],
  dryRun = false,
  continueOnError = true
): Promise<{
  success: boolean;
  summary: {
    total: number;
    successful: number;
    failed: number;
    duplicates: number;
  };
  results: {
    successful: any[];
    failed: any[];
    duplicates: any[];
  };
  parseErrors?: any[];
}> => {
  const params = new URLSearchParams();
  params.set('dryRun', dryRun.toString());
  params.set('continueOnError', continueOnError.toString());

  return request(`/events/import?${params.toString()}`, {
    method: 'POST',
    body: JSON.stringify({ events }),
  });
};

/**
 * Download import template in specified format
 */
export const downloadImportTemplate = (format: 'csv' | 'json' | 'xlsx') => {
  const url = `${API_BASE_URL}/events/import/template?format=${format}`;
  window.open(url, '_blank');
};

// ============================================
// USER ACTIVITY TRACKING API
// ============================================

export interface UserActivity {
  _id: string;
  timestamp: string;
  event: string;
  category: string;
  userId: string;
  userEmail: string;
  userRole: string;
  orgId: number;
  page: string | null;
  feature: string | null;
  action: string | null;
  target: any;
  changes: {
    before: any;
    after: any;
  } | null;
  duration: number | null;
  ipAddress: string | null;
  userAgent: string | null;
  success: boolean;
  errorMessage: string | null;
  metadata: Record<string, any>;
  sessionId: string | null;
  date: string;
  hour: number;
}

export interface UserActivityStats {
  totalActivities: number;
  uniqueUsers: number;
  eventsByType: Array<{ event: string; count: number }>;
  activitiesByCategory: Array<{ category: string; count: number }>;
  topPages: Array<{ page: string; count: number }>;
  topFeatures: Array<{ feature: string; count: number }>;
  hourlyActivity: Array<{ hour: number; count: number }>;
}

/**
 * Query user activities with filters
 */
export const getUserActivities = async (params: {
  startDate?: string;
  endDate?: string;
  userId?: string;
  event?: string;
  category?: string;
  orgId?: number;
  page?: number;
  feature?: string;
  success?: boolean;
  search?: string;
  limit?: number;
}): Promise<{ activities: UserActivity[]; pagination: any }> => {
  const queryParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      queryParams.append(key, String(value));
    }
  });

  return request(`/admin/audit/activities?${queryParams.toString()}`);
};

/**
 * Get user activity statistics
 */
export const getUserActivityStats = async (params: {
  startDate?: string;
  endDate?: string;
  userId?: string;
  orgId?: number;
}): Promise<UserActivityStats> => {
  const queryParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      queryParams.append(key, String(value));
    }
  });

  return request(`/admin/audit/activities/stats?${queryParams.toString()}`);
};

/**
 * Get user session timeline
 */
export const getUserSessions = async (
  userId: string,
  params?: { startDate?: string; endDate?: string }
): Promise<{ userId: string; sessions: any[]; totalSessions: number }> => {
  const queryParams = new URLSearchParams();
  if (params?.startDate) queryParams.append('startDate', params.startDate);
  if (params?.endDate) queryParams.append('endDate', params.endDate);

  return request(`/admin/audit/activities/sessions/${userId}?${queryParams.toString()}`);
};

/**
 * Get available activity event types
 */
export const getActivityEvents = async (): Promise<{ events: string[] }> => {
  return request('/admin/audit/activity-events');
};

/**
 * Get available activity categories
 */
export const getActivityCategories = async (): Promise<{ categories: string[] }> => {
  return request('/admin/audit/activity-categories');
};

/**
 * Admin Audit Logs (for tracking admin actions, not user activities)
 */

export interface AuditLog {
  _id: string;
  timestamp: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  userId?: string;
  userEmail?: string;
  userRole?: string;
  orgId?: number;
  changes?: {
    before?: any;
    after?: any;
  };
  metadata?: Record<string, any>;
  ipAddress?: string;
  userAgent?: string;
  success: boolean;
  errorMessage?: string;
}

export interface AuditStats {
  totalLogs: number;
  failedActions: number;
  successRate: string;
  actionsByType: Array<{ action: string; count: number }>;
  topUsers: Array<{ userId: string; userEmail: string; count: number }>;
}

/**
 * Get admin audit logs
 */
export const getAdminAuditLogs = async (params: {
  startDate?: string;
  endDate?: string;
  userId?: string;
  action?: string;
  resourceType?: string;
  orgId?: number;
  success?: boolean;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<{ logs: AuditLog[]; pagination: any }> => {
  const queryParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      queryParams.append(key, String(value));
    }
  });

  return request(`/admin/audit/logs?${queryParams.toString()}`);
};

/**
 * Get admin audit log statistics
 */
export const getAdminAuditStats = async (params: { startDate?: string; endDate?: string }): Promise<AuditStats> => {
  const queryParams = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      queryParams.append(key, String(value));
    }
  });

  return request(`/admin/audit/stats?${queryParams.toString()}`);
};

export const getAdminAuditActionTypes = async (): Promise<string[]> => {
  const response = await request<{ actionTypes: string[] }>('/admin/audit/action-types');
  return response.actionTypes;
};

export const getAdminAuditResourceTypes = async (): Promise<string[]> => {
  const response = await request<{ resourceTypes: string[] }>('/admin/audit/resource-types');
  return response.resourceTypes;
};

/**
 * Export audit logs (system audit logs, not admin audit logs)
 */
export const exportAuditLogs = async (params: {
  format: 'json' | 'csv';
  startDate?: string;
  endDate?: string;
  action?: string;
  resourceType?: string;
  success?: boolean;
  search?: string;
}, options?: LogExportOptions): Promise<void> => {
  const response = await fetch(`${API_BASE_URL}/admin/audit/export`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...buildAuthHeaders(),
    },
    body: JSON.stringify({ ...params, async: true }),
  });
  await handleLogExportResponse(response, `audit-logs-${new Date().toISOString().slice(0, 10)}.${params.format}`, options);
};

// ---------------------------------------------------------------------------
// Event Source Configuration
// ---------------------------------------------------------------------------

export interface ColumnMeta {
  name: string;
  type: string;
  nullable: boolean;
  key: string | null;
  default: any;
}

export interface EventSourceConfig {
  orgId: number;
  type: 'mysql' | 'kafka' | 'http_push' | 'hl7_mllp';
  config: Record<string, any>;
  isActive: boolean;
  updatedAt?: string;
  createdAt?: string;
}

export interface EventSourceTestResult {
  success: boolean;
  message?: string;
  // Failure fields
  code?: string;
  error?: string;
  hint?: string;
  // MySQL success fields
  tableColumns?: string[];
  columnMeta?: ColumnMeta[];
  columnTypes?: Record<string, string>;
  validatedMapping?: Record<string, { column: string; found: boolean; type?: string | null }>;
  sampleEvent?: Record<string, any> | null;
  // Kafka success fields
  topicExists?: boolean | null;
  topicMeta?: { name: string; partitions: number } | null;
  availableTopics?: string[];
}

export interface EventSourceColumnsResult {
  success: boolean;
  table?: string;
  columns?: ColumnMeta[];
  code?: string;
  error?: string;
  hint?: string;
}

/**
 * Get the event source configuration for an org.
 * Throws APIError with statusCode 404 if not configured yet.
 */
export const getEventSourceConfig = async (orgId: number): Promise<EventSourceConfig> =>
  request(`/event-sources/${orgId}`);

/**
 * Create or update the event source configuration for an org.
 */
export const upsertEventSourceConfig = async (
  orgId: number,
  payload: { type: string; config: Record<string, any> }
): Promise<EventSourceConfig> => request(`/event-sources/${orgId}`, { method: 'PUT', body: JSON.stringify(payload) });

/**
 * Deactivate (soft-delete) the event source configuration for an org.
 */
export const deleteEventSourceConfig = async (orgId: number): Promise<{ success: boolean }> =>
  request(`/event-sources/${orgId}`, { method: 'DELETE' });

/**
 * Test an event source configuration without saving it.
 * Always returns { success: boolean, ... } — never throws for connection failures.
 */
export const testEventSourceConnection = async (
  type: string,
  config: Record<string, any>
): Promise<EventSourceTestResult> =>
  request('/event-sources/test', { method: 'POST', body: JSON.stringify({ type, config }) });

/**
 * Discover table columns for an org's saved event source configuration.
 */
export const getEventSourceColumns = async (orgId: number): Promise<EventSourceColumnsResult> =>
  request(`/event-sources/${orgId}/columns`);

// ---------------------------------------------------------------------------
// Admin MySQL shared pool
// ---------------------------------------------------------------------------

export interface MysqlPoolConfig {
  host: string;
  port?: number;
  user: string;
  password: string;
  database: string;
  connectionLimit?: number;
  queueLimit?: number;
}

export const getAdminMysqlPool = async (): Promise<{ config: MysqlPoolConfig; isConfigured: boolean }> =>
  request('/admin/mysql-pool');

export const updateAdminMysqlPool = async (config: MysqlPoolConfig): Promise<{ success: boolean; message: string }> =>
  request('/admin/mysql-pool', { method: 'PUT', body: JSON.stringify(config) });

export const testAdminMysqlPool = async (config: MysqlPoolConfig): Promise<EventSourceTestResult> =>
  request('/admin/mysql-pool/test', { method: 'POST', body: JSON.stringify(config) });

// ---------------------------------------------------------------------------
// Admin Storage Stats
// ---------------------------------------------------------------------------

export interface CollectionStat {
  name: string;
  label: string;
  count: number;
  dataSize: number;
  storageSize: number;
  indexSize: number;
  totalSize: number;
  avgObjSize: number;
  percentOfTotal: number;
}

export interface StorageStats {
  db: {
    dataSize: number;
    storageSize: number;
    indexSize: number;
    objects: number;
    collections: number;
    avgObjSize: number;
  };
  collections: CollectionStat[];
  /** true when the caller is ORG_ADMIN — storage sizes are platform-wide, counts are org-scoped */
  isOrgView?: boolean;
  generatedAt: string;
}

export const getAdminStorageStats = async (): Promise<StorageStats> => request('/admin/storage-stats');

// ---------------------------------------------------------------------------
// Super-admin instance settings
// ---------------------------------------------------------------------------

export interface InstanceSetting {
  key: string;
  label: string;
  type: string;
  applies: 'live' | 'restart';
  value: string | number | boolean | string[] | null;
  isSecret: boolean;
  description?: string;
  min?: number;
  max?: number;
  /** The choices of a setting of type `enum`. */
  values?: string[];
  defaultValue?: InstanceSetting['value'];
  /** Saved, but the running gateway still uses the old value until it restarts. */
  awaitsRestart?: boolean;
}

export interface InstanceSettingChange { key: string; label: string; from: InstanceSetting['value']; to: InstanceSetting['value'] }
export interface SettingsFileSummary { organizationsCreated: number; organizationsOverwritten: number; integrationsCreated: number; integrationsOverwritten: number }

export const getInstanceSettings = async (): Promise<{ settings: InstanceSetting[] }> =>
  request('/admin/instance-settings');
export interface SignInProvider {
  id: string; type: 'google' | 'microsoft' | 'github' | 'oidc'; label: string; issuerUrl?: string; directoryId?: string;
  clientId: string; clientSecret: string; allowedDomains: string[]; enabled: boolean; order: number;
  autoJoinRules: Array<{ id?: string; domain: string; orgId: number; role: string }>; readOnly?: boolean;
}
export const getSignInProviders = async (): Promise<{ providers: SignInProvider[]; callbackUrl: string }> => request('/admin/instance-settings/providers');
export const saveSignInProvider = async (provider: Partial<SignInProvider>): Promise<{ provider: SignInProvider }> =>
  request(`/admin/instance-settings/providers${provider.id ? `/${encodeURIComponent(provider.id)}` : ''}`, { method: provider.id ? 'PUT' : 'POST', body: JSON.stringify(provider) });
export const deleteSignInProvider = async (id: string): Promise<void> => request(`/admin/instance-settings/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const updateInstanceSetting = async (key: string, value: unknown): Promise<{ setting: InstanceSetting }> =>
  request(`/admin/instance-settings/${encodeURIComponent(key)}`, { method: 'PUT', body: JSON.stringify({ value }) });
export const resetInstanceSetting = async (key: string): Promise<{ setting: InstanceSetting }> =>
  request(`/admin/instance-settings/${encodeURIComponent(key)}`, { method: 'DELETE' });
export const getInstanceSettingHistory = async (key: string): Promise<{ history: Array<Record<string, unknown>> }> =>
  request(`/admin/instance-settings/${encodeURIComponent(key)}/history`);
export const getInstanceVersion = async (): Promise<{ version: string; commit: string | null; latest: string | null; updateAvailable: boolean | null; updateCheck: string }> =>
  request('/admin/instance-settings/meta/version');
export const createInstanceBackup = async (passphrase: string): Promise<Record<string, unknown>> =>
  request('/admin/instance-settings/backup/export', { method: 'POST', body: JSON.stringify({ passphrase }) });
export const previewInstanceBackup = async (passphrase: string, backup: unknown): Promise<{ summary: SettingsFileSummary & { settings: number }; settingChanges: InstanceSettingChange[] }> =>
  request('/admin/instance-settings/backup/preview', { method: 'POST', body: JSON.stringify({ passphrase, backup }) });
export const restoreInstanceBackup = async (passphrase: string, backup: unknown): Promise<{ summary: SettingsFileSummary & { settingsOverwritten: number } }> =>
  request('/admin/instance-settings/backup/restore', { method: 'POST', body: JSON.stringify({ passphrase, backup, confirm: true }) });

export interface ComponentsAvailability { enabled: boolean; backupsEnabled: boolean; clickhouseEnabled: boolean }
export type ComponentAction = 'status' | 'clickhouse.enable' | 'clickhouse.disable' | 'clickhouse.rebuild' | 'backups.on' | 'backups.off' | 'backups.run' | 'backups.list' | 'update.check' | 'update.apply' | 'restart.backend' | 'restart.stage-runner' | 'restart.clickhouse' | 'restart.mongodb' | 'reset-demo-data' | 'fix.stage-runner-memory';
export const getComponentsAvailability = async (): Promise<ComponentsAvailability> => request('/admin/components/availability');
export const runComponentAction = async <T = Record<string, unknown>>(action: ComponentAction, confirmation?: string, params?: Record<string, string>): Promise<{ ok: true; action: ComponentAction; result: T }> =>
  request('/admin/components/action', { method: 'POST', body: JSON.stringify({ action, ...(confirmation ? { confirmation } : {}), ...(params ? { params } : {}) }) });
export const downloadComponentBackup = async (name: string): Promise<Blob> => {
  const response = await fetchWithTimeout(`${API_BASE_URL}/admin/components/backups/${encodeURIComponent(name)}/download`, { headers: buildAuthHeadersNoContentType() }, 15 * 60 * 1000);
  if (!response.ok) {
    const payload = await safeParseResponse(response);
    throw new APIError(payload?.error || 'Backup download failed', response.status, payload?.code, payload?.details);
  }
  return response.blob();
};

// ---------------------------------------------------------------------------
// System Status
// ---------------------------------------------------------------------------

export interface SystemStatusAlertCount {
  critical: number;
  warning: number;
  total: number;
}

export interface SystemStatusWorker {
  workerName: string;
  displayName: string;
  enabled: boolean;
  running: boolean;
  alive: boolean;
  status: string;
  thresholdMs?: number | null;
  intervalMs?: number | null;
  lastHeartbeat?: string | null;
  timeSinceLastMs?: number | null;
  startedAt?: string | null;
  stoppedAt?: string | null;
  lastRunStartedAt?: string | null;
  lastRunFinishedAt?: string | null;
  lastSuccessAt?: string | null;
  lastErrorAt?: string | null;
  lastErrorMessage?: string | null;
  meta?: Record<string, any>;
}

export interface SystemStatusAdapter {
  orgId: number;
  sourceType: string;
  configHash?: string;
  configOrigin?: string;
  name: string;
  adapterName?: string;
  running?: boolean;
  connectionStatus?: string;
  connectionProbe?: { ok: boolean; responseTimeMs?: number; error?: string } | null;
  topic?: string;
  groupId?: string;
  clientId?: string;
  brokers?: string[];
  reconnecting?: boolean;
  connected?: boolean;
  reconnectAttempt?: number;
  lastReconnectReason?: string | null;
  lastBackoffMs?: number | null;
  nextReconnectAt?: string | null;
  lastConnectAt?: string | null;
  lastDisconnectAt?: string | null;
  lastMessageAt?: string | null;
  lastErrorAt?: string | null;
  lastErrorMessage?: string | null;
  lastOffset?: string | null;
  lastTopic?: string | null;
  lastPartition?: number | null;
  table?: string;
  polling?: boolean;
  pollIntervalMs?: number;
  batchSize?: number;
  pollCount?: number;
  lastPollStartedAt?: string | null;
  lastPollFinishedAt?: string | null;
  lastSuccessAt?: string | null;
  lastRowsFetched?: number;
  lastCheckpoint?: number | string | null;
  consecutiveErrors?: number;
  filters?: {
    orgUnitIds?: string[];
    eventTypes?: string[];
  };
  mode?: string;
  note?: string;
  statusError?: string;
}

export interface SystemStatusOrganizationRow {
  orgId: number;
  name: string;
  code?: string | null;
  status: string;
  alertCount: SystemStatusAlertCount;
  summary: {
    deliveries24h: number;
    successRate24h: number;
    failed24h: number;
    pendingCount: number;
    retryingCount: number;
    p95ResponseTimeMs: number;
  };
  eventSources: {
    configured: boolean;
    sourceType: string | null;
    state: string;
    adapterStatus: string | null;
    summary: Record<string, number>;
  };
}

export interface SystemStatusResponse {
  timestamp: string;
  scope?: 'org' | 'global';
  orgId: number | null;
  overall: {
    status: string;
    alertCount: SystemStatusAlertCount;
    summary: {
      deliveries24h: number;
      successRate24h: number;
      failed24h: number;
      pendingCount: number;
      retryingCount: number;
      p95ResponseTimeMs: number;
    };
  };
  globalSummary?: {
    organizationCount: number;
    organizationStatusCounts: Record<string, number>;
    eventSourceConfiguredCount: number;
    eventSourceNotConfiguredCount: number;
  };
  organizations?: SystemStatusOrganizationRow[];
  process: {
    appVersion: string;
    pid: number;
    nodeVersion: string;
    platform: string;
    arch: string;
    environment: string;
    startedAt: string;
    uptime: {
      uptime?: number;
      formatted?: string;
      [key: string]: any;
    } | null;
    memory: {
      stats: Record<string, any>;
      report: Record<string, any>;
    };
    host: {
      hostname: string;
      loadAverage: number[];
      totalMemoryBytes: number;
      freeMemoryBytes: number;
    };
    mysql: {
      available: boolean;
      status: string;
    };
  };
  processLifecycle: {
    current: {
      status: string;
      pid: number;
      startedAt: string | null;
      updatedAt: string | null;
      stoppedAt: string | null;
      reason: string | null;
      allowNaturalExit: boolean;
      naturalExitExpected: boolean;
      error: {
        name: string;
        message: string | null;
      } | null;
    };
    abruptRestart: {
      detected: boolean;
      detectedAt: string | null;
      previousPid: number | null;
      previousStatus: string | null;
      previousStartedAt: string | null;
      previousUpdatedAt: string | null;
      previousReason: string | null;
      error?: string;
    };
  };
  workers: {
    summary: {
      total: number;
      healthy: number;
      stale: number;
      stopped: number;
      disabled: number;
    };
    items: SystemStatusWorker[];
  };
  traffic: {
    deliveries: Record<string, number>;
    inboundEvents: Record<string, number>;
    directionMixLast60m: Record<string, number>;
  };
  backlogs: {
    pendingDeliveries: Record<string, number>;
    dlq: Record<string, number>;
    scheduledIntegrations: Record<string, number>;
  };
  scheduledJobs: {
    summary: {
      total: number;
      active: number;
      inactive: number;
      cron: number;
      interval: number;
    };
    worker: {
      running: boolean;
      loadedTasks: number;
    };
    recentExecutions: Array<{
      integrationId: string;
      integrationName: string;
      status: string;
      startedAt: string | null;
      completedAt: string | null;
      durationMs: number;
      recordsFetched: number;
      correlationId: string | null;
    }>;
  };
  senderProfiles: {
    summary: {
      total: number;
      active: number;
      inactive: number;
      defaultCount: number;
      organizationCount?: number;
      providers: Record<string, number>;
    };
    defaultProfile: {
      id: string;
      orgId: number;
      key: string | null;
      name: string;
      fromEmail: string | null;
      aliases: string[];
      provider: string;
      isDefault: boolean;
      isActive: boolean;
      createdAt: string | null;
      updatedAt: string | null;
    } | null;
    items: Array<{
      id: string;
      orgId: number;
      key: string | null;
      name: string;
      fromEmail: string | null;
      aliases: string[];
      provider: string;
      isDefault: boolean;
      isActive: boolean;
      createdAt: string | null;
      updatedAt: string | null;
    }>;
  };
  eventSources: {
    manager: {
      adapterCount: number;
      lastSyncStartedAt: string | null;
      lastSyncFinishedAt: string | null;
      lastSyncErrorAt: string | null;
      lastSyncErrorMessage: string | null;
    };
    configuration: {
      configured: boolean;
      sourceType: string | null;
      configOrigin: string | null;
      state: string;
      error: Record<string, any> | null;
    };
    summary: Record<string, number>;
    orgAdapters: SystemStatusAdapter[];
  };
  logs: {
    directory: string;
    app: {
      status: string;
      found: boolean;
      fileName?: string | null;
      modifiedAt?: string | null;
      ageSeconds?: number | null;
      sizeBytes?: number | null;
      path?: string;
      error?: string;
    };
    access: {
      status: string;
      found: boolean;
      fileName?: string | null;
      modifiedAt?: string | null;
      ageSeconds?: number | null;
      sizeBytes?: number | null;
      path?: string;
      error?: string;
    };
  };
  alerts: Array<{
    type: string;
    severity: string;
    message: string;
    [key: string]: any;
  }>;
  checks: Record<string, any>;
}

export const getSystemStatus = async (orgId?: number | null): Promise<SystemStatusResponse> =>
  request(orgId && orgId > 0 ? `/system-status?orgId=${orgId}` : '/system-status');

/** The authenticated request helper, for feature-specific API modules (services/stages-api.ts). */
export { request as apiRequest };

// ── Delivery trace (GET /logs/:id/trace) ────────────────────────────────────
// The step × attempt tree of one delivery: every step of every attempt, with the
// HTTP call it made, its script logs and its result. Built by backend
// src/stages/trace.js; the log screen renders it instead of inferring.

export interface TraceCall {
  id: number;
  at: string | null;
  method: string | null;
  url: string | null;
  finalUrl: string | null;
  requestHeaders: Record<string, string> | null;
  requestBody: unknown;
  requestBodyCut: string | null;
  statusCode: number | null;
  responseHeaders: Record<string, string> | null;
  responseBody: unknown;
  responseBodyCut: string | null;
  durationMs: number | null;
  error: { code?: string; message?: string } | null;
  redirects: Array<Record<string, unknown>> | null;
  bodiesOmitted: string | null;
}

export interface TraceLogLine {
  level: string;
  at: string | null;
  message: string;
}

export interface TraceStep {
  runId: string | null;
  stepId: string;
  name: string;
  hook: string | null;
  runner: string | null;
  effect: string | null;
  seq: number | null;
  attempt: number;
  executionAttempt: number;
  isRetry: boolean;
  status: string;
  outcome: string | null;
  startedAt: string | null;
  durationMs: number | null;
  reason: string | null;
  errorCode: string | null;
  error: string | null;
  result: { status: string | null; done: boolean; data: Record<string, unknown> | null } | null;
  kept: Record<string, unknown> | null;
  logs: TraceLogLine[];
  logsOmitted: number;
  calls: TraceCall[];
  callsOmitted: number;
}

export interface TraceAttempt {
  attempt: number;
  status: string;
  startedAt: string | null;
  durationMs: number | null;
  responseStatus: number | null;
  errorMessage: string | null;
  steps: TraceStep[];
}

export interface DeliveryTrace {
  delivery: {
    id: string | null;
    traceId: string | null;
    status: string;
    integrationId: string | null;
    integrationName: string | null;
    eventName: string | null;
    direction: string;
    triggerType: string | null;
    startedAt: string | null;
    durationMs: number | null;
    attemptCount: number;
    responseStatus: number | null;
    errorMessage: string | null;
    errorCategory: string | null;
  };
  scheduling: {
    scheduledFor: string | null;
    scheduledAt: string | null;
    cancelledAt: string | null;
    movedAt: string | null;
    reason: string | null;
    triggerType: string | null;
  } | null;
  attempts: TraceAttempt[];
}

export const getDeliveryTrace = async (logId: string): Promise<DeliveryTrace> => {
  const response = await request<{ success: boolean; data: DeliveryTrace }>(`/logs/${logId}/trace`);
  return response.data;
};

// ── Integration health (GET /outbound-integrations/health) ──────────────────
// Failing, silent, auth-broken, never or ok, read from the delivery-log window.
export interface IntegrationHealth {
  integrationId: string;
  status: 'ok' | 'failing' | 'silent' | 'auth-broken' | 'never';
  attempts7d: number;
  failures7d: number;
  attempts24h: number;
  failures24h: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  silenceHours: number | null;
  reason: string | null;
}

export const getIntegrationHealth = async (): Promise<IntegrationHealth[]> => {
  const response = await request<{ integrations: IntegrationHealth[] }>('/outbound-integrations/health');
  return response?.integrations || [];
};

/** Ask the partner whether this integration's credential is still accepted. */
export interface CredentialProbe {
  outcome: 'ok' | 'credential-refused' | 'reachable' | 'partner-error' | 'unreachable';
  statusCode: number | null;
  durationMs: number;
  message: string;
  errorCode?: string | null;
  record: {
    calls: Array<{
      id: number;
      method: string;
      url: string;
      requestHeaders?: Record<string, string>;
      statusCode?: number | null;
      responseBody?: unknown;
      durationMs?: number | null;
      error?: { code?: string; message?: string } | null;
    }>;
    error?: string;
  } | null;
}

export const probeIntegrationCredential = async (id: string): Promise<CredentialProbe> =>
  request<CredentialProbe>(`/outbound-integrations/${id}/canary`, { method: 'POST' });

// ---------------------------------------------------------------------------
// Backups (super admin)
// ---------------------------------------------------------------------------

export interface BackupDestination {
  type: string;
  path?: string;
  bucket?: string;
  region?: string;
  prefix?: string;
  endpoint?: string | null;
  accessKeyId?: string;
  /** Sent only when a new one is typed; the server never returns it. */
  secretAccessKey?: string;
  /** Azure: the storage account and the container in it. */
  account?: string;
  container?: string;
  /** Azure's secret, also sent only when a new one is typed. */
  accountKey?: string;
  hasSecretKey?: boolean;
}

export interface BackupSettings {
  enabled: boolean;
  timeOfDay: string;
  destination: BackupDestination;
  keepStateCopies: number;
  keepLogDays: number;
  restoreCheck: boolean;
  logRetentionDays: number | null;
}

export interface BackupRestorePoint {
  name: string;
  bytes: number;
  modifiedAt: string;
}

export interface BackupRestore {
  _id: string;
  startedAt: string;
  target: string;
  live: boolean;
  status: 'running' | 'ok' | 'failed';
  error?: string;
  files: { name: string; docs: Record<string, number> }[];
}

export interface LogCleanupPreview {
  days: number;
  olderThan: string;
  counts: Record<string, number>;
  total: number;
}

export interface BackupRunItem {
  kind: 'state' | 'slice' | 'baseline';
  name: string;
  bytes: number;
  check?: { ok: boolean; message: string };
}

export interface BackupRun {
  _id: string;
  startedAt: string;
  finishedAt?: string;
  trigger: 'schedule' | 'manual';
  status: 'running' | 'ok' | 'warning' | 'failed' | 'skipped';
  error?: string;
  items: BackupRunItem[];
}

export interface BackupOverview {
  settings: BackupSettings;
  destinationTypes: string[];
  /** Minutes the server's clock is ahead of UTC. */
  serverUtcOffsetMinutes?: number;
  running: boolean;
  nextRunAt: string | null;
  lastResult: { status: string; at: string; error?: string } | null;
  runs: BackupRun[];
  restorePoints: BackupRestorePoint[];
  /** Why the backup storage could not be read, if it could not. */
  destinationError?: string | null;
  restores: BackupRestore[];
  cleanups: { _id: string; at: string; days: number; deleted: Record<string, number> }[];
  alertOrgId?: number | null;
}

export const getBackups = async (): Promise<BackupOverview> => request('/admin/backups');

export const updateBackupSettings = async (settings: Partial<BackupSettings>): Promise<{ settings: BackupSettings }> =>
  request('/admin/backups/settings', { method: 'PUT', body: JSON.stringify(settings) });

export const testBackupDestination = async (
  destination: BackupSettings['destination']
): Promise<{ ok: boolean; message: string; freeBytes?: number }> =>
  request('/admin/backups/test-destination', { method: 'POST', body: JSON.stringify({ destination }) });

export const runBackupNow = async (): Promise<{ started: boolean; message: string }> =>
  request('/admin/backups/run', { method: 'POST' });

export const restoreBackup = async (options: { live: boolean }): Promise<{ started: boolean; message: string }> =>
  request('/admin/backups/restore', {
    method: 'POST',
    body: JSON.stringify(options.live ? { live: true, confirm: true } : {}),
  });

export const removeRestorePreview = async (): Promise<{ removed: boolean }> =>
  request('/admin/backups/restore/preview', { method: 'DELETE' });

export const getLogCleanupPreview = async (): Promise<{ preview: LogCleanupPreview | null }> =>
  request('/admin/backups/cleanup/preview');

export const runLogCleanup = async (): Promise<{ cleanup: { deleted: Record<string, number> } }> =>
  request('/admin/backups/cleanup/run', { method: 'POST' });

// ---------------------------------------------------------------------------
// Updates (super admin)
// ---------------------------------------------------------------------------

export interface UpdateVersion {
  sha: string | null;
  subject?: string | null;
  date?: string | null;
}

export interface UpdateStep {
  name: 'fetch' | 'backup' | 'files' | 'build' | 'restart' | 'health';
  status: 'running' | 'done' | 'failed';
  at: string;
}

export interface UpdatesOverview {
  installed: boolean;
  busy: boolean;
  stalled: boolean;
  state?: 'idle' | 'checking' | 'applying' | 'restarting' | 'succeeded' | 'rolled_back' | 'failed';
  action?: 'check' | 'apply' | 'restart';
  step?: string | null;
  steps?: UpdateStep[];
  message?: string | null;
  error?: string | null;
  checkError?: string | null;
  current?: UpdateVersion | null;
  latest?: UpdateVersion | null;
  behind?: number | null;
  commits?: { sha: string; subject: string; date: string }[];
  checkedAt?: string;
  finishedAt?: string | null;
  branch?: string;
}

export const getUpdates = async (): Promise<UpdatesOverview> => request('/admin/updates');

export const checkForUpdates = async (): Promise<{ requested: boolean; id: string }> =>
  request('/admin/updates/check', { method: 'POST', body: JSON.stringify({}) });

export const applyUpdate = async (target: string): Promise<{ requested: boolean; id: string }> =>
  request('/admin/updates/apply', { method: 'POST', body: JSON.stringify({ target }) });

export const restartGateway = async (): Promise<{ requested: boolean; id: string }> =>
  request('/admin/updates/restart', { method: 'POST', body: JSON.stringify({}) });

export const getUpdateLog = async (): Promise<{ lines: string[] }> => request('/admin/updates/log');

// ---------------------------------------------------------------------------
// Health check (post-restart check, super admin)
// ---------------------------------------------------------------------------

export interface HealthCheckLine {
  name: string;
  ok: boolean;
  detail: string;
}

export interface HealthCheckRun {
  _id: string;
  startedAt: string;
  finishedAt?: string;
  status: 'passed' | 'failed';
  paused?: boolean;
  by?: string;
  checks: HealthCheckLine[];
}

export const getHealthCheckRuns = async (): Promise<{ running: boolean; runs: HealthCheckRun[] }> =>
  request('/admin/health-check');

export const runHealthCheck = async (): Promise<{ run?: HealthCheckRun; running?: boolean; id?: string }> =>
  request('/admin/health-check/run', { method: 'POST', body: JSON.stringify({}) });

// ---- Background activity (issue #39) ----
import type { OperationRecord } from '../features/activity/activityState';

/** Background activity, always with both lists so the shell and the activity centre never crash on a partial answer. */
export const listOperations = async (): Promise<{ running: OperationRecord[]; recent: OperationRecord[]; asOf?: string }> => {
  const raw = (await request('/operations')) as Partial<{ running: OperationRecord[]; recent: OperationRecord[]; asOf: string }> | null;
  return {
    ...(raw ?? {}),
    running: Array.isArray(raw?.running) ? raw.running : [],
    recent: Array.isArray(raw?.recent) ? raw.recent : [],
  };
};

export const cancelOperation = async (id: string): Promise<{ cancelled: boolean; done: number | null; total: number | null }> =>
  request(`/operations/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
