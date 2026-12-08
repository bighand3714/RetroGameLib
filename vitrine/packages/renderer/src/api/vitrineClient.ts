import type {
  FrontendStatePayload,
  LibraryGameItem,
  LibraryPlatformSummary,
  LibrarySource,
  LibraryStatus,
  SyncJobItem,
} from '@vitrine/core';

export interface CatalogResponse {
  ok: boolean;
  offlineFallback?: boolean;
  scannedAt: string;
  libraryStatuses: Record<string, LibraryStatus>;
  platforms: LibraryPlatformSummary[];
  games: LibraryGameItem[];
}

export interface LaunchPrepareResponse {
  ok: boolean;
  mode?: 'local_direct' | 'nas_unc' | 'nas_cached' | 'nas_large_prompt';
  requiresConfirm?: boolean;
  launchPath?: string;
  sizeBytes?: number;
  note?: string;
  error?: string;
}

export interface ScreenScraperSourceStatus {
  ssid: string;
  devid: string;
  softname: string;
  has_sspassword: boolean;
  has_devpassword: boolean;
  configured: boolean;
  devMode: 'builtin' | 'custom';
}

const STORAGE_KEY_API_BASE = 'vitrine_api_base';

export function isAndroidStandaloneOrigin(): boolean {
  try {
    return window.location.hostname === 'appassets.vitrine.local';
  } catch {
    return false;
  }
}

export function getApiBase(): string {
  try {
    const bridged = (window as unknown as { VitrineAndroidBridge?: { getServerUrl?: () => string } })
      .VitrineAndroidBridge?.getServerUrl?.();
    if (typeof bridged === 'string') {
      return bridged.trim().replace(/\/+$/, '');
    }
    return localStorage.getItem(STORAGE_KEY_API_BASE) || '';
  } catch {
    return '';
  }
}

export function setApiBase(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    localStorage.setItem(STORAGE_KEY_API_BASE, clean);
  } catch {
    // ignore
  }
  try {
    (window as unknown as { VitrineAndroidBridge?: { setRemoteServerUrl?: (u: string) => void } })
      .VitrineAndroidBridge?.setRemoteServerUrl?.(clean);
  } catch {
    // ignore
  }
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const base = getApiBase();
  if (isAndroidStandaloneOrigin() && !base) {
    throw new Error('ANDROID_STANDALONE_OFFLINE');
  }
  const res = await fetch(`${base}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const vitrineClient = {
  getHealth: () => requestJson<{ ok: boolean; version: string; mode: string; gamesCount: number }>('/api/v2/health'),

  getCatalog: (forceScan = false) =>
    requestJson<CatalogResponse>(`/api/v2/library/catalog?scan=${forceScan ? '1' : '0'}`),

  getLibraries: () =>
    requestJson<{ ok: boolean; libraries: LibrarySource[]; scannedAt: string }>('/api/v2/libraries'),

  saveLibrary: (payload: Partial<LibrarySource> & { password?: string; token?: string }) =>
    requestJson<{ ok: boolean; library: LibrarySource; catalog: CatalogResponse }>('/api/v2/libraries', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteLibrary: (id: string) =>
    requestJson<{ ok: boolean; catalog: CatalogResponse }>(`/api/v2/libraries/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  testLibrary: (payload: Partial<LibrarySource> & { password?: string; token?: string }) =>
    requestJson<{ ok: boolean; online: boolean; writable: boolean; message: string }>('/api/v2/libraries/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  scanLibraries: () =>
    requestJson<CatalogResponse>('/api/v2/libraries/scan', { method: 'POST', body: '{}' }),

  setDefaultLocalLibrary: (id: string) =>
    requestJson<{ ok: boolean }>('/api/v2/libraries/default-local', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),

  getFrontendState: () =>
    requestJson<{ ok: boolean; state: FrontendStatePayload }>('/api/v2/frontend-state'),

  saveFrontendState: (patch: Partial<FrontendStatePayload>) =>
    requestJson<{ ok: boolean; state: FrontendStatePayload }>('/api/v2/frontend-state', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  clearLauncher: (rule: 'lt10' | 'after50' | 'all') =>
    requestJson<{ ok: boolean; removed: number; state: FrontendStatePayload }>('/api/v2/frontend-state/clear-launcher', {
      method: 'POST',
      body: JSON.stringify({ rule }),
    }),

  clearUnlockedConfigs: () =>
    requestJson<{ ok: boolean; cleared: number; state: FrontendStatePayload }>(
      '/api/v2/frontend-state/clear-unlocked-configs',
      { method: 'POST', body: '{}' }
    ),

  prepareLaunch: (gameKey: string, releaseId?: string, forceCache = false) =>
    requestJson<LaunchPrepareResponse>('/api/v2/launch/prepare', {
      method: 'POST',
      body: JSON.stringify({ gameKey, releaseId, forceCache }),
    }),

  startNasPull: (payload: { gameKeys?: string[]; platformId?: string; targetLibraryId?: string; includeVideo?: boolean }) =>
    requestJson<{ ok: boolean; jobId: string }>('/api/v2/sync/pull', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  removeLocalCopy: (gameKey: string) =>
    requestJson<{ ok: boolean; removed: number }>(`/api/v2/games/${encodeURIComponent(gameKey)}/local-copy`, {
      method: 'DELETE',
    }),

  scrapeGame: (gameKey: string) =>
    requestJson<{ ok: boolean; jobId: string }>('/api/v2/scrape/game', {
      method: 'POST',
      body: JSON.stringify({ gameKey }),
    }),

  getJobs: () => requestJson<{ ok: boolean; jobs: SyncJobItem[] }>('/api/v2/jobs'),

  getScreenScraperSource: () =>
    requestJson<{ ok: boolean; screenscraper: ScreenScraperSourceStatus }>('/api/v2/sources/screenscraper'),

  saveScreenScraperSource: (payload: {
    ssid?: string;
    sspassword?: string;
    devid?: string;
    devpassword?: string;
    softname?: string;
  }) =>
    requestJson<{ ok: boolean; screenscraper: ScreenScraperSourceStatus }>('/api/v2/sources/screenscraper', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  testScreenScraperSource: () =>
    requestJson<{ ok: boolean; user: Record<string, unknown> }>('/api/v2/sources/screenscraper/test', {
      method: 'POST',
      body: '{}',
    }),
};
