import { zipSync } from 'fflate';
import {
  getActiveProfile,
  getLegacyApiToken,
  notifyAuthExpired,
  setLegacyApiToken,
  updateProfile,
} from './authStorage';
import type {
  FrontendStatePayload,
  LibraryGameItem,
  LibraryPlatformSummary,
  LibraryReleaseItem,
  LibrarySource,
  LibraryStatus,
  ModelMode,
  SyncJobItem,
  WorkDocumentItem,
  WorkSaveSummary,
} from '@vitrine/core';
import { androidHost, getHostSnapshot } from '../utils/androidHost';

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
  mode?: 'web_fc_wasm' | 'local_direct' | 'nas_unc' | 'nas_cached' | 'nas_large_prompt' | 'pending_impl';
  requiresConfirm?: boolean;
  launchPath?: string;
  sizeBytes?: number;
  note?: string;
  error?: string;
  pendingReason?: string;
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

export interface ServerHealthPayload {
  ok: boolean;
  mode: string;
  version?: string;
  roms_root?: string;
  roms_root_exists?: boolean;
  data_root?: string;
  ss_configured?: boolean;
  gamesCount: number;
  rttMs?: number;
  capabilities?: {
    image_resize?: boolean;
    lite_catalog?: boolean;
    gzip?: boolean;
  };
  stats?: {
    works: number;
    releases: number;
    bound_works: number;
    saves: number;
  };
}

let serverSupportsImageResize = false;

export type ImageVariantPreset = 'thumb' | 'card' | 'backdrop' | 'full';

/**
 * 为图片 URL 按显示容器档位附加缩略图参数；
 * 仅在服务端 /api/v2/health 明确声明 `capabilities.image_resize` 时启用，
 * 避免尚未部署服务端缩略图接口前因 URL 不一致导致浏览器重复下载同一原图。
 */
export function getImageVariantUrl(url: string | undefined, variant: ImageVariantPreset = 'full'): string | undefined {
  if (!url || variant === 'full' || !serverSupportsImageResize) return url;
  if (url.startsWith('data:') || url.startsWith('blob:')) return url;
  try {
    const parsed = new URL(url, window.location.origin);
    if (!parsed.pathname.startsWith('/media/') && !parsed.pathname.startsWith('/android-media/') && !parsed.pathname.startsWith('/gamefaqs-cover/') && !parsed.pathname.startsWith('/also-playing-covers/')) {
      return url;
    }
    const isCompactScreen = typeof window !== 'undefined' && window.innerWidth <= 1024;
    const width =
      variant === 'thumb'
        ? '360'
        : variant === 'backdrop'
          ? isCompactScreen
            ? '960'
            : '1280'
          : '720';
    const quality = variant === 'thumb' ? '78' : '82';
    parsed.searchParams.set('w', width);
    parsed.searchParams.set('q', quality);
    parsed.searchParams.set('fmt', 'webp');
    return parsed.origin === window.location.origin && !/^https?:\/\//i.test(url)
      ? `${parsed.pathname}${parsed.search}`
      : parsed.toString();
  } catch {
    return url;
  }
}

export interface SaveResolvePayload {
  ok: boolean;
  save: {
    save_key: string;
    platform_id: string;
    has_archive?: boolean;
    meta?: {
      version?: number;
      rom_rel_path?: string;
      rom_crc32?: string;
      last_device_id?: string;
      play_seconds?: number;
      last_played_at?: string;
      updated_at?: string;
      size_bytes?: number;
    };
    history?: Array<{
      name: string;
      size: number;
      mtime: number;
    }>;
  } | null;
}

interface RawServerPlatform {
  id: string;
  name?: string;
  short?: string;
  year?: number;
  manufacturer?: string;
  ss_id?: number;
  work_count?: number;
  release_count?: number;
  save_count?: number;
  total_bytes?: number;
}

interface RawServerRelease {
  id: string;
  work_key?: string;
  platform_id?: string;
  rel_path?: string;
  file_name?: string;
  file_size?: number;
  is_zip?: boolean;
  inner_name?: string;
  crc32?: string;
  sha1?: string;
  region?: string;
  title_en?: string;
  title_zh?: string;
  edition_tags?: string[];
  companion_files?: string[];
  documents?: Array<{ name?: string; source?: string; text?: string }>;
  guides?: Array<{ name?: string; source?: string; text?: string }>;
}

interface RawServerWork {
  work_key: string;
  platform_id: string;
  ss_game_id?: string;
  gamefaqs_key?: string;
  title_zh?: string;
  title_en?: string;
  title_jp?: string;
  sort_title?: string;
  pinyin_initial?: string;
  year?: number;
  release_date?: string;
  developer?: string;
  publisher?: string;
  genres?: string[];
  players?: string;
  rating_ss?: string;
  rating_gf?: number | null;
  metascore?: number | null;
  synopsis?: string;
  default_region?: string;
  regions?: string[];
  media_summary?: Record<string, string>;
  bind_status?: string;
  has_save?: boolean;
  play_seconds?: number;
  last_played_at?: string;
  releases?: RawServerRelease[];
  documents?: WorkDocumentItem[];
  saves?: WorkSaveSummary[];
  ss_metadata?: {
    release_dates?: Record<string, string>;
    media_inventory?: Array<{ type?: string; region?: string; url?: string; downloaded?: boolean }>;
  } | null;
  gamefaqs_data?: {
    game?: {
      platform?: string;
      other_platforms?: string[];
      game_credits?: Record<string, Record<string, string[]>>;
      community_stats?: {
        rating?: { score?: string | number; total_votes?: number; votes?: number; breakdown?: Record<string, number | string | { count?: number; pct?: number; percent?: number; votes?: number }> };
        difficulty?: { level?: string; score?: number; consensus?: string; total_votes?: number; votes?: number; breakdown?: Record<string, number | string | { count?: number; pct?: number; percent?: number; votes?: number }> };
        length?: { hours?: string | number; score?: string | number; consensus?: string | number; total_votes?: number; votes?: number; breakdown?: Record<string, number | string | { count?: number; pct?: number; percent?: number; votes?: number }> };
        collection?: {
          ownership?: { breakdown?: Record<string, number | string | { count?: number; pct?: number; percent?: number; votes?: number }> };
          progress?: { breakdown?: Record<string, number | string | { count?: number; pct?: number; percent?: number; votes?: number }> };
        };
      };
      also_playing?: Array<{
        title?: string;
        platform?: string;
        gamefaqs_id?: string;
        cover_url?: string;
        local_cover_url?: string;
        cover_url_fallback?: string;
        titles?: Record<string, string>;
      }>;
    };
  } | null;
}

const STORAGE_KEY_API_BASE = 'vitrine_api_base';
const STORAGE_KEY_API_TOKEN = 'vitrine_api_token';
const STORAGE_KEY_ADMIN_URL = 'vitrine_admin_url';

// 支持通过 ?api=... 或 ?admin=... 快速注入端口映射后的服务地址（仅保留 http/https，安全清理地址栏）
(function initConnectionOverridesFromUrl() {
  if (typeof window === 'undefined') return;
  try {
    const url = new URL(window.location.href);
    let touched = false;
    const apiParam = url.searchParams.get('api');
    if (apiParam !== null) {
      touched = true;
      const clean = apiParam.trim().replace(/\/+$/, '');
      if (!clean || clean === 'same' || clean === 'reset') {
        localStorage.removeItem(STORAGE_KEY_API_BASE);
      } else if (/^https?:\/\//i.test(clean)) {
        localStorage.setItem(STORAGE_KEY_API_BASE, clean);
      }
      url.searchParams.delete('api');
    }
    const adminParam = url.searchParams.get('admin');
    if (adminParam !== null) {
      touched = true;
      const clean = adminParam.trim().replace(/\/+$/, '');
      if (!clean || clean === 'reset') {
        localStorage.removeItem(STORAGE_KEY_ADMIN_URL);
      } else if (/^https?:\/\//i.test(clean)) {
        localStorage.setItem(STORAGE_KEY_ADMIN_URL, clean);
      }
      url.searchParams.delete('admin');
    }
    if (touched) {
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
    }
  } catch {
    // ignore
  }
})();

const PLATFORM_ACCENTS: Record<string, string> = {
  famicom: '#E04F44',
  sfc: '#f59e0b',
  n64: '#10b981',
  gc: '#8b5cf6',
  wii: '#38bdf8',
  wiiu: '#0ea5e9',
  switch: '#ef4444',
  gb: '#84cc16',
  gbc: '#a855f7',
  gba: '#6366f1',
  nds: '#94a3b8',
  n3ds: '#f43f5e',
  megadrive: '#3b82f6',
  saturn: '#60a5fa',
  dreamcast: '#fb923c',
  psx: '#38bdf8',
  ps2: '#2563eb',
  ps3: '#64748b',
  psp: '#ec4899',
  psvita: '#06b6d4',
  arcade: '#eab308',
  neogeo: '#f97316',
};

const VC_DEFAULT_PLATFORMS = new Set([
  'famicom',
  'gb',
  'gbc',
  'gba',
  'gamegear',
  'wonderswancolor',
  'pokemini',
  'psp',
  'psvita',
]);

function inferPlatformDefaultModel(pid: string): ModelMode {
  return VC_DEFAULT_PLATFORMS.has(pid) ? 'vc' : 'box';
}

function getPlatformAccent(pid: string): string {
  return PLATFORM_ACCENTS[pid] || '#38bdf8';
}

function toAndroidMediaProxyUrl(url: string, base: string): string {
  if (!isAndroidStandaloneOrigin()) return url;
  const remoteBase = base || getApiBase();
  // HTTP 服务端：WebView 页面源是 HTTPS 虚拟源，直接给 <img>/<video>/纹理用 http:// 会被 mixed-content 拦截。
  // 统一改走虚拟源的 /android-media/*，由原生 shouldInterceptRequest 转发到服务端。
  if (!remoteBase || !/^http:\/\//i.test(remoteBase)) return url;
  try {
    const remote = new URL(remoteBase);
    const target = new URL(url, remote.origin);
    if (target.origin !== remote.origin) return url;
    return `${window.location.origin}/android-media${target.pathname}${target.search}`;
  } catch {
    return url;
  }
}

function toFullUrl(base: string, rel?: string): string | undefined {
  if (!rel) return undefined;
  if (rel.startsWith('data:')) return rel;
  if (/^https?:\/\//i.test(rel)) return toAndroidMediaProxyUrl(rel, base);
  const cleanRel = rel.startsWith('/') ? rel : `/${rel}`;
  if (!base) return cleanRel;
  return toAndroidMediaProxyUrl(`${base}${cleanRel}`, base);
}

export function decodeHtmlEntities(input?: string): string {
  if (!input) return '';
  if (!input.includes('&')) return input;
  return input
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : _m;
    });
}

export function isAndroidStandaloneOrigin(): boolean {
  try {
    return window.location.hostname === 'appassets.vitrine.local';
  } catch {
    return false;
  }
}

export function getApiBase(): string {
  try {
    // 原生宿主的状态由 main.tsx 在渲染前通过异步 host.hello 读入本地快照；
    // 这里只读快照，绝不再同步跨桥查询。
    const hostState = getHostSnapshot();
    if (hostState) {
      return hostState.serverUrl.trim().replace(/\/+$/, '');
    }
    return (localStorage.getItem(STORAGE_KEY_API_BASE) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setApiBase(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    if (clean) {
      localStorage.setItem(STORAGE_KEY_API_BASE, clean);
    } else {
      localStorage.removeItem(STORAGE_KEY_API_BASE);
    }
  } catch {
    // ignore
  }
  if (getHostSnapshot()) {
    void androidHost.setServerUrl(clean).catch((error) => {
      console.warn('[VitrineHost] 保存服务端地址失败', error);
    });
  }
}

export function getApiToken(): string {
  const profile = getActiveProfile();
  if (profile?.accessToken) return profile.accessToken;
  return getLegacyApiToken();
}

export function setApiToken(token: string): void {
  // 兼容旧设置页：这里只写旧共享 Token，不再污染账户档案 Token。
  setLegacyApiToken(token);
}

export function getLegacyToken(): string {
  return getLegacyApiToken();
}

export function setLegacyToken(token: string): void {
  setLegacyApiToken(token);
}

export function getSavedAdminUrl(): string {
  try {
    return (localStorage.getItem(STORAGE_KEY_ADMIN_URL) || '').trim().replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function setAdminUrl(url: string): void {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    if (clean) {
      localStorage.setItem(STORAGE_KEY_ADMIN_URL, clean);
    } else {
      localStorage.removeItem(STORAGE_KEY_ADMIN_URL);
    }
  } catch {
    // ignore
  }
}

export function resolveAdminConsoleUrl(): string {
  const explicit = getSavedAdminUrl();
  if (explicit) return explicit;
  const base = getApiBase();
  if (base) return base;
  try {
    const proto = window.location.protocol === 'https:' ? 'https:' : 'http:';
    const host = window.location.hostname || '127.0.0.1';
    return `${proto}//${host}:8780`;
  } catch {
    return 'http://127.0.0.1:8780';
  }
}

let refreshPromise: Promise<string | null> | null = null;

async function refreshActiveProfileToken(): Promise<string | null> {
  if (refreshPromise) return refreshPromise;
  const profile = getActiveProfile();
  if (!profile?.refreshToken) {
    if (profile) notifyAuthExpired(profile.id);
    return null;
  }
  refreshPromise = (async () => {
    try {
      const base = getApiBase();
      const res = await fetch(`${base}/api/v2/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: profile.refreshToken }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.access_token) {
        updateProfile(profile.id, {
          accessToken: '',
          refreshToken: '',
          requiresLogin: true,
        });
        notifyAuthExpired(profile.id);
        return null;
      }
      const expiresIn = Number(data.expires_in || 3600);
      updateProfile(profile.id, {
        accessToken: String(data.access_token),
        refreshToken: String(data.refresh_token || profile.refreshToken),
        accessExpiresAt: Date.now() + expiresIn * 1000,
        requiresLogin: false,
      });
      return String(data.access_token);
    } catch {
      // 网络错误不把档案标为登录失效，保留离线重试能力。
      return null;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

/** 带账户会话的 fetch：401 时自动刷新当前档案 Token 并重试一次。 */
export async function authFetch(url: string, init?: RequestInit): Promise<Response> {
  const buildInit = (token: string): RequestInit => ({
    ...init,
    headers: {
      ...((init?.headers as Record<string, string>) || {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  let res = await fetch(url, buildInit(getApiToken()));
  if (res.status === 401) {
    const nextToken = await refreshActiveProfileToken();
    if (nextToken) res = await fetch(url, buildInit(nextToken));
  }
  return res;
}

async function requestJson<T>(path: string, init?: RequestInit, timeoutMs = 15000): Promise<T> {
  const base = getApiBase();
  if (isAndroidStandaloneOrigin() && !base) {
    throw new Error('ANDROID_STANDALONE_OFFLINE');
  }
  const headers: Record<string, string> = {
    ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    ...((init?.headers as Record<string, string>) || {}),
  };
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await authFetch(`${base}${path}`, {
      ...init,
      headers,
      signal: init?.signal || controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.message || data?.error || `HTTP ${res.status}`) as Error & { status?: number; code?: string };
      err.status = res.status;
      err.code = data?.code;
      throw err;
    }
    return data as T;
  } catch (err: unknown) {
    if ((err as Error)?.name === 'AbortError') {
      throw new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s)，请检查远端服务或端口映射连通性`);
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

function mapServerPlatform(p: RawServerPlatform): LibraryPlatformSummary {
  const count = Number(p.work_count || 0);
  return {
    id: p.id,
    name: p.name || p.id,
    short: p.short || p.id.toUpperCase(),
    year: Number(p.year || 1990),
    manufacturer: p.manufacturer || 'Unknown',
    accent: getPlatformAccent(p.id),
    defaultModel: inferPlatformDefaultModel(p.id),
    count,
    localCount: 0,
    nasCount: count,
  };
}

export function mapServerWorkToGame(
  w: RawServerWork,
  plat?: LibraryPlatformSummary,
  base = getApiBase()
): LibraryGameItem {
  const pid = w.platform_id;
  const pShort = plat?.short || pid.toUpperCase();
  const pName = plat?.name || pid;
  const accent = plat?.accent || getPlatformAccent(pid);
  const ms = w.media_summary || {};
  const releases: LibraryReleaseItem[] = (w.releases || []).map((r) => {
    const reg = (r.region || w.default_region || 'wor').toUpperCase();
    const tags = r.edition_tags?.length ? ` [${r.edition_tags.join(' ')}]` : '';
    return {
      id: r.id,
      label: `[${reg}] ${r.file_name || r.rel_path || r.id}${tags}`,
      region: reg,
      filename: r.file_name || r.rel_path || '',
      relPath: r.rel_path || '',
      absPath: '',
      libraryId: 'apps-server-8780',
      libraryKind: 'vitrine_server',
      libraryName: 'RetroGameLib 服务端',
      sizeBytes: Number(r.file_size || 0),
      isLocal: false,
      crc32: r.crc32 || undefined,
      sha1: r.sha1 || undefined,
      isZip: Boolean(r.is_zip),
      innerName: r.inner_name || undefined,
      editionTags: r.edition_tags || [],
      companionFiles: r.companion_files || [],
      releaseDocs: Array.isArray(r.documents)
        ? r.documents
            .filter((d) => d && d.text)
            .map((d) => ({ name: d.name || '附带文档', source: d.source, text: String(d.text || '') }))
        : undefined,
      guides: Array.isArray(r.guides)
        ? r.guides
            .filter((d) => d && d.text)
            .map((d) => ({ name: d.name || '攻略文档', source: d.source, text: String(d.text || '') }))
        : undefined,
    };
  });

  const totalSize = releases.reduce((acc, r) => acc + (r.sizeBytes || 0), 0);
  const title = decodeHtmlEntities(w.title_zh || w.title_en || w.title_jp || w.sort_title || w.work_key);
  const titleEn = decodeHtmlEntities(w.title_en || w.title_jp || title);
  const releaseDate = w.release_date || (w.year ? String(w.year) : '');

  const gfStatsRaw = w.gamefaqs_data?.game?.community_stats;
  const gfStats = gfStatsRaw
    ? {
        rating: gfStatsRaw.rating?.score ?? null,
        ratingVotes: gfStatsRaw.rating?.total_votes ?? gfStatsRaw.rating?.votes ?? null,
        ratingBreakdown: gfStatsRaw.rating?.breakdown || undefined,
        difficulty: gfStatsRaw.difficulty?.level ?? gfStatsRaw.difficulty?.consensus ?? null,
        difficultyScore: typeof gfStatsRaw.difficulty?.score === 'number' ? gfStatsRaw.difficulty.score : null,
        difficultyVotes: gfStatsRaw.difficulty?.total_votes ?? gfStatsRaw.difficulty?.votes ?? null,
        difficultyBreakdown: gfStatsRaw.difficulty?.breakdown || undefined,
        lengthHours: gfStatsRaw.length?.hours ?? gfStatsRaw.length?.score ?? gfStatsRaw.length?.consensus ?? null,
        lengthVotes: gfStatsRaw.length?.total_votes ?? gfStatsRaw.length?.votes ?? null,
        lengthBreakdown: gfStatsRaw.length?.breakdown || undefined,
        ownershipBreakdown: gfStatsRaw.collection?.ownership?.breakdown || undefined,
        progressBreakdown: gfStatsRaw.collection?.progress?.breakdown || undefined,
      }
    : undefined;

  const creditsRaw = w.gamefaqs_data?.game?.game_credits;
  const credits =
    creditsRaw && typeof creditsRaw === 'object'
      ? Object.entries(creditsRaw)
          .map(([plat, roleMap]) => {
            const roles =
              roleMap && typeof roleMap === 'object'
                ? Object.entries(roleMap)
                    .filter(([, names]) => Array.isArray(names) && names.length > 0)
                    .map(([role, names]) => ({
                      role: decodeHtmlEntities(role),
                      names: names.map((n) => decodeHtmlEntities(String(n))).filter(Boolean),
                    }))
                : [];
            return { platform: decodeHtmlEntities(plat), roles };
          })
          .filter((entry) => entry.roles.length > 0)
      : undefined;

  const alsoPlayingRaw = w.gamefaqs_data?.game?.also_playing;
  const alsoPlaying = Array.isArray(alsoPlayingRaw)
    ? alsoPlayingRaw
        .filter((it) => it && it.title)
        .map((it) => ({
          title: decodeHtmlEntities(it.title || ''),
          platform: it.platform || undefined,
          coverUrl:
            toFullUrl(base, it.local_cover_url || it.cover_url || it.cover_url_fallback) ||
            it.cover_url ||
            undefined,
          gamefaqsId: it.gamefaqs_id || undefined,
          titles: it.titles || undefined,
        }))
    : undefined;

  const mediaInventory = w.ss_metadata?.media_inventory;
  const mediaGallery = Array.isArray(mediaInventory)
    ? mediaInventory
        .filter((m) => m && m.downloaded && m.url && m.type && ['screenshot', 'box2dfront', 'box2dback', 'box3d', 'support', 'fanart', 'miximage'].includes(m.type))
        .map((m) => ({
          type: String(m.type || ''),
          region: String(m.region || 'wor').toUpperCase(),
          url: toFullUrl(base, m.url) || String(m.url || ''),
        }))
        .filter((m) => Boolean(m.url))
    : undefined;

  return {
    id: w.work_key,
    ssGameId: w.ss_game_id || undefined,
    gamefaqsKey: w.gamefaqs_key || undefined,
    platformId: pid,
    platformName: pName,
    platformShort: pShort,
    accent,
    title,
    titleEn,
    titleJp: decodeHtmlEntities(w.title_jp) || undefined,
    sortTitle: w.sort_title || undefined,
    pinyinInitial: w.pinyin_initial || '#',
    year: w.year || undefined,
    developer: decodeHtmlEntities(w.developer),
    publisher: decodeHtmlEntities(w.publisher),
    releaseDate,
    releaseDates: w.ss_metadata?.release_dates || undefined,
    genre: Array.isArray(w.genres) ? w.genres.map((x) => decodeHtmlEntities(x)).join(' / ') : '',
    players: decodeHtmlEntities(w.players) || '1 人',
    synopsis: decodeHtmlEntities(w.synopsis),
    ratingSs: w.rating_ss || undefined,
    ratingGf: w.rating_gf ?? undefined,
    metascore: w.metascore ?? undefined,
    gfStats,
    credits: credits && credits.length > 0 ? credits : undefined,
    alsoPlaying,
    mediaGallery,
    bindStatus: w.bind_status || 'unbound',
    defaultRegion: w.default_region || 'wor',
    regions: w.regions || [],
    hasSave: Boolean(w.has_save),
    playSeconds: Number(w.play_seconds || 0),
    lastPlayedAt: w.last_played_at || undefined,
    media: {
      miximage: toFullUrl(base, ms.miximage),
      cover: toFullUrl(base, ms.box2dfront || ms.miximage || ms.box3d),
      backCover: toFullUrl(base, ms.box2dback),
      spine: toFullUrl(base, ms.box2dside),
      box3d: toFullUrl(base, ms.box3d),
      cart: toFullUrl(base, ms.support),
      fanart: toFullUrl(base, ms.fanart || ms.screenshot),
      screenshot: toFullUrl(base, ms.screenshot),
      wheel: toFullUrl(base, ms.wheel),
      video: toFullUrl(base, ms.video),
      manual: toFullUrl(base, ms.manual),
    },
    releases,
    documents: w.documents,
    saves: w.saves,
    hasLocal: false,
    hasNas: true,
    syncState: 'nas_only',
    scraped: w.bind_status === 'bound' || Boolean(w.ss_game_id),
    sizeBytes: totalSize,
  };
}

async function runWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = idx++;
      results[cur] = await fn(items[cur]);
    }
  });
  await Promise.all(workers);
  return results;
}

export const vitrineClient = {
  getHealth: async (): Promise<ServerHealthPayload> => {
    const t0 = performance.now();
    const raw = await requestJson<Record<string, unknown>>('/api/v2/health', undefined, 10000);
    const rttMs = Math.max(1, Math.round(performance.now() - t0));
    const stats = (raw.stats as ServerHealthPayload['stats']) || undefined;
    const capabilities = (raw.capabilities as ServerHealthPayload['capabilities']) || undefined;
    serverSupportsImageResize = Boolean(capabilities?.image_resize);
    return {
      ok: Boolean(raw.ok),
      mode: String(raw.mode || 'apps-server'),
      version: typeof raw.version === 'string' ? raw.version : 'server-v2',
      roms_root: typeof raw.roms_root === 'string' ? raw.roms_root : undefined,
      roms_root_exists: Boolean(raw.roms_root_exists),
      data_root: typeof raw.data_root === 'string' ? raw.data_root : undefined,
      ss_configured: Boolean(raw.ss_configured),
      gamesCount: Number(raw.gamesCount ?? stats?.works ?? 0),
      rttMs,
      capabilities,
      stats,
    };
  },

  /** 对接 apps/server (8780)：分平台拉取作品汇总为应用端目录 */
  getCatalog: async (_forceScan = false): Promise<CatalogResponse & { health: ServerHealthPayload }> => {
    const base = getApiBase();
    const health = await vitrineClient.getHealth();
    const platRes = await requestJson<{ ok: boolean; platforms: RawServerPlatform[] }>('/api/v2/platforms', undefined, 20000);
    const platforms = (platRes.platforms || []).map(mapServerPlatform);
    const nonEmpty = platforms.filter((p) => p.count > 0);
    const perPlatWorks = await runWithConcurrency(nonEmpty, 4, async (plat) => {
      const res = await requestJson<{ ok: boolean; works: RawServerWork[] }>(
        `/api/v2/platforms/${encodeURIComponent(plat.id)}/works`,
        undefined,
        30000
      );
      return (res.works || []).map((w) => mapServerWorkToGame(w, plat, base));
    });
    const games = perPlatWorks.flat();

    return {
      ok: true,
      scannedAt: new Date().toISOString(),
      health,
      libraryStatuses: {
        'apps-server-8780': {
          online: health.ok,
          message: `已连接服务端 (${health.mode}${health.rttMs ? ` · ${health.rttMs}ms` : ''})`,
          gamesCount: games.length,
        },
      },
      platforms,
      games,
    };
  },

  getWorkDetail: async (workKey: string, plat?: LibraryPlatformSummary): Promise<LibraryGameItem> => {
    const base = getApiBase();
    const res = await requestJson<{ ok: boolean; work: RawServerWork }>(
      `/api/v2/works/${encodeURIComponent(workKey)}`
    );
    return mapServerWorkToGame(res.work, plat, base);
  },

  searchWorks: async (q: string, limit = 60) => {
    return requestJson<{
      ok: boolean;
      total: number;
      works: Array<{
        work_key: string;
        platform_id: string;
        platform_name: string;
        platform_short: string;
        title_zh?: string;
        title_en?: string;
        title_jp?: string;
        year?: number;
        release_date?: string;
        developer?: string;
        publisher?: string;
        bind_status?: string;
        media_summary?: Record<string, string>;
      }>;
    }>(`/api/v2/search?q=${encodeURIComponent(q)}&limit=${limit}`);
  },

  resolveSave: async (platformId: string, romRelPath = '', romCrc32 = ''): Promise<SaveResolvePayload> => {
    const q = new URLSearchParams({ platform: platformId });
    if (romRelPath) q.set('rom_rel_path', romRelPath);
    if (romCrc32) q.set('rom_crc32', romCrc32);
    return requestJson<SaveResolvePayload>(`/api/v2/saves/resolve?${q.toString()}`);
  },

  startPlay: async (clientPlayId: string, workKey: string, releaseKey = '') =>
    requestJson<{ ok: boolean; session: Record<string, any>; created: boolean }>('/api/v2/plays/start', {
      method: 'POST',
      body: JSON.stringify({ client_play_id: clientPlayId, work_key: workKey, release_key: releaseKey }),
    }, 3000),

  heartbeatPlay: async (clientPlayId: string) =>
    requestJson<{ ok: boolean; session: Record<string, any> }>('/api/v2/plays/heartbeat', {
      method: 'POST',
      body: JSON.stringify({ client_play_id: clientPlayId }),
    }),

  finishPlay: async (payload: {
    client_play_id: string;
    active_seconds: number;
    work_key?: string;
    release_key?: string;
    started_at?: string;
    ended_at?: string;
  }) =>
    requestJson<{ ok: boolean; session: Record<string, any>; updated: boolean }>('/api/v2/plays/finish', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  syncPlays: async (sessions: object[]) =>
    requestJson<{ ok: boolean; results: Array<Record<string, any>> }>('/api/v2/plays/sync', {
      method: 'POST',
      body: JSON.stringify({ sessions }),
    }),

  getRomDownloadUrl: (releaseId: string, archive = false): string => {
    const base = getApiBase();
    return `${base}/api/v2/roms/${encodeURIComponent(releaseId)}/download${archive ? '?archive=1' : ''}`;
  },

  getRomFilesUrl: (releaseId: string): string => {
    const base = getApiBase();
    return `${base}/api/v2/roms/${encodeURIComponent(releaseId)}/files`;
  },

  getSaveDownloadUrl: (saveKey: string, historyName?: string): string => {
    const base = getApiBase();
    const q = historyName ? `?history=${encodeURIComponent(historyName)}` : '';
    return `${base}/api/v2/saves/${encodeURIComponent(saveKey)}/download${q}`;
  },

  downloadSaveArchive: async (saveKey: string, historyName?: string): Promise<Blob> => {
    const res = await authFetch(vitrineClient.getSaveDownloadUrl(saveKey, historyName));
    if (!res.ok) throw new Error(`下载存档失败 (HTTP ${res.status})`);
    return res.blob();
  },

  downloadRomArchive: async (releaseId: string, archive = false): Promise<Blob> => {
    const res = await authFetch(vitrineClient.getRomDownloadUrl(releaseId, archive));
    if (!res.ok) throw new Error(`下载 ROM 失败 (HTTP ${res.status})`);
    return res.blob();
  },

  fetchRomBytes: async (releaseId: string): Promise<Uint8Array> => {
    const url = vitrineClient.getRomDownloadUrl(releaseId, false);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 120000);
    try {
      const res = await authFetch(url, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`下载 ROM 失败 (HTTP ${res.status})`);
      }
      const buf = await res.arrayBuffer();
      return new Uint8Array(buf);
    } catch (err: unknown) {
      if ((err as Error)?.name === 'AbortError') {
        throw new Error('下载 ROM 超时（120s），请检查远端隧道网络');
      }
      throw err;
    } finally {
      window.clearTimeout(timer);
    }
  },

  getLibraries: async (cachedHealth?: ServerHealthPayload): Promise<{ ok: boolean; libraries: LibrarySource[]; scannedAt: string }> => {
    const health = cachedHealth || (await vitrineClient.getHealth());
    const base = getApiBase();
    return {
      ok: true,
      scannedAt: new Date().toISOString(),
      libraries: [
        {
          id: 'apps-server-8780',
          name: 'RetroGameLib 服务端游戏库',
          kind: 'vitrine_server',
          url: base || `${window.location.origin} (同源代理 → 8780)`,
          enabled: true,
          writable: false,
          status: {
            online: health.ok,
            gamesCount: health.gamesCount,
            message: `${health.roms_root ? `ROMS_ROOT: ${health.roms_root}` : '已连接现役服务端'}${health.rttMs ? ` · 延迟 ${health.rttMs}ms` : ''}`,
          },
        },
      ],
    };
  },

  getJobs: async (): Promise<{ ok: boolean; jobs: SyncJobItem[] }> => {
    const raw = await requestJson<{
      ok: boolean;
      jobs: Array<{
        job_id: string;
        type?: string;
        title?: string;
        state?: string;
        phase?: string;
        total?: number;
        completed?: number;
        failed?: number;
        current_file?: string;
        message?: string;
      }>;
    }>('/api/v2/jobs');
    return {
      ok: true,
      jobs: (raw.jobs || []).map((j) => ({
        jobId: j.job_id,
        type: j.type === 'nas_pull' ? 'nas_pull' : 'scrape',
        title: j.title || j.type || '服务端任务',
        state: (j.state as SyncJobItem['state']) || 'running',
        phase: j.phase,
        total: Number(j.total || 0),
        completed: Number(j.completed || 0),
        failed: Number(j.failed || 0),
        currentFile: j.current_file,
        message: j.message || '',
      })),
    };
  },

  getScreenScraperSource: async (): Promise<{ ok: boolean; screenscraper: ScreenScraperSourceStatus }> => {
    const raw = await requestJson<{
      ok: boolean;
      credentials?: {
        ssid?: string;
        devid?: string;
        softname?: string;
        has_sspassword?: boolean;
        has_devpassword?: boolean;
      };
    }>('/api/v2/ss/credentials');
    const c = raw.credentials || {};
    return {
      ok: true,
      screenscraper: {
        ssid: c.ssid || '',
        devid: c.devid || '',
        softname: c.softname || 'RetroGameLib',
        has_sspassword: Boolean(c.has_sspassword),
        has_devpassword: Boolean(c.has_devpassword),
        configured: Boolean(c.ssid && c.has_sspassword),
        devMode: c.devid ? 'custom' : 'builtin',
      },
    };
  },

  // --- 对接现役服务端 (8780) 的实际读写接口 ---
  uploadSave: async (params: {
    platformId: string;
    workKey: string;
    releaseKey?: string;
    romRelPath: string;
    romCrc32?: string;
    deviceId?: string;
    baseVersion?: number;
    files: Record<string, Uint8Array>;
    playSeconds?: number;
    force?: boolean;
  }) => {
    const zipBytes = zipSync(params.files);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < zipBytes.length; i += chunk) {
      bin += String.fromCharCode(...zipBytes.subarray(i, i + chunk));
    }
    const b64 = btoa(bin);
    return requestJson<{ ok: boolean; save: Record<string, unknown> }>(
      '/api/v2/saves/upload',
      {
        method: 'POST',
        body: JSON.stringify({
          platform_id: params.platformId,
          work_key: params.workKey,
          release_key: params.releaseKey || '',
          rom_rel_path: params.romRelPath,
          rom_crc32: params.romCrc32 || '',
          device_id: params.deviceId || 'vitrine-web',
          base_version: params.baseVersion || 0,
          archive_base64: b64,
          play_seconds: params.playSeconds || 0,
          force: Boolean(params.force),
        }),
      },
      30000
    );
  },

  scrapeGame: async (workKey: string) => {
    return requestJson<{ ok: boolean; job?: { job_id?: string }; job_id?: string }>(
      `/api/v2/works/${encodeURIComponent(workKey)}/scrape`,
      {
        method: 'POST',
        body: JSON.stringify({ async: true }),
      },
      20000
    );
  },

  saveWorkMetadata: async (
    workKey: string,
    overrides: {
      title_zh?: string;
      developer?: string;
      release_date?: string;
      genres?: string[];
      synopsis?: string;
    }
  ) => {
    return requestJson<{ ok: boolean; work?: RawServerWork }>(
      `/api/v2/works/${encodeURIComponent(workKey)}/metadata`,
      {
        method: 'PATCH',
        body: JSON.stringify(overrides),
      },
      20000
    );
  },

  triggerScan: async (platformId?: string) => {
    return requestJson<{ ok: boolean; job?: { job_id?: string } }>(
      '/api/v2/scan',
      {
        method: 'POST',
        body: JSON.stringify({
          platform_id: platformId || '',
          async: true,
        }),
      },
      20000
    );
  },

  getBiosList: async () => {
    return requestJson<{ ok: boolean; files: Array<{ rel_path: string; size: number }> }>('/api/v2/bios', undefined, 15000);
  },

  saveLibrary: async (_payload: Partial<LibrarySource>) => {
    throw new Error('当前服务端为单库挂载模式，请在管理台或 Unraid Compose 配置 ROMS_ROOT');
  },
  deleteLibrary: async (_id: string) => {
    throw new Error('服务端多库管理接口暂未开放，请在管理台操作');
  },
  testLibrary: async (_payload: Partial<LibrarySource>) => {
    const h = await vitrineClient.getHealth();
    return { ok: h.ok, online: h.ok, writable: false, message: `服务端在线，共 ${h.gamesCount} 部作品` };
  },
  scanLibraries: async () => vitrineClient.getCatalog(false),
  setDefaultLocalLibrary: async (_id: string) => ({ ok: true }),

  getFrontendState: async (): Promise<{ ok: boolean; state: FrontendStatePayload } | null> => null,
  saveFrontendState: async (_patch: Partial<FrontendStatePayload>) => null,
  clearLauncher: async (_rule: 'lt10' | 'after50' | 'all') => null,
  clearUnlockedConfigs: async () => null,

  prepareLaunch: async (gameKey: string, releaseId?: string): Promise<LaunchPrepareResponse> => ({
    ok: true,
    mode: 'pending_impl',
    launchPath: releaseId || gameKey,
    note: '请直接使用网页端内置核心或本机伴侣启动',
  }),

  startNasPull: async () => ({ ok: true, jobId: 'opfs-local' }),
  removeLocalCopy: async () => ({ ok: true, removed: 1 }),
  saveScreenScraperSource: async () => {
    throw new Error('凭据修改请前往服务管理台操作');
  },
  testScreenScraperSource: async () => {
    const raw = await requestJson<{ ok: boolean; user?: Record<string, unknown> }>('/api/v2/ss/quota');
    return { ok: Boolean(raw.ok), user: raw.user || {} };
  },
};
