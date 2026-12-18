/**
 * 本机账户档案存储：一个设备上可以有多个账户档案，每个档案持有自己的会话。
 * Web 端暂存 localStorage；Electron 端后续可替换为系统安全存储桥接。
 */

export interface AuthAccount {
  id: string;
  handle: string;
  display_name: string;
  avatar: string;
  role: 'owner' | 'admin' | 'member' | string;
  status?: string;
}

export interface AuthProfile {
  /** 设备上的档案 id。当前实现直接使用账户 id，一个设备一个账户只保留一个档案。 */
  id: string;
  accountId: string;
  handle: string;
  displayName: string;
  avatar: string;
  role: string;
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: number;
  lastUsedAt: number;
  deviceId?: string;
  requiresLogin?: boolean;
  /** 本机称呼与头像可独立于云端资料（默认继承）。 */
  localName?: string;
  localAvatar?: string;
}

export interface AuthDevice {
  id: string;
  secret: string;
  name: string;
  platform: string;
  clientVersion: string;
}

export interface LoginResponse {
  ok: boolean;
  account: AuthAccount;
  device: {
    id: string;
    name?: string;
    platform?: string;
    client_version?: string;
    secret?: string;
    revoked?: boolean;
  };
  new_device?: boolean;
  access_token: string;
  refresh_token: string;
  expires_in?: number;
  access_expires_at?: string;
  refresh_expires_at?: string;
}

const PROFILES_KEY = 'vitrine_auth_profiles_v1';
const ACTIVE_PROFILE_KEY = 'vitrine_auth_active_profile_v1';
const DEVICE_KEY = 'vitrine_auth_device_v1';
const LEGACY_TOKEN_KEY = 'vitrine_api_token';
export const AUTH_EXPIRED_EVENT = 'vitrine:auth-expired';

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储不可用时仍保留内存/会话体验
  }
}

export function loadProfiles(): AuthProfile[] {
  const raw = readJson<unknown>(PROFILES_KEY, []);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is AuthProfile => Boolean(item && typeof item === 'object' && (item as AuthProfile).id))
    .map((item) => ({
      ...item,
      displayName: item.displayName || item.handle || item.accountId,
      avatar: item.avatar || '',
      accessToken: item.accessToken || '',
      refreshToken: item.refreshToken || '',
      accessExpiresAt: Number(item.accessExpiresAt || 0),
      lastUsedAt: Number(item.lastUsedAt || 0),
    }));
}

export function saveProfiles(profiles: AuthProfile[]): void {
  writeJson(PROFILES_KEY, profiles);
}

export function upsertProfile(profile: AuthProfile): AuthProfile[] {
  const profiles = loadProfiles();
  const index = profiles.findIndex((p) => p.id === profile.id);
  if (index >= 0) profiles[index] = { ...profiles[index], ...profile };
  else profiles.push(profile);
  saveProfiles(profiles);
  return profiles;
}

export function updateProfile(profileId: string, patch: Partial<AuthProfile>): AuthProfile | null {
  const profiles = loadProfiles();
  const index = profiles.findIndex((p) => p.id === profileId);
  if (index < 0) return null;
  profiles[index] = { ...profiles[index], ...patch };
  saveProfiles(profiles);
  return profiles[index];
}

export function removeProfile(profileId: string): AuthProfile[] {
  const profiles = loadProfiles().filter((p) => p.id !== profileId);
  saveProfiles(profiles);
  if (getActiveProfileId() === profileId) setActiveProfileId('');
  return profiles;
}

export function getActiveProfileId(): string {
  try {
    return localStorage.getItem(ACTIVE_PROFILE_KEY) || '';
  } catch {
    return '';
  }
}

export function setActiveProfileId(profileId: string): void {
  try {
    if (profileId) localStorage.setItem(ACTIVE_PROFILE_KEY, profileId);
    else localStorage.removeItem(ACTIVE_PROFILE_KEY);
  } catch {
    // ignore
  }
}

export function getActiveProfile(): AuthProfile | null {
  const id = getActiveProfileId();
  if (!id) return null;
  return loadProfiles().find((p) => p.id === id) || null;
}

export function loadAuthDevice(): AuthDevice | null {
  const raw = readJson<AuthDevice | null>(DEVICE_KEY, null);
  if (!raw || !raw.id || !raw.secret) return null;
  return raw;
}

export function saveAuthDevice(device: AuthDevice): void {
  writeJson(DEVICE_KEY, device);
}

export function clearAuthDevice(): void {
  try {
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    // ignore
  }
}

export function getLegacyApiToken(): string {
  try {
    return (localStorage.getItem(LEGACY_TOKEN_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function setLegacyApiToken(token: string): void {
  try {
    const clean = token.trim();
    if (clean) localStorage.setItem(LEGACY_TOKEN_KEY, clean);
    else localStorage.removeItem(LEGACY_TOKEN_KEY);
  } catch {
    // ignore
  }
}

export function profileFromLogin(response: LoginResponse): AuthProfile {
  const account = response.account;
  const expiresIn = Number(response.expires_in || 3600);
  return {
    id: account.id,
    accountId: account.id,
    handle: account.handle,
    displayName: account.display_name || account.handle,
    avatar: account.avatar || '',
    role: account.role || 'member',
    accessToken: response.access_token,
    refreshToken: response.refresh_token,
    accessExpiresAt: Date.now() + expiresIn * 1000,
    lastUsedAt: Date.now(),
    deviceId: response.device?.id,
    requiresLogin: false,
  };
}

export function notifyAuthExpired(profileId = ''): void {
  try {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT, { detail: { profileId } }));
  } catch {
    // ignore
  }
}

export function deviceRegistrationPayload(): {
  id?: string;
  secret?: string;
  name: string;
  platform: string;
  client_version: string;
} {
  const existing = loadAuthDevice();
  const platform = detectPlatform();
  const name = existing?.name || `VITRINE · ${platformLabel(platform)}`;
  const clientVersion = 'vitrine-0.1.0';
  if (existing) {
    return {
      id: existing.id,
      secret: existing.secret,
      name: existing.name || name,
      platform,
      client_version: clientVersion,
    };
  }
  return { name, platform, client_version: clientVersion };
}

export function persistLoginDevice(response: LoginResponse): AuthDevice | null {
  const dev = response.device;
  if (!dev?.id) return null;
  if (dev.secret) {
    const existing = loadAuthDevice();
    const saved: AuthDevice = {
      id: dev.id,
      secret: dev.secret,
      name: dev.name || existing?.name || 'VITRINE',
      platform: dev.platform || existing?.platform || detectPlatform(),
      clientVersion: dev.client_version || existing?.clientVersion || 'vitrine-0.1.0',
    };
    saveAuthDevice(saved);
    return saved;
  }
  const existing = loadAuthDevice();
  if (existing && dev.name && existing.name !== dev.name) {
    const renamed: AuthDevice = { ...existing, name: dev.name };
    saveAuthDevice(renamed);
    return renamed;
  }
  return existing;
}

export function detectPlatform(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macos';
  if (/Linux/i.test(ua)) return 'linux';
  return 'web';
}

function platformLabel(platform: string): string {
  const labels: Record<string, string> = {
    windows: 'Windows',
    macos: 'macOS',
    linux: 'Linux',
    android: 'Android',
    web: '浏览器',
  };
  return labels[platform] || '设备';
}
