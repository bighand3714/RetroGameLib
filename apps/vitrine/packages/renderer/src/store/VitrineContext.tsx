import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppTileItem,
  BackgroundMetaTier,
  FrontendStatePayload,
  FrontendTheme,
  GameConfigEntry,
  IconRadiusTier,
  IconSizeTier,
  LibraryGameItem,
  LibraryPlatformSummary,
  LibraryReleaseItem,
  LibrarySource,
  ModelMode,
  QueuePosition,
  SyncJobItem,
  SyncState,
} from '@vitrine/core';
import {
  LaunchPrepareResponse,
  ScreenScraperSourceStatus,
  authFetch,
  getApiBase,
  getApiToken,
  vitrineClient,
} from '../api/vitrineClient';
import { sound } from '../utils/audioEngine';
import { type DualScreenRole, detectInitialScreenRole, isAndroidNativeHost } from '../utils/dualScreenBridge';
import { androidHost } from '../utils/androidHost';
import { makeFallbackCover, makeFallbackFanart, makeFallbackScreenshot } from '../utils/coverArt';
import { deleteCachedRom, listCachedRoms, putCachedRom } from '../utils/opfsCache';
import { buildCatalogCacheKey, readCachedCatalog, writeCachedCatalog } from '../utils/catalogCache';
import type { ParsedCardBundle } from '../utils/cardBundle';
import { RETRO_WASM_CORES } from '../utils/retroWasmCores';
import { getActiveProfile } from '../api/authStorage';
import { useAuth } from './authContext';

export type AppRoute = 'launcher' | 'launcher-all' | 'library-platforms' | 'library-list' | 'game-detail';
export const LAUNCHER_ALL_ID = '__ALL__';
export type LauncherTab = 'games' | 'apps';
export type SettingsTab = 'libraries' | 'global' | 'platforms' | 'custom' | 'screenscraper' | 'cleanup';

export interface ConfirmDialogState {
  title?: string;
  message: string;
  confirmLabel?: string;
}

const STATE_STORAGE_KEY_V2 = 'vitrine_web_state_v2';
const STATE_FIRST_PROFILE_CLAIM_KEY = 'vitrine_web_state_v2::first_profile';
const LEGACY_STATE_KEY_V1 = 'vitrine_offline_state_v1';
const PLAY_QUEUE_PREFIX = 'vitrine_play_queue_v1::';

interface PendingPlayPayload {
  client_play_id: string;
  work_key: string;
  release_key: string;
  started_at: string;
  ended_at: string;
  active_seconds: number;
  source: 'offline';
}

interface ActiveServerPlay {
  clientPlayId: string;
  workKey: string;
  releaseKey: string;
  startedAt: string;
  profileId: string;
  serverActive: boolean;
}

function frontendStateStorageKey(): string {
  const profile = getActiveProfile();
  return profile ? `${STATE_STORAGE_KEY_V2}::${profile.id}` : STATE_STORAGE_KEY_V2;
}

function playQueueStorageKey(profileId: string): string {
  return `${PLAY_QUEUE_PREFIX}${profileId}`;
}

function readPlayQueue(profileId: string): PendingPlayPayload[] {
  try {
    const raw = localStorage.getItem(playQueueStorageKey(profileId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writePlayQueue(profileId: string, items: PendingPlayPayload[]): void {
  try {
    if (items.length) localStorage.setItem(playQueueStorageKey(profileId), JSON.stringify(items));
    else localStorage.removeItem(playQueueStorageKey(profileId));
  } catch {
    // ignore storage failures
  }
}

function enqueuePlay(profileId: string, payload: PendingPlayPayload): void {
  const queue = readPlayQueue(profileId).filter((item) => item.client_play_id !== payload.client_play_id);
  queue.push(payload);
  writePlayQueue(profileId, queue.slice(-300));
}

function finalizeActivePlayBestEffort(active: ActiveServerPlay): void {
  // 页面关闭或组件卸载时先落本机队列，再尝试 keepalive 上报；即使请求成功，
  // 下次进入该档案时同步接口的幂等性也会安全消化这条队列记录。
  const payload: PendingPlayPayload = {
    client_play_id: active.clientPlayId,
    work_key: active.workKey,
    release_key: active.releaseKey,
    started_at: active.startedAt,
    ended_at: new Date().toISOString(),
    active_seconds: Math.max(0, Math.round((Date.now() - new Date(active.startedAt).getTime()) / 1000)),
    source: 'offline',
  };
  enqueuePlay(active.profileId, payload);
  if (!active.serverActive) return;
  try {
    void fetch(`${getApiBase()}/api/v2/plays/finish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(getApiToken() ? { Authorization: `Bearer ${getApiToken()}` } : {}),
      },
      body: JSON.stringify({
        client_play_id: payload.client_play_id,
        active_seconds: payload.active_seconds,
        work_key: payload.work_key,
        release_key: payload.release_key,
        started_at: payload.started_at,
        ended_at: payload.ended_at,
      }),
      keepalive: true,
    }).catch(() => {});
  } catch {
    // 队列已保留，联网后补传。
  }
}

const THEME_DEFAULT_ICON_SIZE: Record<FrontendTheme, IconSizeTier> = {
  'ps5-3d': 'medium',
  artbook: 'medium',
  ns: 'large',
  ps5: 'small',
  ps4: 'medium',
};

const ANDROID_EMULATOR_PACKAGES: Record<string, string> = {
  n3ds: 'org.azahar_emu.azahar',
  nds: 'me.magnum.melonds',
  psp: 'org.ppsspp.ppsspp',
  psx: 'com.github.stenzek.duckstation',
  ps2: 'xyz.aethersx2.android',
  famicom: 'com.retroarch.aarch64',
  sfc: 'com.retroarch.aarch64',
  gb: 'com.retroarch.aarch64',
  gbc: 'com.retroarch.aarch64',
  gba: 'com.retroarch.aarch64',
  n64: 'org.mupen64plusae.v3.fzurita',
  megadrive: 'com.retroarch.aarch64',
};

/** Android 上由外部模拟器优先运行的平台（其余轻量平台优先使用内嵌 Web 核心） */
const ANDROID_PREFER_EXTERNAL_PLATFORMS = new Set([
  'psx',
  'n64',
  'nds',
  'n3ds',
  'psp',
  'gc',
  'wii',
]);

interface AndroidBridgeResult {
  ok?: boolean;
  status?: string;
  error?: string;
  message?: string;
}

function parseAndroidBridgeResult(raw: string): AndroidBridgeResult {
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as AndroidBridgeResult) : {};
  } catch {
    return {};
  }
}

function makeOfflineGame(
  id: string,
  platformId: string,
  platformName: string,
  platformShort: string,
  accent: string,
  title: string,
  titleEn: string,
  developer: string,
  releaseDate: string,
  genre: string,
  synopsis: string,
  shellColor?: string
): LibraryGameItem {
  return {
    id,
    platformId,
    platformName,
    platformShort,
    accent,
    title,
    titleEn,
    developer,
    publisher: developer,
    releaseDate,
    genre,
    players: '1-2 人',
    synopsis,
    shellColor,
    media: {
      cover: makeFallbackCover(title, titleEn, platformShort, accent),
      fanart: makeFallbackFanart(title, platformShort, accent),
      screenshot: makeFallbackScreenshot(title, platformShort, accent),
    },
    releases: [
      {
        id: `${id}-local`,
        label: `内置展陈 · ${titleEn}`,
        region: 'WOR',
        filename: `${titleEn}.rom`,
        relPath: `${platformId}/${titleEn}.rom`,
        absPath: '',
        libraryId: 'web-offline-demo',
        libraryKind: 'local',
        libraryName: '离线演示样本',
        sizeBytes: 0,
        isLocal: true,
      },
    ],
    hasLocal: true,
    hasNas: false,
    syncState: 'local_only',
    scraped: true,
    sizeBytes: 0,
  };
}

const OFFLINE_FALLBACK_GAMES: LibraryGameItem[] = [
  makeOfflineGame(
    'demo-1278',
    'famicom',
    'Family Computer',
    'FC',
    '#E04F44',
    '恶魔城传说',
    'Akumajou Densetsu',
    'Konami',
    '1989-12-22',
    '动作 / 平台',
    '拉尔夫·贝尔蒙特与同伴们讨伐德古拉伯爵，搭载 VRC6 扩展音源芯片的 FC 巅峰之作。',
    '#7f1d1d'
  ),
  makeOfflineGame(
    'demo-gb-links',
    'gb',
    'Game Boy',
    'GB',
    '#84cc16',
    '塞尔达传说：织梦岛',
    "Link's Awakening",
    'Nintendo',
    '1993-06-06',
    '动作冒险',
    '林克流落到可湖霖岛，寻找八件塞壬乐器唤醒风之鱼的掌机经典名作。',
    '#94a38b'
  ),
  makeOfflineGame(
    'demo-gba-zm',
    'gba',
    'Game Boy Advance',
    'GBA',
    '#6366f1',
    '银河战士：零点任务',
    'Metroid: Zero Mission',
    'Nintendo',
    '2004-02-09',
    '银河恶魔城',
    '萨姆斯重返泽贝斯星球，在保留初代探索精神的基础上带来流畅手感与全新终章。',
    '#312e81'
  ),
  makeOfflineGame(
    'demo-sfc-smw',
    'sfc',
    'Super Famicom',
    'SFC',
    '#f59e0b',
    '超级马里奥世界',
    'Super Mario World',
    'Nintendo',
    '1990-11-21',
    '动作 / 平台',
    '耀西首次登场，多路线隐藏关卡遍布恐龙岛的 16 位机横版巅峰。',
    '#9ca3af'
  ),
  makeOfflineGame(
    'demo-psx-sotn',
    'psx',
    'PlayStation',
    'PS1',
    '#38bdf8',
    '恶魔城：月下夜想曲',
    'Symphony of the Night',
    'Konami',
    '1997-03-20',
    'ARPG / 探索',
    '阿鲁卡多探索正逆双城与海量武器装备系统，定义现代银河恶魔城范式。',
    '#1f2937'
  ),
];

const OFFLINE_FALLBACK_PLATFORMS: LibraryPlatformSummary[] = [
  { id: 'famicom', name: 'Family Computer', short: 'FC', year: 1983, manufacturer: 'Nintendo', accent: '#E04F44', defaultModel: 'vc', count: 1, localCount: 1, nasCount: 0 },
  { id: 'gb', name: 'Game Boy', short: 'GB', year: 1989, manufacturer: 'Nintendo', accent: '#84cc16', defaultModel: 'vc', count: 1, localCount: 1, nasCount: 0 },
  { id: 'gba', name: 'Game Boy Advance', short: 'GBA', year: 2001, manufacturer: 'Nintendo', accent: '#6366f1', defaultModel: 'vc', count: 1, localCount: 1, nasCount: 0 },
  { id: 'sfc', name: 'Super Famicom', short: 'SFC', year: 1990, manufacturer: 'Nintendo', accent: '#f59e0b', defaultModel: 'box', count: 1, localCount: 1, nasCount: 0 },
  { id: 'psx', name: 'PlayStation', short: 'PS1', year: 1994, manufacturer: 'Sony', accent: '#38bdf8', defaultModel: 'box', count: 1, localCount: 1, nasCount: 0 },
];

const DEFAULT_FRONTEND_STATE: FrontendStatePayload = {
  theme: 'ps5-3d',
  global: {
    queuePos: 'bottom',
    iconSize: 'medium',
    iconRadius: 'small',
    metaTier: '3',
    showText: true,
    launcherLimit: 10,
    videoAutoPlay: false,
    videoDelaySec: 15,
    writeNasMetadata: true,
    nsLight: false,
    spatialBackdrop: true,
    handheldPerfMode: false,
    libraryViewMode: 'list',
    libraryGridDensity: 'medium',
    savedBeforeCenter: { iconSize: 'medium', showText: true },
  },
  platformDefaults: {
    famicom: { modelMode: 'vc', note: 'FC 默认 VC CRT 电视展台（支持网页直玩）' },
    gb: { modelMode: 'vc', note: 'GB 默认 VC 掌机展台' },
    gbc: { modelMode: 'vc', note: 'GBC 默认 VC 掌机展台' },
    gba: { modelMode: 'vc', note: 'GBA 默认 VC 掌机展台' },
    psp: { modelMode: 'vc', note: 'PSP 默认 VC 掌机展台' },
    sfc: { modelMode: 'box', note: 'SFC 默认展示盒装' },
    psx: { modelMode: 'box', note: 'PS1 默认展示 Jewel 盒装' },
  },
  gameConfigs: {},
  apps: [
    {
      id: 'app-kodi',
      name: 'Kodi 影音中心',
      subtitle: '家庭影院与媒体播放（URL Scheme / 原生桥接）',
      packageName: 'org.xbmc.kodi',
      launchUrl: 'kodi://',
      color: '#0284c7',
      glyph: 'KODI',
      preset: true,
    },
  ],
};

function loadLocalFrontendState(): FrontendStatePayload {
  try {
    const profile = getActiveProfile();
    const scopedKey = frontendStateStorageKey();
    let rawV2 = localStorage.getItem(scopedKey);
    if (!rawV2 && profile) {
      // 首次升级到账户体系时，把设备上的旧单用户配置交给第一个登录的档案，
      // 避免旧游玩记录/配置被所有账户共享。
      const claimed = localStorage.getItem(STATE_FIRST_PROFILE_CLAIM_KEY);
      if (!claimed) {
        const legacy = localStorage.getItem(STATE_STORAGE_KEY_V2);
        if (legacy) {
          localStorage.setItem(scopedKey, legacy);
          localStorage.setItem(STATE_FIRST_PROFILE_CLAIM_KEY, profile.id);
          rawV2 = legacy;
        }
      }
    }
    if (rawV2) {
      const parsed = JSON.parse(rawV2) as Partial<FrontendStatePayload>;
      const g = { ...DEFAULT_FRONTEND_STATE.global, ...(parsed.global || {}) };
      if (parsed.global?.videoAutoPlay === undefined) {
        g.videoAutoPlay = false;
        g.videoDelaySec = 15;
      }
      return {
        ...DEFAULT_FRONTEND_STATE,
        ...parsed,
        global: g,
        platformDefaults: { ...DEFAULT_FRONTEND_STATE.platformDefaults, ...(parsed.platformDefaults || {}) },
        gameConfigs: parsed.gameConfigs || {},
        apps: parsed.apps || DEFAULT_FRONTEND_STATE.apps,
      };
    }
    // 从 v1 迁移：保留主题/全局设置/应用磁贴，但清除旧版自动预热进首页的空游玩记录
    const rawV1 = localStorage.getItem(LEGACY_STATE_KEY_V1);
    if (rawV1) {
      const parsed = JSON.parse(rawV1) as Partial<FrontendStatePayload>;
      const cleanedConfigs: Record<string, GameConfigEntry> = {};
      Object.entries(parsed.gameConfigs || {}).forEach(([k, v]) => {
        if ((v?.playMinutes || 0) > 0 || v?.hasCustomConfig || v?.configLocked) {
          cleanedConfigs[k] = v;
        }
      });
      const migrated: FrontendStatePayload = {
        ...DEFAULT_FRONTEND_STATE,
        ...parsed,
        global: { ...DEFAULT_FRONTEND_STATE.global, ...(parsed.global || {}) },
        platformDefaults: { ...DEFAULT_FRONTEND_STATE.platformDefaults, ...(parsed.platformDefaults || {}) },
        gameConfigs: cleanedConfigs,
        apps: parsed.apps || DEFAULT_FRONTEND_STATE.apps,
      };
      localStorage.setItem(scopedKey, JSON.stringify(migrated));
      if (profile && !localStorage.getItem(STATE_FIRST_PROFILE_CLAIM_KEY)) {
        localStorage.setItem(STATE_FIRST_PROFILE_CLAIM_KEY, profile.id);
      }
      return migrated;
    }
  } catch {
    // ignore
  }
  return DEFAULT_FRONTEND_STATE;
}

interface EffectiveConfig {
  metaTier: BackgroundMetaTier;
  showText: boolean;
  videoAutoPlay: boolean;
  videoDelaySec: number;
  modelMode: ModelMode;
}

export type LauncherVideoStatus = 'idle' | 'waiting' | 'playing' | 'paused_tail';

interface LaunchOverlayState {
  open: boolean;
  game?: LibraryGameItem;
  app?: AppTileItem;
  prep?: LaunchPrepareResponse;
  releaseId?: string;
  bundledRomBytes?: Uint8Array;
  bundledRomFilename?: string;
}

export interface GameMenuAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface GameMenuState {
  gameId: string;
  tab: 'menu' | 'config';
  anchorRect?: GameMenuAnchorRect;
}

interface VitrineContextValue {
  loading: boolean;
  backendOnline: boolean;
  backendError: string | null;
  toastText: string | null;
  showToast: (msg: string) => void;

  route: AppRoute;
  setRoute: (r: AppRoute) => void;
  dualRole: DualScreenRole;
  dualActive: boolean;
  setDualRole: React.Dispatch<React.SetStateAction<DualScreenRole>>;
  dualAppsOpenNonce: number;
  triggerDualAppsOpen: () => void;
  launcherTab: LauncherTab;
  setLauncherTab: (t: LauncherTab) => void;
  selectedPlatformId: string;
  setSelectedPlatformId: (pid: string) => void;
  libraryBindFilter: 'all' | 'bound' | 'unbound';
  setLibraryBindFilter: (f: 'all' | 'bound' | 'unbound') => void;
  librarySearchQuery: string;
  setLibrarySearchQuery: (q: string) => void;
  showEmptyPlatforms: boolean;
  setShowEmptyPlatforms: (v: boolean) => void;
  dualLibraryViewMode: 'grid' | 'list';
  setDualLibraryViewMode: (m: 'grid' | 'list') => void;
  selectedGameId: string;
  setSelectedGameId: (gid: string) => void;
  detailBackRoute: AppRoute;
  openGameDetail: (gameId: string, fromRoute?: AppRoute) => void;

  platforms: LibraryPlatformSummary[];
  games: LibraryGameItem[];
  launcherGames: LibraryGameItem[];
  libraries: LibrarySource[];
  frontendState: FrontendStatePayload;
  jobs: SyncJobItem[];
  ssSource: ScreenScraperSourceStatus | null;
  cachedReleaseIds: Set<string>;

  getGameConfig: (gameId: string) => GameConfigEntry;
  getEffectiveConfig: (game: LibraryGameItem) => EffectiveConfig;
  getMergedGameDisplay: (game: LibraryGameItem) => LibraryGameItem;

  // 全局 / 三级配置变更
  setQueuePos: (pos: QueuePosition) => void;
  updateGlobalSettings: (patch: Partial<FrontendStatePayload['global']>, theme?: FrontendTheme) => void;
  updatePlatformDefault: (pid: string, patch: { modelMode?: ModelMode; metaTier?: BackgroundMetaTier; note?: string }) => void;
  updateGameConfig: (gameId: string, patch: Partial<GameConfigEntry>) => void;
  clearGameOverride: (gameId: string) => void;
  clearUnlockedConfigs: () => Promise<void>;
  clearLauncherByRule: (rule: 'lt10' | 'after50' | 'all') => Promise<void>;
  addAppTile: (app: Omit<AppTileItem, 'id'>) => void;
  removeAppTile: (id: string) => void;
  exportFrontendStateJson: () => string;
  importFrontendStateJson: (jsonText: string) => void;

  // 弹窗与交互
  versionModal: { gameId: string; launchAfterPick: boolean } | null;
  openVersionModal: (gameId: string, launchAfterPick?: boolean) => void;
  closeVersionModal: () => void;
  selectGameRelease: (gameId: string, releaseId: string, launchNow?: boolean) => void;

  gameMenu: GameMenuState | null;
  openGameMenu: (gameId: string, tab?: 'menu' | 'config', anchorEl?: HTMLElement | null) => void;
  closeGameMenu: () => void;

  settingsModal: { open: boolean; tab: SettingsTab };
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;

  confirmState: ConfirmDialogState | null;
  confirmAction: (message: string, title?: string, confirmLabel?: string) => Promise<boolean>;
  resolveConfirm: (ok: boolean) => void;

  launchOverlay: LaunchOverlayState | null;
  launcherVideoStatus: LauncherVideoStatus;
  launcherVideoCountdown: number;
  setLauncherVideoStatus: React.Dispatch<React.SetStateAction<LauncherVideoStatus>>;
  setLauncherVideoCountdown: React.Dispatch<React.SetStateAction<number>>;
  launcherVideoPlayNonce: number;
  triggerLauncherVideoPlay: () => void;
  launchGame: (gameId: string, overrideReleaseId?: string, forceCache?: boolean) => Promise<void>;
  launchCardBundleRom: (bundle: ParsedCardBundle) => void;
  launchApp: (app: AppTileItem) => void;
  finishWebPlaySession: (gameId: string, playedSeconds: number) => void;
  closeLaunchOverlay: () => void;

  // OPFS 缓存、服务端详情拉取、刮削与元数据回写
  markReleaseCached: (releaseId: string) => void;
  loadGameDetail: (workKey: string) => Promise<void>;
  refreshAll: (scanNow?: boolean) => Promise<void>;
  pullGamesToLocal: (payload: { gameKeys?: string[]; platformId?: string; targetLibraryId?: string; includeVideo?: boolean }) => Promise<void>;
  removeLocalCopy: (gameKey: string) => Promise<void>;
  scrapeGame: (gameKey: string) => Promise<void>;
  saveServerMetadata: (
    workKey: string,
    overrides: {
      title_zh?: string;
      developer?: string;
      release_date?: string;
      genres?: string[];
      synopsis?: string;
    }
  ) => Promise<boolean>;
  refreshScreenScraper: () => Promise<void>;
}

const VitrineContext = createContext<VitrineContextValue | null>(null);

export const VitrineProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { mode: authMode } = useAuth();
  const [loading, setLoading] = useState(true);
  const [backendOnline, setBackendOnline] = useState(false);
  const [backendError, setBackendError] = useState<string | null>(null);
  const [toastText, setToastText] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [route, setRouteState] = useState<AppRoute>('launcher');
  const [dualRole, setDualRole] = useState<DualScreenRole>(() => detectInitialScreenRole());
  const dualActive = dualRole !== 'single';
  const [dualAppsOpenNonce, setDualAppsOpenNonce] = useState<number>(0);
  const triggerDualAppsOpen = useCallback(() => {
    setDualAppsOpenNonce((n) => n + 1);
  }, []);
  const [launcherTab, setLauncherTab] = useState<LauncherTab>('games');
  const [selectedPlatformId, setSelectedPlatformId] = useState<string>('famicom');
  const [libraryBindFilter, setLibraryBindFilter] = useState<'all' | 'bound' | 'unbound'>('all');
  const [librarySearchQuery, setLibrarySearchQuery] = useState<string>('');
  const [showEmptyPlatforms, setShowEmptyPlatforms] = useState<boolean>(false);
  const [dualLibraryViewMode, setDualLibraryViewMode] = useState<'grid' | 'list'>('grid');
  useEffect(() => {
    if (dualActive) setDualLibraryViewMode('grid');
  }, [dualActive]);
  const [selectedGameId, setSelectedGameId] = useState<string>('');
  const [detailBackRoute, setDetailBackRoute] = useState<AppRoute>('launcher');

  const [platforms, setPlatforms] = useState<LibraryPlatformSummary[]>([]);
  const [rawGames, setRawGames] = useState<LibraryGameItem[]>([]);
  const [libraries, setLibraries] = useState<LibrarySource[]>([]);
  const [frontendState, setFrontendState] = useState<FrontendStatePayload>(() => loadLocalFrontendState());
  const [jobs, setJobs] = useState<SyncJobItem[]>([]);
  const [localJobs, setLocalJobs] = useState<SyncJobItem[]>([]);
  const [ssSource, setSsSource] = useState<ScreenScraperSourceStatus | null>(null);
  const [cachedReleaseIds, setCachedReleaseIds] = useState<Set<string>>(
    () => new Set(listCachedRoms().map((c) => c.releaseId))
  );

  const [versionModal, setVersionModal] = useState<{ gameId: string; launchAfterPick: boolean } | null>(null);
  const [gameMenu, setGameMenu] = useState<GameMenuState | null>(null);
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({ open: false, tab: 'libraries' });
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const confirmResolverRef = useRef<((ok: boolean) => void) | null>(null);
  const [launchOverlay, setLaunchOverlay] = useState<LaunchOverlayState | null>(null);
  const activePlayRef = useRef<ActiveServerPlay | null>(null);
  const [launcherVideoStatus, setLauncherVideoStatus] = useState<LauncherVideoStatus>('idle');
  const [launcherVideoCountdown, setLauncherVideoCountdown] = useState<number>(15);
  const [launcherVideoPlayNonce, setLauncherVideoPlayNonce] = useState<number>(0);

  const triggerLauncherVideoPlay = useCallback(() => {
    setLauncherVideoStatus('playing');
    setLauncherVideoPlayNonce((n) => n + 1);
  }, []);

  // 将 OPFS 缓存状态实时合成到 games
  const games = useMemo(() => {
    return rawGames.map((g) => {
      const nextRels = g.releases.map((r) => {
        const cached = cachedReleaseIds.has(r.id);
        return cached ? { ...r, isLocal: true } : r;
      });
      const anyLocal = nextRels.some((r) => r.isLocal) || g.hasLocal;
      const syncState: SyncState =
        anyLocal && g.hasNas ? 'synced' : anyLocal ? 'local_only' : 'nas_only';
      return {
        ...g,
        releases: nextRels,
        hasLocal: anyLocal,
        syncState,
      };
    });
  }, [rawGames, cachedReleaseIds]);

  const markReleaseCached = useCallback((releaseId: string) => {
    setCachedReleaseIds((prev) => {
      const next = new Set(prev);
      next.add(releaseId);
      return next;
    });
  }, []);

  // 同步浏览器 History API
  const setRoute = useCallback((next: AppRoute) => {
    setRouteState((prev) => {
      if (prev !== next) {
        try {
          window.history.pushState({ vitrineRoute: next }, '');
        } catch {
          // ignore
        }
      }
      return next;
    });
  }, []);

  useEffect(() => {
    try {
      window.history.replaceState({ vitrineRoute: 'launcher' }, '');
    } catch {
      // ignore
    }
    const onPopState = (ev: PopStateEvent) => {
      const target = ev.state?.vitrineRoute as AppRoute | undefined;
      setRouteState(target || 'launcher');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const showToast = useCallback((msg: string) => {
    setToastText(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastText(null), 3000);
  }, []);

  const flushPlayQueue = useCallback(async () => {
    if (authMode !== 'accounts') return;
    const profile = getActiveProfile();
    if (!profile) return;
    const pending = readPlayQueue(profile.id);
    if (!pending.length) return;
    try {
      const res = await vitrineClient.syncPlays(pending);
      const failedIds = new Set(
        (res.results || []).filter((item) => !item.ok).map((item) => String(item.client_play_id || ''))
      );
      const failed = pending.filter((item) => failedIds.has(item.client_play_id));
      writePlayQueue(profile.id, failed);
    } catch {
      // 离线时保留队列，下次进入该档案时重试。
    }
  }, [authMode]);

  const startAccountPlay = useCallback(async (gameId: string, releaseId?: string): Promise<boolean> => {
    if (authMode !== 'accounts') return true;
    const profile = getActiveProfile();
    if (!profile) {
      showToast('请先登录账户');
      return false;
    }
    const clientPlayId = `play_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    const startedAt = new Date().toISOString();
    const active: ActiveServerPlay = {
      clientPlayId,
      workKey: gameId,
      releaseKey: releaseId || '',
      startedAt,
      profileId: profile.id,
      serverActive: false,
    };
    try {
      const res = await vitrineClient.startPlay(clientPlayId, gameId, releaseId || '');
      active.serverActive = Boolean(res.ok);
      activePlayRef.current = active;
      return true;
    } catch (err) {
      const apiErr = err as Error & { status?: number; code?: string };
      if (apiErr.code === 'play_lease_conflict' || apiErr.status === 409) {
        showToast('该账户正在另一台设备上运行这款游戏，请先在原设备结束游戏');
        return false;
      }
      if (apiErr.status === 401) {
        showToast('登录已失效，请重新登录后再开始游戏');
        return false;
      }
      // 网络不可用时保持本地优先：先开始游戏，退出后作为离线记录进入该账户队列。
      activePlayRef.current = active;
      return true;
    }
  }, [authMode, showToast]);

  useEffect(() => {
    if (authMode !== 'accounts') return;
    void flushPlayQueue();
    const onOnline = () => {
      void flushPlayQueue();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [authMode, flushPlayQueue]);

  useEffect(() => {
    if (!launchOverlay?.open || authMode !== 'accounts') return;
    const timer = window.setInterval(() => {
      const active = activePlayRef.current;
      if (!active?.serverActive) return;
      vitrineClient.heartbeatPlay(active.clientPlayId).catch(() => {});
    }, 60000);
    return () => window.clearInterval(timer);
  }, [launchOverlay?.open, authMode]);

  useEffect(() => {
    if (authMode !== 'accounts') return;
    const onHide = () => {
      const active = activePlayRef.current;
      if (!active) return;
      activePlayRef.current = null;
      finalizeActivePlayBestEffort(active);
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      onHide();
    };
  }, [authMode]);

  const persistFrontendState = useCallback((nextState: FrontendStatePayload) => {
    setFrontendState(nextState);
    try {
      localStorage.setItem(frontendStateStorageKey(), JSON.stringify(nextState));
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === frontendStateStorageKey()) {
        setFrontendState(loadLocalFrontendState());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // 同步 body 方案预设与圆角 class
  useEffect(() => {
    document.body.classList.remove(
      'preset-ps5-3d',
      'preset-artbook',
      'preset-ns',
      'preset-ps5',
      'preset-ps4',
      'ns-light',
      'radius-none',
      'radius-small',
      'radius-large'
    );
    const preset = frontendState.theme || 'ps5-3d';
    document.body.classList.add(`preset-${preset}`);
    if (preset === 'ns' && frontendState.global.nsLight) {
      document.body.classList.add('ns-light');
    }
    const rad: IconRadiusTier = frontendState.global.iconRadius || 'small';
    document.body.classList.add(`radius-${rad}`);
    document.body.classList.toggle('handheld-perf-mode', Boolean(frontendState.global.handheldPerfMode));
  }, [
    frontendState.theme,
    frontendState.global.nsLight,
    frontendState.global.iconRadius,
    frontendState.global.handheldPerfMode,
  ]);

  const refreshScreenScraper = useCallback(async () => {
    try {
      const res = await vitrineClient.getScreenScraperSource();
      setSsSource(res.screenscraper);
    } catch {
      // ignore
    }
  }, []);

  const initialBootRef = useRef(false);
  const platformsRef = useRef(platforms);
  platformsRef.current = platforms;
  const rawGamesRef = useRef(rawGames);
  rawGamesRef.current = rawGames;

  const refreshAll = useCallback(
    async (scanNow = false) => {
      const cacheKey = buildCatalogCacheKey(getApiBase(), getActiveProfile()?.id);
      let hydratedFromCache = false;

      const applyCatalogState = (
        cat: { platforms?: LibraryPlatformSummary[]; games?: LibraryGameItem[] },
        st: FrontendStatePayload
      ) => {
        const nextPlatforms = cat.platforms || [];
        const nextGames = cat.games || [];
        setPlatforms(nextPlatforms);
        setRawGames(nextGames);
        setFrontendState(st);

        const loadedIds = new Set(nextGames.map((g) => g.id));
        setSelectedPlatformId((prev) => {
          if (nextPlatforms.some((p) => p.id === prev && p.count > 0)) return prev;
          return nextPlatforms.find((p) => p.count > 0)?.id || nextPlatforms[0]?.id || 'famicom';
        });

        setSelectedGameId((prev) => {
          if (prev && loadedIds.has(prev)) return prev;
          const inLauncherSorted = nextGames
            .filter((g) => st.gameConfigs?.[g.id]?.inLauncher)
            .sort((a, b) =>
              String(st.gameConfigs?.[b.id]?.lastTouchAt || '').localeCompare(
                String(st.gameConfigs?.[a.id]?.lastTouchAt || '')
              )
            );
          if (inLauncherSorted[0]) return inLauncherSorted[0].id;
          return nextGames.find((g) => g.platformId === 'famicom')?.id || nextGames[0]?.id || '';
        });
      };

      if (!scanNow && rawGamesRef.current.length === 0) {
        const cached = await readCachedCatalog(cacheKey);
        if (cached && cached.catalog.games.length > 0) {
          hydratedFromCache = true;
          const st = loadLocalFrontendState();
          applyCatalogState(cached.catalog, st);
          setLoading(false);
          if (dualRole === 'auxiliary') {
            // 副屏由主屏通过 DualScreenBus 同步实时状态，命中本地目录缓存后跳过重复全量拉取
            try {
              const health = await vitrineClient.getHealth();
              const libRes = await vitrineClient.getLibraries(health);
              setBackendOnline(true);
              setBackendError(null);
              setLibraries(libRes.libraries || []);
            } catch {
              setBackendOnline(false);
            }
            return;
          }
        }
      }

      try {
        if (scanNow) {
          await vitrineClient.triggerScan().catch(() => {});
        }
        const cat = await vitrineClient.getCatalog(scanNow);
        const [libRes, jobsRes] = await Promise.all([
          vitrineClient.getLibraries(cat.health),
          vitrineClient.getJobs().catch(() => ({ ok: true, jobs: [] as SyncJobItem[] })),
        ]);

        setBackendOnline(true);
        setBackendError(null);
        const st = loadLocalFrontendState();
        applyCatalogState(cat, st);
        setLibraries(libRes.libraries || []);
        setJobs(jobsRes.jobs || []);
        void writeCachedCatalog(cacheKey, cat);

        refreshScreenScraper();
      } catch (err: unknown) {
        setBackendOnline(false);
        setBackendError((err as Error).message || '无法连接服务端');
        if (hydratedFromCache || rawGamesRef.current.length > 0) {
          setLibraries([
            {
              id: 'web-cached-catalog',
              name: '本地缓存目录（离线）',
              kind: 'local',
              url: getApiBase() || 'http://127.0.0.1:8780',
              enabled: true,
              writable: false,
              status: {
                online: false,
                gamesCount: rawGamesRef.current.length,
                message: '当前离线，正使用最近一次同步的服务端目录缓存',
              },
            },
          ]);
          return;
        }
        const restoredState = loadLocalFrontendState();

        let activeGames: LibraryGameItem[] = [];
        let activePlatforms: LibraryPlatformSummary[] = [];
        if (isAndroidNativeHost()) {
          try {
            const rawLocal = await androidHost.scanLocalGames();
            if (rawLocal) {
              const parsedLocal = JSON.parse(rawLocal) as {
                games?: LibraryGameItem[];
                platforms?: LibraryPlatformSummary[];
              };
              if (Array.isArray(parsedLocal.games) && parsedLocal.games.length > 0) {
                activeGames = parsedLocal.games;
                activePlatforms = parsedLocal.platforms || [];
              }
            }
          } catch {
            // 原生扫描失败时继续用离线样本兜底。
          }
        }

        if (activeGames.length === 0) {
          activeGames = OFFLINE_FALLBACK_GAMES;
          activePlatforms = OFFLINE_FALLBACK_PLATFORMS;
        }

        setFrontendState(restoredState);
        setRawGames(activeGames);
        setPlatforms(activePlatforms);
        setLibraries([
          {
            id: 'web-offline-demo',
            name: '离线演示样本库',
            kind: 'local',
            url: getApiBase() || 'http://127.0.0.1:8780',
            enabled: true,
            writable: false,
            status: {
              online: false,
              gamesCount: activeGames.length,
              message: '未连接服务端；可在游戏库浏览演示样本或选择本机 ROM 试玩',
            },
          },
        ]);
        setSelectedPlatformId((prev) =>
          activePlatforms.some((p) => p.id === prev) ? prev : activePlatforms[0]?.id || 'famicom'
        );
        setSelectedGameId((prev) =>
          activeGames.some((g) => g.id === prev) ? prev : activeGames[0]?.id || ''
        );
      } finally {
        setLoading(false);
      }
    },
    [dualRole, refreshScreenScraper]
  );

  useEffect(() => {
    if (initialBootRef.current) return;
    initialBootRef.current = true;
    refreshAll(false);
  }, [refreshAll]);

  const combinedJobs = useMemo(() => [...localJobs, ...jobs], [localJobs, jobs]);
  const hasActiveServerJobs = useMemo(
    () => jobs.some((j) => j.state === 'queued' || j.state === 'running'),
    [jobs]
  );

  useEffect(() => {
    if (!backendOnline || !hasActiveServerJobs) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await vitrineClient.getJobs();
        const nextJobs = res.jobs || [];
        setJobs(nextJobs);
        if (!nextJobs.some((j) => j.state === 'queued' || j.state === 'running')) {
          await refreshAll(false);
          showToast('服务端后台任务已完成');
        }
      } catch {
        // ignore
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [backendOnline, hasActiveServerJobs, refreshAll, showToast]);

  const loadGameDetail = useCallback(
    async (workKey: string) => {
      if (!backendOnline || !workKey) return;
      try {
        const platId = rawGamesRef.current.find((g) => g.id === workKey)?.platformId;
        const plat = platformsRef.current.find((p) => p.id === platId);
        const detailed = await vitrineClient.getWorkDetail(workKey, plat);
        setRawGames((prev) => prev.map((g) => (g.id === workKey ? { ...g, ...detailed } : g)));
      } catch {
        // ignore
      }
    },
    [backendOnline]
  );

  const getGameConfig = useCallback(
    (gameId: string): GameConfigEntry => frontendState.gameConfigs?.[gameId] || {},
    [frontendState.gameConfigs]
  );

  const getMergedGameDisplay = useCallback(
    (game: LibraryGameItem): LibraryGameItem => {
      const ov = frontendState.gameConfigs?.[game.id]?.overrides;
      if (!ov) return game;
      return {
        ...game,
        title: ov.title || game.title,
        developer: ov.developer || game.developer,
        releaseDate: ov.releaseDate || game.releaseDate,
        genre: ov.genre || game.genre,
        synopsis: ov.synopsis || game.synopsis,
      };
    },
    [frontendState.gameConfigs]
  );

  const getEffectiveConfig = useCallback(
    (game: LibraryGameItem): EffectiveConfig => {
      const pDef = frontendState.platformDefaults?.[game.platformId] || {};
      const pMeta = platforms.find((p) => p.id === game.platformId);
      const ov = frontendState.gameConfigs?.[game.id]?.overrides || {};
      const g = frontendState.global;
      const isCenter = g.queuePos === 'center';
      return {
        metaTier: ov.metaTier || pDef.metaTier || g.metaTier || '3',
        showText: isCenter ? false : typeof ov.showText === 'boolean' ? ov.showText : g.showText,
        videoAutoPlay: Boolean(g.videoAutoPlay),
        videoDelaySec: Number(ov.videoDelaySec || g.videoDelaySec || 15),
        modelMode: ov.modelMode || pDef.modelMode || pMeta?.defaultModel || 'box',
      };
    },
    [frontendState, platforms]
  );

  const launcherGames = useMemo(() => {
    const gcfgs = frontendState.gameConfigs || {};
    return games
      .filter((g) => gcfgs[g.id]?.inLauncher)
      .sort((a, b) => String(gcfgs[b.id]?.lastTouchAt || '').localeCompare(String(gcfgs[a.id]?.lastTouchAt || '')));
  }, [games, frontendState.gameConfigs]);

  const setQueuePos = useCallback(
    (pos: QueuePosition) => {
      const g = frontendState.global;
      if (pos === g.queuePos) return;
      let nextGlobal = { ...g, queuePos: pos };
      if (pos === 'center') {
        nextGlobal = {
          ...nextGlobal,
          savedBeforeCenter: { iconSize: g.iconSize, showText: g.showText },
          iconSize: 'large',
          showText: false,
        };
      } else if (g.queuePos === 'center' && g.savedBeforeCenter) {
        nextGlobal = {
          ...nextGlobal,
          iconSize: g.savedBeforeCenter.iconSize,
          showText: g.savedBeforeCenter.showText,
        };
      }
      persistFrontendState({ ...frontendState, global: nextGlobal });
    },
    [frontendState, persistFrontendState]
  );

  const updateGlobalSettings = useCallback(
    (patch: Partial<FrontendStatePayload['global']>, theme?: FrontendTheme) => {
      const nextTheme = theme || frontendState.theme;
      const themeChanged = Boolean(theme && theme !== frontendState.theme);
      const isCenter = (patch.queuePos || frontendState.global.queuePos) === 'center';
      const nextIconSize =
        patch.iconSize ||
        (themeChanged && !isCenter ? THEME_DEFAULT_ICON_SIZE[nextTheme] : frontendState.global.iconSize);
      const nextGlobal = {
        ...frontendState.global,
        ...patch,
        iconSize: nextIconSize,
      };
      persistFrontendState({
        ...frontendState,
        theme: nextTheme,
        global: nextGlobal,
      });
      if (dualRole === 'auxiliary' && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('vitrine:aux-command', {
            detail: { type: 'UPDATE_GLOBAL_SETTINGS', patch, theme, timestamp: Date.now() },
          })
        );
      }
    },
    [dualRole, frontendState, persistFrontendState]
  );

  const updatePlatformDefault = useCallback(
    (pid: string, patch: { modelMode?: ModelMode; metaTier?: BackgroundMetaTier; note?: string }) => {
      const nextMap = {
        ...frontendState.platformDefaults,
        [pid]: { ...(frontendState.platformDefaults?.[pid] || {}), ...patch },
      };
      persistFrontendState({ ...frontendState, platformDefaults: nextMap });
    },
    [frontendState, persistFrontendState]
  );

  const updateGameConfig = useCallback(
    (gameId: string, patch: Partial<GameConfigEntry>) => {
      const cur = frontendState.gameConfigs?.[gameId] || {};
      const merged: GameConfigEntry = {
        ...cur,
        ...patch,
        overrides: patch.overrides !== undefined ? patch.overrides : cur.overrides,
      };
      const hasCustom = Boolean(
        merged.overrides &&
          Object.values(merged.overrides).some((v) => v !== undefined && v !== '')
      );
      merged.hasCustomConfig = hasCustom;
      persistFrontendState({
        ...frontendState,
        gameConfigs: { ...frontendState.gameConfigs, [gameId]: merged },
      });
    },
    [frontendState, persistFrontendState]
  );

  const clearGameOverride = useCallback(
    (gameId: string) => {
      const cur = frontendState.gameConfigs?.[gameId] || {};
      if (cur.configLocked) {
        showToast('该游戏配置已锁定，请先解锁');
        return;
      }
      updateGameConfig(gameId, { overrides: {}, hasCustomConfig: false });
      showToast('已恢复上级默认设置');
    },
    [frontendState.gameConfigs, showToast, updateGameConfig]
  );

  const clearUnlockedConfigs = useCallback(async () => {
    const next = { ...frontendState.gameConfigs };
    let cleared = 0;
    Object.keys(next).forEach((k) => {
      if (!next[k]?.configLocked && next[k]?.hasCustomConfig) {
        next[k] = { ...next[k], overrides: {}, hasCustomConfig: false };
        cleared++;
      }
    });
    persistFrontendState({ ...frontendState, gameConfigs: next });
    showToast(`已清空 ${cleared} 项未锁定独立配置`);
  }, [frontendState, persistFrontendState, showToast]);

  const clearLauncherByRule = useCallback(
    async (rule: 'lt10' | 'after50' | 'all') => {
      const next = { ...frontendState.gameConfigs };
      let removed = 0;
      launcherGames.forEach((g, idx) => {
        const mins = next[g.id]?.playMinutes || 0;
        if (rule === 'all' || (rule === 'lt10' && mins < 10) || (rule === 'after50' && idx >= 50)) {
          next[g.id] = { ...(next[g.id] || {}), inLauncher: false };
          removed++;
        }
      });
      persistFrontendState({ ...frontendState, gameConfigs: next });
      showToast(`已从启动页移除 ${removed} 款游戏`);
    },
    [frontendState, launcherGames, persistFrontendState, showToast]
  );

  const addAppTile = useCallback(
    (app: Omit<AppTileItem, 'id'>) => {
      const item: AppTileItem = { ...app, id: `app-${Date.now().toString(36)}` };
      persistFrontendState({ ...frontendState, apps: [...frontendState.apps, item] });
      showToast(`已添加应用 ${item.name}`);
    },
    [frontendState, persistFrontendState, showToast]
  );

  const removeAppTile = useCallback(
    (id: string) => {
      persistFrontendState({
        ...frontendState,
        apps: frontendState.apps.filter((a) => a.id !== id),
      });
    },
    [frontendState, persistFrontendState]
  );

  const exportFrontendStateJson = useCallback(() => JSON.stringify(frontendState, null, 2), [frontendState]);

  const importFrontendStateJson = useCallback(
    (jsonText: string) => {
      const parsed = JSON.parse(jsonText) as Partial<FrontendStatePayload>;
      const merged: FrontendStatePayload = {
        ...DEFAULT_FRONTEND_STATE,
        ...parsed,
        global: { ...DEFAULT_FRONTEND_STATE.global, ...(parsed.global || {}) },
        platformDefaults: { ...DEFAULT_FRONTEND_STATE.platformDefaults, ...(parsed.platformDefaults || {}) },
        gameConfigs: parsed.gameConfigs || {},
        apps: Array.isArray(parsed.apps) ? parsed.apps : DEFAULT_FRONTEND_STATE.apps,
      };
      persistFrontendState(merged);
      showToast('已导入网页端应用配置');
    },
    [persistFrontendState, showToast]
  );

  const openGameDetail = useCallback(
    (gameId: string, fromRoute?: AppRoute) => {
      sound.playSelect();
      setSelectedGameId(gameId);
      setDetailBackRoute(fromRoute || route);
      setRoute('game-detail');
    },
    [route, setRoute]
  );

  const openVersionModal = useCallback((gameId: string, launchAfterPick = false) => {
    setVersionModal({ gameId, launchAfterPick });
  }, []);

  const closeVersionModal = useCallback(() => setVersionModal(null), []);

  const openGameMenu = useCallback((gameId: string, tab: 'menu' | 'config' = 'menu', anchorEl?: HTMLElement | null) => {
    sound.playModalOpen();
    let anchorRect: GameMenuAnchorRect | undefined;
    if (anchorEl && typeof anchorEl.getBoundingClientRect === 'function') {
      const r = anchorEl.getBoundingClientRect();
      if (r.width > 0 || r.height > 0) {
        anchorRect = {
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
        };
      }
    }
    setGameMenu({ gameId, tab, anchorRect });
  }, []);

  const closeGameMenu = useCallback(() => setGameMenu(null), []);

  const openSettings = useCallback((tab: SettingsTab = 'libraries') => {
    sound.playModalOpen();
    setSettingsModal({ open: true, tab });
  }, []);

  const closeSettings = useCallback(() => setSettingsModal((s) => ({ ...s, open: false })), []);

  const resolveConfirm = useCallback((ok: boolean) => {
    setConfirmState(null);
    const fn = confirmResolverRef.current;
    confirmResolverRef.current = null;
    if (fn) fn(ok);
  }, []);

  const confirmAction = useCallback(
    (message: string, title?: string, confirmLabel?: string): Promise<boolean> => {
      if (confirmResolverRef.current) {
        confirmResolverRef.current(false);
        confirmResolverRef.current = null;
      }
      sound.playModalOpen();
      setConfirmState({ title, message, confirmLabel });
      return new Promise<boolean>((resolve) => {
        confirmResolverRef.current = resolve;
      });
    },
    []
  );

  const ensureAndroidStorageForExternal = useCallback(async (): Promise<boolean> => {
    if (!isAndroidNativeHost()) return false;
    if (await androidHost.hasStoragePermission()) return true;
    await androidHost.requestStoragePermission().catch(() => false);
    showToast('请授予 VITRINE「所有文件访问权限」，授权后回来重新启动');
    return false;
  }, [showToast]);

  const requestAndroidRomFolderAccess = useCallback((): void => {
    void androidHost.requestRomFolderAccess().catch(() => false);
    showToast('请在系统文件夹选择器中选择 VITRINE 文件夹，授权后重新点击启动');
  }, [showToast]);

  const launchServerRomExternally = useCallback(
    async (game: LibraryGameItem, release: LibraryReleaseItem): Promise<boolean> => {
      if (!isAndroidNativeHost()) return false;
      if (!(await ensureAndroidStorageForExternal())) return true;

      try {
        // 轻量预检只请求文件列表，不触发 ROM/多文件打包；authFetch 会在 401 时刷新当前档案 Token。
        const preflight = await authFetch(vitrineClient.getRomFilesUrl(release.id), {
          headers: { Accept: 'application/json' },
        });
        if (!preflight.ok) {
          showToast(`读取 ROM 文件列表失败（HTTP ${preflight.status}）`);
          return false;
        }
        const token = getApiToken();
        if (!token) {
          showToast('登录已失效，请重新登录账户后再启动游戏');
          return false;
        }
        const result = parseAndroidBridgeResult(
          await androidHost.downloadAndLaunchRom(
            game.platformId,
            release.id,
            release.filename || 'rom.bin',
            game.title,
            token
          )
        );
        if (result.ok) {
          showToast(result.message || '正在下载并启动外部模拟器…');
          return true;
        }
        if (result.error === 'storage_permission_required') {
          void ensureAndroidStorageForExternal();
          return true;
        }
        if (result.error === 'folder_permission_required') {
          requestAndroidRomFolderAccess();
          return true;
        }
        showToast(result.message || '外部模拟器启动失败');
        return false;
      } catch (err) {
        showToast(`外部模拟器启动失败：${(err as Error).message || '网络错误'}`);
        return false;
      }
    },
    [ensureAndroidStorageForExternal, requestAndroidRomFolderAccess, showToast]
  );

  const launchLocalRomExternally = useCallback(
    async (game: LibraryGameItem, release: LibraryReleaseItem): Promise<boolean> => {
      if (!isAndroidNativeHost()) return false;
      if (!(await ensureAndroidStorageForExternal())) return true;
      const result = parseAndroidBridgeResult(
        await androidHost.launchExternalRom(game.platformId, release.absPath)
      );
      if (result.ok) {
        showToast(result.message || `已启动外部模拟器运行 ${game.title}`);
        return true;
      }
      if (result.error === 'storage_permission_required') {
        void ensureAndroidStorageForExternal();
        return true;
      }
      if (result.error === 'folder_permission_required') {
        requestAndroidRomFolderAccess();
        return true;
      }
      if (result.error === 'file_outside_saf_tree' && result.message) {
        showToast(result.message);
      }
      // 没有检测到 RetroArch 核心/模拟器时继续尝试旧 standalone Intent；若仍失败则回到内嵌 Web 核心。
      const pkg = ANDROID_EMULATOR_PACKAGES[game.platformId] || '';
      if (pkg) {
        const launched = await androidHost.launchExternalEmulator(pkg, release.absPath);
        if (launched) {
          showToast(`已拉起模拟器运行 ${game.title}`);
          return true;
        }
      }
      return false;
    },
    [ensureAndroidStorageForExternal, requestAndroidRomFolderAccess, showToast]
  );

  const launchGame = useCallback(
    async (gameId: string, overrideReleaseId?: string) => {
      const game = games.find((g) => g.id === gameId);
      if (!game) return;
      const cfg = getGameConfig(gameId);
      const chosenId = overrideReleaseId || cfg.selectedReleaseId;

      if (!overrideReleaseId && game.releases.length > 1 && !cfg.firstLaunchChosen) {
        setVersionModal({ gameId, launchAfterPick: true });
        return;
      }

      sound.playCartridgeSnap();
      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      const targetRel = game.releases.find((r) => r.id === chosenId) || game.releases[0];
      updateGameConfig(gameId, {
        inLauncher: true,
        lastTouchAt: nowStr,
        firstLaunchChosen: true,
        selectedReleaseId: targetRel?.id,
      });

      const romAbs = targetRel?.absPath || '';
      if (isAndroidNativeHost() && targetRel) {
        if (romAbs && (await launchLocalRomExternally(game, targetRel))) return;
        if (
          !romAbs &&
          ANDROID_PREFER_EXTERNAL_PLATFORMS.has(game.platformId) &&
          (await launchServerRomExternally(game, targetRel))
        ) {
          return;
        }
      }

      if (game.platformId === 'famicom') {
        if (!(await startAccountPlay(game.id, targetRel?.id))) return;
        setLaunchOverlay({
          open: true,
          game,
          releaseId: targetRel?.id,
          prep: {
            ok: true,
            mode: 'web_fc_wasm',
            launchPath: targetRel?.relPath || targetRel?.filename || '',
            note: 'FC 网页端内嵌模拟器已就绪',
          },
        });
        return;
      }

      if (RETRO_WASM_CORES[game.platformId]) {
        if (!(await startAccountPlay(game.id, targetRel?.id))) return;
        setLaunchOverlay({
          open: true,
          game,
          releaseId: targetRel?.id,
          prep: {
            ok: true,
            mode: 'web_retro_wasm' as LaunchPrepareResponse['mode'],
            launchPath: targetRel?.relPath || targetRel?.filename || '',
            note: `已匹配 RetroArch Wasm 核心 (${RETRO_WASM_CORES[game.platformId].label})`,
          },
        });
        return;
      }

      setLaunchOverlay({
        open: true,
        game,
        releaseId: targetRel?.id,
        prep: {
          ok: true,
          mode: 'pending_impl',
          launchPath: targetRel?.relPath || targetRel?.filename || '—',
          sizeBytes: targetRel?.sizeBytes,
          note: '重型主机/PC 平台支持通过本机伴侣服务 (http://127.0.0.1:8781)、vitrine:// 协议或直接下载 ROM 运行。',
        },
      });
    },
    [
      games,
      getGameConfig,
      launchLocalRomExternally,
      launchServerRomExternally,
      showToast,
      startAccountPlay,
      updateGameConfig,
    ]
  );

  const launchCardBundleRom = useCallback(
    (bundle: ParsedCardBundle) => {
      if (!bundle.romBytes) return;
      const pid = bundle.metadata.platformId || 'famicom';
      const fakeGame: LibraryGameItem = {
        id: bundle.metadata.workKey || `card-${Date.now()}`,
        platformId: pid,
        platformName: bundle.metadata.platformShort || pid,
        platformShort: bundle.metadata.platformShort || pid.toUpperCase(),
        accent: '#38bdf8',
        title: bundle.metadata.title,
        titleEn: bundle.metadata.titleEn || bundle.metadata.title,
        developer: bundle.metadata.developer || '',
        publisher: '',
        releaseDate: bundle.metadata.releaseDate || '',
        genre: '',
        players: '1 人',
        synopsis: bundle.metadata.synopsis || '',
        media: { cover: bundle.coverDataUrl },
        releases: [],
        hasLocal: true,
        hasNas: false,
        syncState: 'local_only',
        scraped: true,
        sizeBytes: bundle.romBytes.byteLength,
      };
      setLaunchOverlay({
        open: true,
        game: fakeGame,
        bundledRomBytes: bundle.romBytes,
        bundledRomFilename: bundle.romFilename || bundle.metadata.romFilename || 'card.rom',
        prep: {
          ok: true,
          mode:
            pid === 'famicom'
              ? 'web_fc_wasm'
              : RETRO_WASM_CORES[pid]
                ? ('web_retro_wasm' as LaunchPrepareResponse['mode'])
                : 'pending_impl',
        },
      });
    },
    []
  );

  const finishWebPlaySession = useCallback(
    async (gameId: string, playedSeconds: number) => {
      const cfg = getGameConfig(gameId);
      const addMins = playedSeconds >= 10 ? Math.max(1, Math.round(playedSeconds / 60)) : 0;
      updateGameConfig(gameId, {
        inLauncher: true,
        lastTouchAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
        playMinutes: (cfg.playMinutes || 0) + addMins,
      });
      const active = activePlayRef.current;
      activePlayRef.current = null;
      setLaunchOverlay(null);
      if (addMins > 0) {
        showToast(`已退出游戏并返回展柜（本次记录 ${addMins} 分钟）`);
      }
      const currentProfile = getActiveProfile();
      if (active && currentProfile && active.profileId === currentProfile.id) {
        const payload: PendingPlayPayload = {
          client_play_id: active.clientPlayId,
          work_key: active.workKey,
          release_key: active.releaseKey,
          started_at: active.startedAt,
          ended_at: new Date().toISOString(),
          active_seconds: Math.max(0, Math.round(playedSeconds)),
          source: 'offline',
        };
        if (active.serverActive) {
          try {
            await vitrineClient.finishPlay({
              client_play_id: payload.client_play_id,
              active_seconds: payload.active_seconds,
              work_key: payload.work_key,
              release_key: payload.release_key,
              started_at: payload.started_at,
              ended_at: payload.ended_at,
            });
          } catch {
            enqueuePlay(active.profileId, payload);
          }
        } else {
          enqueuePlay(active.profileId, payload);
        }
      }
    },
    [getGameConfig, showToast, updateGameConfig]
  );

  const selectGameRelease = useCallback(
    (gameId: string, releaseId: string, launchNow = false) => {
      updateGameConfig(gameId, { selectedReleaseId: releaseId, firstLaunchChosen: true });
      setVersionModal(null);
      if (launchNow) {
        launchGame(gameId, releaseId);
      }
    },
    [launchGame, updateGameConfig]
  );

  const launchApp = useCallback(
    async (app: AppTileItem) => {
      sound.playSelect();
      if (app.packageName && isAndroidNativeHost()) {
        const ok = await androidHost.launchExternalEmulator(app.packageName, '').catch(() => false);
        if (ok) {
          showToast(`正在打开 ${app.name}`);
          return;
        }
      }
      const targetUrl = (app.launchUrl || app.packageName || '').trim();
      if (/^https?:\/\//i.test(targetUrl)) {
        window.open(targetUrl, '_blank', 'noopener,noreferrer');
        showToast(`已在新标签页打开 ${app.name}`);
        return;
      }
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(targetUrl)) {
        window.location.href = targetUrl;
        showToast(`已尝试唤起协议 ${targetUrl}`);
        return;
      }
      setLaunchOverlay({ open: true, app });
    },
    [showToast]
  );

  const closeLaunchOverlay = useCallback(() => setLaunchOverlay(null), []);

  const pullGamesToLocal = useCallback(
    async (payload: { gameKeys?: string[]; platformId?: string }) => {
      if (!backendOnline) {
        showToast('需要连接服务端才能缓存 ROM 到浏览器本地');
        return;
      }
      const targets = payload.gameKeys?.length
        ? games.filter((g) => payload.gameKeys!.includes(g.id))
        : payload.platformId
          ? games.filter((g) => g.platformId === payload.platformId).slice(0, 30)
          : [];
      if (targets.length === 0) return;

      const jobId = `opfs-${Date.now()}`;
      setLocalJobs((prev) => [
        ...prev,
        {
          jobId,
          type: 'nas_pull',
          title: `缓存 ROM 到浏览器 (${targets.length})`,
          state: 'running',
          total: targets.length,
          completed: 0,
          failed: 0,
          message: '准备拉取...',
        },
      ]);

      let done = 0;
      let failed = 0;
      for (const g of targets) {
        const rel = g.releases[0];
        if (!rel || rel.sizeBytes === 0) {
          failed++;
        } else {
          try {
            const bytes = await vitrineClient.fetchRomBytes(rel.id);
            await putCachedRom(rel.id, rel.filename, bytes);
            markReleaseCached(rel.id);
            done++;
          } catch {
            failed++;
          }
        }
        setLocalJobs((prev) =>
          prev.map((j) =>
            j.jobId === jobId
              ? { ...j, completed: done + failed, failed, currentFile: rel?.filename || g.title }
              : j
          )
        );
      }

      setLocalJobs((prev) => prev.filter((j) => j.jobId !== jobId));
      showToast(`浏览器本地缓存完成：成功 ${done} 个${failed ? `，跳过/失败 ${failed} 个` : ''}`);
    },
    [backendOnline, games, markReleaseCached, showToast]
  );

  const removeLocalCopy = useCallback(
    async (gameKey: string) => {
      const target = games.find((g) => g.id === gameKey);
      if (!target) return;
      for (const rel of target.releases) {
        await deleteCachedRom(rel.id);
      }
      setCachedReleaseIds(new Set(listCachedRoms().map((c) => c.releaseId)));
      showToast(`已清理「${target.title}」的浏览器本地 ROM 缓存`);
    },
    [games, showToast]
  );

  const scrapeGame = useCallback(
    async (gameKey: string) => {
      if (!backendOnline) {
        showToast('需要连接服务端才能调用 ScreenScraper 刮削');
        return;
      }
      try {
        await vitrineClient.scrapeGame(gameKey);
        const jobsRes = await vitrineClient.getJobs();
        setJobs(jobsRes.jobs || []);
        showToast('已触发服务端 ScreenScraper 刮削任务');
      } catch (err: unknown) {
        showToast(`刮削请求失败: ${(err as Error).message}`);
      }
    },
    [backendOnline, showToast]
  );

  const saveServerMetadata = useCallback(
    async (
      workKey: string,
      overrides: {
        title_zh?: string;
        developer?: string;
        release_date?: string;
        genres?: string[];
        synopsis?: string;
      }
    ): Promise<boolean> => {
      if (!backendOnline) return false;
      try {
        await vitrineClient.saveWorkMetadata(workKey, overrides);
        await loadGameDetail(workKey);
        showToast('已同步元数据覆写到服务端');
        return true;
      } catch (err: unknown) {
        showToast(`服务端同步未写入（已保留本地覆写）: ${(err as Error).message}`);
        return false;
      }
    },
    [backendOnline, loadGameDetail, showToast]
  );

  const value: VitrineContextValue = {
    loading,
    backendOnline,
    backendError,
    toastText,
    showToast,
    route,
    setRoute,
    dualRole,
    dualActive,
    setDualRole,
    dualAppsOpenNonce,
    triggerDualAppsOpen,
    launcherTab,
    setLauncherTab,
    selectedPlatformId,
    setSelectedPlatformId,
    libraryBindFilter,
    setLibraryBindFilter,
    librarySearchQuery,
    setLibrarySearchQuery,
    showEmptyPlatforms,
    setShowEmptyPlatforms,
    dualLibraryViewMode,
    setDualLibraryViewMode,
    selectedGameId,
    setSelectedGameId,
    detailBackRoute,
    openGameDetail,
    platforms,
    games,
    launcherGames,
    libraries,
    frontendState,
    jobs: combinedJobs,
    ssSource,
    cachedReleaseIds,
    getGameConfig,
    getEffectiveConfig,
    getMergedGameDisplay,
    setQueuePos,
    updateGlobalSettings,
    updatePlatformDefault,
    updateGameConfig,
    clearGameOverride,
    clearUnlockedConfigs,
    clearLauncherByRule,
    addAppTile,
    removeAppTile,
    exportFrontendStateJson,
    importFrontendStateJson,
    versionModal,
    openVersionModal,
    closeVersionModal,
    selectGameRelease,
    gameMenu,
    openGameMenu,
    closeGameMenu,
    settingsModal,
    openSettings,
    closeSettings,
    confirmState,
    confirmAction,
    resolveConfirm,
    launchOverlay,
    launcherVideoStatus,
    launcherVideoCountdown,
    setLauncherVideoStatus,
    setLauncherVideoCountdown,
    launcherVideoPlayNonce,
    triggerLauncherVideoPlay,
    launchGame,
    launchCardBundleRom,
    launchApp,
    finishWebPlaySession,
    closeLaunchOverlay,
    markReleaseCached,
    loadGameDetail,
    refreshAll,
    pullGamesToLocal,
    removeLocalCopy,
    scrapeGame,
    saveServerMetadata,
    refreshScreenScraper,
  };

  return <VitrineContext.Provider value={value}>{children}</VitrineContext.Provider>;
};

export function useVitrine(): VitrineContextValue {
  const ctx = useContext(VitrineContext);
  if (!ctx) throw new Error('useVitrine must be used inside VitrineProvider');
  return ctx;
}
