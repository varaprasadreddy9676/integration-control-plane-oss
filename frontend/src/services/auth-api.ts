import { getAuthToken } from '../utils/auth-storage';
import { resolveApiBase } from '../utils/api-base';

const API_BASE_URL = resolveApiBase(import.meta.env.VITE_API_BASE_URL);

export interface SsoConfig {
  providers: Array<{ id: string; type: 'google' | 'microsoft' | 'github' | 'oidc'; label: string }>;
}

let ssoConfigRequest: Promise<SsoConfig> | null = null;
const ssoExchangeRequests = new Map<string, Promise<LoginResponse>>();

export function getSsoConfig(): Promise<SsoConfig> {
  if (!ssoConfigRequest) {
    ssoConfigRequest = fetch(`${API_BASE_URL}/auth/sso/config`)
      .then((response) => handleResponse(response, 'Could not load sign-in options'))
      .then((result) => ({ providers: Array.isArray(result.providers) ? result.providers : [] }))
      .catch((error) => {
        // Forget the failure, so the next call asks again.
        ssoConfigRequest = null;
        throw error;
      });
  }
  return ssoConfigRequest;
}

export async function exchangeSsoCode(code: string): Promise<LoginResponse> {
  const existing = ssoExchangeRequests.get(code);
  if (existing) return existing;
  const pending = fetch(`${API_BASE_URL}/auth/sso/exchange`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  }).then((response) => handleResponse(response, 'SSO sign-in failed'));
  ssoExchangeRequests.set(code, pending);
  return pending;
}

export function getSsoStartUrl(providerId: string, redirect: string): string {
  return `${API_BASE_URL}/auth/sso/start?provider=${encodeURIComponent(providerId)}&redirect=${encodeURIComponent(redirect)}`;
}

export interface LoginResponse {
  accessToken: string;
  user: {
    id: string;
    email: string;
    role: string;
    orgId?: number | null;
    isActive?: boolean;
    isDemo?: boolean;
  };
  impersonatedBy?: string | null;
}

export interface MfaChallengeResponse {
  mfaRequired: true;
  mfaToken: string;
}

export interface MfaSetupChallengeResponse {
  mfaSetupRequired: true;
  /** False when the server does not allow going without it. */
  canSkip?: boolean;
  mfaToken: string;
}

export type LoginResult = LoginResponse | MfaChallengeResponse | MfaSetupChallengeResponse;

async function handleResponse(response: Response, defaultErrorMessage: string) {
  let data;
  const contentType = response.headers.get('content-type');
  const text = await response.text();

  if (text && contentType?.includes('application/json')) {
    try {
      data = JSON.parse(text);
    } catch (e) {
      data = text;
    }
  } else {
    data = text;
  }

  if (!response.ok) {
    if (typeof data === 'string') {
      throw new Error(`Server is unavailable. Please try again later. (${response.status})`);
    }
    throw new Error(data?.error || data?.message || defaultErrorMessage);
  }

  return data;
}

export async function login(email: string, password: string): Promise<LoginResult> {
  const response = await fetch(`${API_BASE_URL}/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ email, password })
  });

  return handleResponse(response, 'Login failed');
}

export async function getDemoLoginEnabled(): Promise<boolean> {
  const response = await fetch(`${API_BASE_URL}/auth/demo-login`);
  const data = await handleResponse(response, 'Could not check demo availability');
  return data.enabled === true;
}

export async function demoLogin(): Promise<LoginResponse> {
  const response = await fetch(`${API_BASE_URL}/auth/demo-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  });
  return handleResponse(response, 'Demo sign-in failed');
}

export async function changeMyPassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
  const response = await fetch(`${API_BASE_URL}/users/${encodeURIComponent(userId)}/password`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getAuthToken()}` },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  await handleResponse(response, 'Your password was not changed. Try again.');
}

export async function getMe(): Promise<LoginResponse> {
  const token = getAuthToken();
  if (!token) {
    throw new Error('Missing auth token');
  }
  const response = await fetch(`${API_BASE_URL}/auth/me`, {
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    }
  });
  
  return handleResponse(response, 'Failed to fetch profile');
}

export async function impersonate(orgId: number, role: 'ORG_ADMIN' | 'ORG_USER' = 'ORG_ADMIN') {
  const token = getAuthToken();
  if (!token) {
    throw new Error('Missing auth token');
  }
  const response = await fetch(`${API_BASE_URL}/auth/impersonate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ orgId, role })
  });
  
  return handleResponse(response, 'Impersonation failed') as Promise<LoginResponse>;
}
