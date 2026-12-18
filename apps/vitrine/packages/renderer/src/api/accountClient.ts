import { getApiBase } from './vitrineClient';

export interface AuthStatusPayload {
  ok: boolean;
  accounts_initialized: boolean;
  setup_required: boolean;
  local_setup_allowed: boolean;
  auth_mode: 'accounts' | 'legacy' | 'local_open' | 'unconfigured' | string;
  legacy_token_configured: boolean;
}

export interface AuthMePayload {
  ok: boolean;
  authenticated: boolean;
  account: {
    id: string;
    handle: string;
    display_name: string;
    avatar: string;
    role: string;
    status?: string;
  };
  device?: { id: string; name: string; platform: string };
  role?: string;
  session_id?: string;
}

export interface AccountRequestError extends Error {
  status?: number;
  code?: string;
}

async function request<T>(path: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
  const base = getApiBase();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...((init?.headers as Record<string, string>) || {}),
      },
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.error || data?.message || `HTTP ${res.status}`) as AccountRequestError;
      err.status = res.status;
      err.code = data?.code;
      throw err;
    }
    return data as T;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      const timeoutErr = new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s)`) as AccountRequestError;
      timeoutErr.status = 0;
      throw timeoutErr;
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

export const accountClient = {
  getStatus: () => request<AuthStatusPayload>('/api/v2/auth/status', undefined, 8000),

  login: (handle: string, password: string, device: Record<string, unknown>) =>
    request<Record<string, any>>('/api/v2/auth/login', {
      method: 'POST',
      body: JSON.stringify({ handle, password, device }),
    }),

  refresh: (refreshToken: string) =>
    request<Record<string, any>>('/api/v2/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({ refresh_token: refreshToken }),
    }),

  logout: (payload: { refresh_token?: string; access_token?: string }) =>
    request<{ ok: boolean }>('/api/v2/auth/logout', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  me: (accessToken: string) =>
    request<AuthMePayload>('/api/v2/auth/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
    }),

  updateMe: (accessToken: string, patch: { display_name?: string; avatar?: string }) =>
    request<{ ok: boolean; account: AuthMePayload['account'] }>('/api/v2/me', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify(patch),
    }),

  getMyDevices: (accessToken: string) =>
    request<{ ok: boolean; devices: any[]; sessions: any[]; current_device_id: string }>('/api/v2/me/devices', {
      headers: { Authorization: `Bearer ${accessToken}` },
    }),

  revokeMySession: (accessToken: string, sessionId: string) =>
    request<{ ok: boolean }>(`/api/v2/me/sessions/${encodeURIComponent(sessionId)}/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}` },
      body: '{}',
    }),
};
