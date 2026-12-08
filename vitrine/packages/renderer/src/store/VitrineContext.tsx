import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppTileItem,
  BackgroundMetaTier,
  FrontendStatePayload,
  FrontendTheme,
  GameConfigEntry,
  IconSizeTier,
  LibraryGameItem,
  LibraryPlatformSummary,
  LibrarySource,
  ModelMode,
  QueuePosition,
  SyncJobItem,
} from '@vitrine/core';
import { LaunchPrepareResponse, ScreenScraperSourceStatus, getApiBase, vitrineClient } from '../api/vitrineClient';
import { sound } from '../utils/audioEngine';
import { makeFallbackCover, makeFallbackFanart, makeFallbackScreenshot } from '../utils/coverArt';

export type AppRoute = 'launcher' | 'launcher-all' | 'library-platforms' | 'library-list' | 'game-detail';
export type LauncherTab = 'games' | 'apps';
export type SettingsTab = 'libraries' | 'global' | 'platforms' | 'custom' | 'screenscraper' | 'cleanup';

const OFFLINE_STATE_STORAGE_KEY = 'vitrine_offline_state_v1';

const ANDROID_EMULATOR_PACKAGES: Record<string, string> = {
  '3ds': 'org.azahar_emu.azahar',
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
        libraryId: 'android-standalone',
        libraryKind: 'local',
        libraryName: '本机离线展陈库',
        sizeBytes: 524288,
        isLocal: true,
      },
    ],
    hasLocal: true,
    hasNas: false,
    syncState: 'local_only',
    scraped: true,
    sizeBytes: 524288,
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
  makeOfflineGame(
    'demo-psp-gow',
    'psp',
    'PlayStation Portable',
    'PSP',
    '#ec4899',
    '战神：奥林匹斯之链',
    'Chains of Olympus',
    'Ready at Dawn',
    '2008-03-04',
    '动作冒险',
    '奎托斯在太阳神被绑架后深入冥界拯救世界，掌机机能极限级动作大片。',
    '#111827'
  ),
];

const OFFLINE_FALLBACK_PLATFORMS: LibraryPlatformSummary[] = [
  { id: 'famicom', name: 'Family Computer', short: 'FC', year: 1983, manufacturer: 'Nintendo', accent: '#E04F44', defaultModel: 'vc', count: 1, localCount: 1, nasCount: 0 },
  { id: 'gb', name: 'Game Boy', short: 'GB', year: 1989, manufacturer: 'Nintendo', accent: '#84cc16', defaultModel: 'vc', count: 1, localCount: 1, nasCount: 0 },
  { id: 'gba', name: 'Game Boy Advance', short: 'GBA', year: 2001, manufacturer: 'Nintendo', accent: '#6366f1', defaultModel: 'vc', count: 1, localCount: 1, nasCount: 0 },
  { id: 'sfc', name: 'Super Famicom', short: 'SFC', year: 1990, manufacturer: 'Nintendo', accent: '#f59e0b', defaultModel: 'box', count: 1, localCount: 1, nasCount: 0 },
  { id: 'psx', name: 'PlayStation', short: 'PS1', year: 1994, manufacturer: 'Sony', accent: '#38bdf8', defaultModel: 'box', count: 1, localCount: 1, nasCount: 0 },
  { id: 'psp', name: 'PlayStation Portable', short: 'PSP', year: 2004, manufacturer: 'Sony', accent: '#ec4899', defaultModel: 'vc', count: 1, localCount: 1, nasCount: 0 },
];

const DEFAULT_FRONTEND_STATE: FrontendStatePayload = {
  theme: 'ps5-3d',
  global: {
    queuePos: 'bottom',
    iconSize: 'medium',
    metaTier: '3',
    showText: true,
    launcherLimit: 10,
    videoDelaySec: 5,
    writeNasMetadata: true,
    nsLight: false,
    spatialBackdrop: true,
    savedBeforeCenter: { iconSize: 'medium', showText: true },
  },
  platformDefaults: {
    famicom: { modelMode: 'vc', note: 'FC 默认 VC CRT 电视展台' },
    gb: { modelMode: 'vc', note: 'GB 默认 VC 掌机展台' },
    gbc: { modelMode: 'vc', note: 'GBC 默认 VC 掌机展台' },
    gba: { modelMode: 'vc', note: 'GBA 默认 VC 掌机展台' },
    psp: { modelMode: 'vc', note: 'PSP 默认 VC 掌机展台' },
    sfc: { modelMode: 'box', note: 'SFC 默认展示盒装' },
    psx: { modelMode: 'box', note: 'PS1 默认展示 Jewel 盒装' },
  },
  gameConfigs: {
    'demo-1278': { inLauncher: true, lastTouchAt: '2026-12-08 09:05:00', playMinutes: 45, firstLaunchChosen: true },
    'demo-gb-links': { inLauncher: true, lastTouchAt: '2026-12-08 09:04:00', playMinutes: 30, firstLaunchChosen: true },
    'demo-gba-zm': { inLauncher: true, lastTouchAt: '2026-12-08 09:03:00', playMinutes: 25, firstLaunchChosen: true },
    'demo-sfc-smw': { inLauncher: true, lastTouchAt: '2026-12-08 09:02:00', playMinutes: 20, firstLaunchChosen: true },
    'demo-psx-sotn': { inLauncher: true, lastTouchAt: '2026-12-08 09:01:00', playMinutes: 60, firstLaunchChosen: true },
    'demo-psp-gow': { inLauncher: true, lastTouchAt: '2026-12-08 09:00:00', playMinutes: 15, firstLaunchChosen: true },
  },
  apps: [
    {
      id: 'app-kodi',
      name: 'Kodi 影音中心',
      subtitle: '家庭影院与媒体播放',
      packageName: 'org.xbmc.kodi',
      color: '#0284c7',
      glyph: 'KODI',
      preset: true,
    },
  ],
};

interface EffectiveConfig {
  metaTier: BackgroundMetaTier;
  showText: boolean;
  videoDelaySec: number;
  modelMode: ModelMode;
}

interface LaunchOverlayState {
  open: boolean;
  game?: LibraryGameItem;
  app?: AppTileItem;
  prep?: LaunchPrepareResponse;
  releaseId?: string;
}

interface VitrineContextValue {
  loading: boolean;
  backendOnline: boolean;
  toastText: string | null;
  showToast: (msg: string) => void;

  route: AppRoute;
  setRoute: (r: AppRoute) => void;
  launcherTab: LauncherTab;
  setLauncherTab: (t: LauncherTab) => void;
  selectedPlatformId: string;
  setSelectedPlatformId: (pid: string) => void;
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

  // 弹窗与交互
  versionModal: { gameId: string; launchAfterPick: boolean } | null;
  openVersionModal: (gameId: string, launchAfterPick?: boolean) => void;
  closeVersionModal: () => void;
  selectGameRelease: (gameId: string, releaseId: string, launchNow?: boolean) => void;

  gameMenu: { gameId: string; tab: 'menu' | 'config' } | null;
  openGameMenu: (gameId: string, tab?: 'menu' | 'config') => void;
  closeGameMenu: () => void;

  settingsModal: { open: boolean; tab: SettingsTab };
  openSettings: (tab?: SettingsTab) => void;
  closeSettings: () => void;

  launchOverlay: LaunchOverlayState | null;
  launchGame: (gameId: string, overrideReleaseId?: string, forceCache?: boolean) => Promise<void>;
  launchApp: (app: AppTileItem) => void;
  closeLaunchOverlay: () => void;

  // 库扫描、NAS 拉取与刮削
  refreshAll: (scanNow?: boolean) => Promise<void>;
  pullGamesToLocal: (payload: { gameKeys?: string[]; platformId?: string; targetLibraryId?: string; includeVideo?: boolean }) => Promise<void>;
  removeLocalCopy: (gameKey: string) => Promise<void>;
  scrapeGame: (gameKey: string) => Promise<void>;
  refreshScreenScraper: () => Promise<void>;
}

const VitrineContext = createContext<VitrineContextValue | null>(null);

export const VitrineProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [loading, setLoading] = useState(true);
  const [backendOnline, setBackendOnline] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [route, setRoute] = useState<AppRoute>('launcher');
  const [launcherTab, setLauncherTab] = useState<LauncherTab>('games');
  const [selectedPlatformId, setSelectedPlatformId] = useState<string>('famicom');
  const [selectedGameId, setSelectedGameId] = useState<string>('');
  const [detailBackRoute, setDetailBackRoute] = useState<AppRoute>('launcher');

  const [platforms, setPlatforms] = useState<LibraryPlatformSummary[]>([]);
  const [games, setGames] = useState<LibraryGameItem[]>([]);
  const [libraries, setLibraries] = useState<LibrarySource[]>([]);
  const [frontendState, setFrontendState] = useState<FrontendStatePayload>(DEFAULT_FRONTEND_STATE);
  const [jobs, setJobs] = useState<SyncJobItem[]>([]);
  const [ssSource, setSsSource] = useState<ScreenScraperSourceStatus | null>(null);

  const [versionModal, setVersionModal] = useState<{ gameId: string; launchAfterPick: boolean } | null>(null);
  const [gameMenu, setGameMenu] = useState<{ gameId: string; tab: 'menu' | 'config' } | null>(null);
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({ open: false, tab: 'libraries' });
  const [launchOverlay, setLaunchOverlay] = useState<LaunchOverlayState | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastText(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastText(null), 2600);
  }, []);

  const persistFrontendState = useCallback(
    async (nextState: FrontendStatePayload) => {
      setFrontendState(nextState);
      try {
        localStorage.setItem(OFFLINE_STATE_STORAGE_KEY, JSON.stringify(nextState));
      } catch {
        // ignore
      }
      if (!backendOnline) return;
      try {
        await vitrineClient.saveFrontendState(nextState);
      } catch (err: unknown) {
        showToast(`保存配置失败: ${(err as Error).message}`);
      }
    },
    [backendOnline, showToast]
  );

  // 同步 body 方案预设 class
  useEffect(() => {
    document.body.classList.remove('preset-ps5-3d', 'preset-ns', 'preset-ps5', 'preset-ps4', 'ns-light');
    const preset = frontendState.theme || 'ps5-3d';
    document.body.classList.add(`preset-${preset}`);
    if (preset === 'ns' && frontendState.global.nsLight) {
      document.body.classList.add('ns-light');
    }
  }, [frontendState.theme, frontendState.global.nsLight]);

  const refreshScreenScraper = useCallback(async () => {
    try {
      const res = await vitrineClient.getScreenScraperSource();
      setSsSource(res.screenscraper);
    } catch {
      // ignore
    }
  }, []);

  const refreshAll = useCallback(async (scanNow = false) => {
    try {
      const [cat, libRes, stateRes, jobsRes] = await Promise.all([
        vitrineClient.getCatalog(scanNow),
        vitrineClient.getLibraries(),
        vitrineClient.getFrontendState(),
        vitrineClient.getJobs(),
      ]);
      const base = getApiBase();
      const resolvedGames = !base
        ? cat.games || []
        : (cat.games || []).map((g) => {
            const media = { ...(g.media || {}) } as Record<string, string | undefined>;
            Object.keys(media).forEach((k) => {
              const v = media[k];
              if (v && v.startsWith('/')) media[k] = `${base}${v}`;
            });
            return { ...g, media: media as LibraryGameItem['media'] };
          });
      setBackendOnline(true);
      setPlatforms(cat.platforms || []);
      setGames(resolvedGames);
      setLibraries(libRes.libraries || []);

      // 如果启动页尚无任何条目，自动预热挑选最多 6 款带媒体的游戏入队（用户可清空）
      const st = stateRes.state;
      const hasAnyInLauncher = Object.values(st.gameConfigs || {}).some((c) => c?.inLauncher);
      if (!hasAnyInLauncher && (cat.games || []).length > 0) {
        const sortedSeed = [...cat.games].sort((a, b) => Number(b.scraped) - Number(a.scraped)).slice(0, 6);
        const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const nextConfigs = { ...(st.gameConfigs || {}) };
        sortedSeed.forEach((g, idx) => {
          nextConfigs[g.id] = {
            ...(nextConfigs[g.id] || {}),
            inLauncher: true,
            lastTouchAt: nowStr.slice(0, 17) + String(50 - idx).padStart(2, '0'),
            playMinutes: nextConfigs[g.id]?.playMinutes ?? (g.scraped ? 15 : 0),
          };
        });
        st.gameConfigs = nextConfigs;
        vitrineClient.saveFrontendState({ gameConfigs: nextConfigs }).catch(() => {});
      }

      setFrontendState(st);
      setJobs(jobsRes.jobs || []);
      if (cat.platforms?.length && !cat.platforms.some((p) => p.id === selectedPlatformId)) {
        setSelectedPlatformId(cat.platforms[0].id);
      }
      if (cat.games?.length && !selectedGameId) {
        const inLauncherSorted = cat.games
          .filter((g) => st.gameConfigs?.[g.id]?.inLauncher)
          .sort((a, b) =>
            String(st.gameConfigs?.[b.id]?.lastTouchAt || '').localeCompare(
              String(st.gameConfigs?.[a.id]?.lastTouchAt || '')
            )
          );
        const firstPick = inLauncherSorted[0] || cat.games.find((g) => g.scraped) || cat.games[0];
        setSelectedGameId(firstPick.id);
      }
      refreshScreenScraper();
    } catch {
      setBackendOnline(false);

      // 读取本地保存的配置状态（独立离线持久化）
      let restoredState = DEFAULT_FRONTEND_STATE;
      try {
        const rawSaved = localStorage.getItem(OFFLINE_STATE_STORAGE_KEY);
        if (rawSaved) {
          const parsed = JSON.parse(rawSaved) as Partial<FrontendStatePayload>;
          restoredState = {
            ...DEFAULT_FRONTEND_STATE,
            ...parsed,
            global: { ...DEFAULT_FRONTEND_STATE.global, ...(parsed.global || {}) },
            platformDefaults: { ...DEFAULT_FRONTEND_STATE.platformDefaults, ...(parsed.platformDefaults || {}) },
            gameConfigs: { ...DEFAULT_FRONTEND_STATE.gameConfigs, ...(parsed.gameConfigs || {}) },
            apps: parsed.apps || DEFAULT_FRONTEND_STATE.apps,
          };
        }
      } catch {
        // ignore
      }

      // 若处于 Android 原生宿主内，尝试直接扫描本机存储 ROM 与媒体
      let activeGames: LibraryGameItem[] = [];
      let activePlatforms: LibraryPlatformSummary[] = [];
      try {
        const rawLocal = window.VitrineAndroidBridge?.scanLocalGames?.();
        if (rawLocal) {
          const parsedLocal = JSON.parse(rawLocal) as {
            games?: LibraryGameItem[];
            platforms?: LibraryPlatformSummary[];
            romRoots?: string[];
          };
          if (Array.isArray(parsedLocal.games) && parsedLocal.games.length > 0) {
            activeGames = parsedLocal.games;
            activePlatforms = parsedLocal.platforms || [];
          }
        }
      } catch {
        // ignore
      }

      if (activeGames.length === 0) {
        activeGames = OFFLINE_FALLBACK_GAMES;
        activePlatforms = OFFLINE_FALLBACK_PLATFORMS;
      } else {
        // 自动将本机扫描到的前 10 款游戏预热加入启动页（若尚未配置）
        const hasAny = activeGames.some((g) => restoredState.gameConfigs?.[g.id]?.inLauncher);
        if (!hasAny) {
          const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
          const nextGcfgs = { ...(restoredState.gameConfigs || {}) };
          activeGames.slice(0, 10).forEach((g, i) => {
            nextGcfgs[g.id] = {
              ...(nextGcfgs[g.id] || {}),
              inLauncher: true,
              lastTouchAt: nowStr.slice(0, 17) + String(50 - i).padStart(2, '0'),
              playMinutes: nextGcfgs[g.id]?.playMinutes ?? 0,
            };
          });
          restoredState = { ...restoredState, gameConfigs: nextGcfgs };
        }
      }

      setFrontendState(restoredState);
      setGames(activeGames);
      setPlatforms(activePlatforms);
      setLibraries([
        {
          id: 'android-local',
          name: '本机存储 (/sdcard/ROMs)',
          kind: 'local',
          path: '/storage/emulated/0/ROMs',
          enabled: true,
          writable: false,
          isDefaultLocal: true,
          status: {
            online: true,
            gamesCount: activeGames.length,
            message: activeGames === OFFLINE_FALLBACK_GAMES ? '内置离线展陈样例库（未发现本机 ROM）' : '已加载本机 ROM 扫描结果',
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
  }, [refreshScreenScraper, selectedGameId, selectedPlatformId]);

  useEffect(() => {
    refreshAll(false);
  }, [refreshAll]);

  // 轮询进行中的异步任务（NAS 拉取 / 刮削）
  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.state === 'queued' || j.state === 'running'),
    [jobs]
  );

  useEffect(() => {
    if (!backendOnline || !hasActiveJobs) return;
    const timer = window.setInterval(async () => {
      try {
        const res = await vitrineClient.getJobs();
        const nextJobs = res.jobs || [];
        setJobs(nextJobs);
        const stillRunning = nextJobs.some((j) => j.state === 'queued' || j.state === 'running');
        if (!stillRunning) {
          const cat = await vitrineClient.getCatalog(false);
          setPlatforms(cat.platforms || []);
          setGames(cat.games || []);
          showToast('后台同步 / 刮削任务已完成');
        }
      } catch {
        // ignore
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [backendOnline, hasActiveJobs, showToast]);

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
        videoDelaySec: Number(ov.videoDelaySec || g.videoDelaySec || 5),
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
      const nextGlobal = { ...frontendState.global, ...patch };
      persistFrontendState({
        ...frontendState,
        theme: theme || frontendState.theme,
        global: nextGlobal,
      });
    },
    [frontendState, persistFrontendState]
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
    if (backendOnline) {
      const res = await vitrineClient.clearUnlockedConfigs();
      setFrontendState(res.state);
      showToast(`已清空 ${res.cleared} 项未锁定独立配置`);
    } else {
      const next = { ...frontendState.gameConfigs };
      Object.keys(next).forEach((k) => {
        if (!next[k]?.configLocked) {
          next[k] = { ...next[k], overrides: {}, hasCustomConfig: false };
        }
      });
      persistFrontendState({ ...frontendState, gameConfigs: next });
    }
  }, [backendOnline, frontendState, persistFrontendState, showToast]);

  const clearLauncherByRule = useCallback(
    async (rule: 'lt10' | 'after50' | 'all') => {
      if (backendOnline) {
        const res = await vitrineClient.clearLauncher(rule);
        setFrontendState(res.state);
        showToast(`已从启动页移除 ${res.removed} 款游戏`);
      } else {
        const next = { ...frontendState.gameConfigs };
        launcherGames.forEach((g, idx) => {
          const mins = next[g.id]?.playMinutes || 0;
          if (rule === 'all' || (rule === 'lt10' && mins < 10) || (rule === 'after50' && idx >= 50)) {
            next[g.id] = { ...(next[g.id] || {}), inLauncher: false };
          }
        });
        persistFrontendState({ ...frontendState, gameConfigs: next });
      }
    },
    [backendOnline, frontendState, launcherGames, persistFrontendState, showToast]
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

  const openGameDetail = useCallback(
    (gameId: string, fromRoute?: AppRoute) => {
      sound.playSelect();
      setSelectedGameId(gameId);
      setDetailBackRoute(fromRoute || route);
      setRoute('game-detail');
    },
    [route]
  );

  const openVersionModal = useCallback((gameId: string, launchAfterPick = false) => {
    setVersionModal({ gameId, launchAfterPick });
  }, []);

  const closeVersionModal = useCallback(() => setVersionModal(null), []);

  const openGameMenu = useCallback((gameId: string, tab: 'menu' | 'config' = 'menu') => {
    sound.playModalOpen();
    setGameMenu({ gameId, tab });
  }, []);

  const closeGameMenu = useCallback(() => setGameMenu(null), []);

  const openSettings = useCallback((tab: SettingsTab = 'libraries') => {
    sound.playModalOpen();
    setSettingsModal({ open: true, tab });
  }, []);

  const closeSettings = useCallback(() => setSettingsModal((s) => ({ ...s, open: false })), []);

  const launchGame = useCallback(
    async (gameId: string, overrideReleaseId?: string, forceCache = false) => {
      const game = games.find((g) => g.id === gameId);
      if (!game) return;
      const cfg = getGameConfig(gameId);
      const chosenId = overrideReleaseId || cfg.selectedReleaseId;

      // 首次启动且存在多个版本时弹窗选择
      if (!overrideReleaseId && game.releases.length > 1 && !cfg.firstLaunchChosen) {
        setVersionModal({ gameId, launchAfterPick: true });
        return;
      }

      sound.playCartridgeSnap();
      if (backendOnline) {
        try {
          const prep = await vitrineClient.prepareLaunch(gameId, chosenId, forceCache);
          setLaunchOverlay({ open: true, game, prep, releaseId: chosenId });
          // 同步本地状态时间戳
          const stateRes = await vitrineClient.getFrontendState();
          setFrontendState(stateRes.state);
        } catch (err: unknown) {
          showToast(`启动准备失败: ${(err as Error).message}`);
        }
      } else {
        const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
        const targetRel = game.releases.find((r) => r.id === chosenId) || game.releases[0];
        updateGameConfig(gameId, {
          inLauncher: true,
          lastTouchAt: nowStr,
          playMinutes: (cfg.playMinutes || 0) + 5,
          firstLaunchChosen: true,
          selectedReleaseId: targetRel?.id,
        });

        const romAbs = targetRel?.absPath || '';
        const pkg = ANDROID_EMULATOR_PACKAGES[game.platformId] || '';
        if (romAbs && window.VitrineAndroidBridge?.launchExternalEmulator) {
          const launched = window.VitrineAndroidBridge.launchExternalEmulator(pkg, romAbs);
          if (launched) {
            showToast(`已拉起模拟器运行 ${game.title}`);
            return;
          }
        }

        setLaunchOverlay({
          open: true,
          game,
          prep: {
            ok: true,
            mode: 'local_direct',
            launchPath: romAbs || targetRel?.relPath || '',
            note: romAbs
              ? '未检测到对应模拟器，请在 RP Duo 上安装 RetroArch / Azahar / PPSSPP 等模拟器。'
              : '内置离线展陈样本（将游戏放入 /sdcard/ROMs/<平台>/ 后点扫描本机目录即可直启）',
          },
          releaseId: chosenId,
        });
      }
    },
    [backendOnline, games, getGameConfig, showToast, updateGameConfig]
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

  const launchApp = useCallback((app: AppTileItem) => {
    sound.playSelect();
    if (app.packageName && window.VitrineAndroidBridge?.launchExternalEmulator) {
      const ok = window.VitrineAndroidBridge.launchExternalEmulator(app.packageName, '');
      if (ok) {
        showToast(`正在打开 ${app.name}`);
        return;
      }
    }
    setLaunchOverlay({ open: true, app });
  }, [showToast]);

  const closeLaunchOverlay = useCallback(() => {
    setLaunchOverlay(null);
  }, []);

  const pullGamesToLocal = useCallback(
    async (payload: { gameKeys?: string[]; platformId?: string; targetLibraryId?: string; includeVideo?: boolean }) => {
      if (!backendOnline) {
        showToast('需要连接本地后端服务才能执行 NAS 拉取');
        return;
      }
      try {
        await vitrineClient.startNasPull(payload);
        const jobsRes = await vitrineClient.getJobs();
        setJobs(jobsRes.jobs || []);
        showToast('已开始从 NAS 拉取到本地库');
      } catch (err: unknown) {
        showToast(`发起拉取失败: ${(err as Error).message}`);
      }
    },
    [backendOnline, showToast]
  );

  const removeLocalCopy = useCallback(
    async (gameKey: string) => {
      if (!backendOnline) return;
      try {
        await vitrineClient.removeLocalCopy(gameKey);
        showToast('已安全清理本地副本（保留 NAS 源）');
        await refreshAll(false);
      } catch (err: unknown) {
        showToast((err as Error).message);
      }
    },
    [backendOnline, refreshAll, showToast]
  );

  const scrapeGame = useCallback(
    async (gameKey: string) => {
      if (!backendOnline) {
        showToast('离线演示模式无法调用 ScreenScraper');
        return;
      }
      try {
        await vitrineClient.scrapeGame(gameKey);
        const jobsRes = await vitrineClient.getJobs();
        setJobs(jobsRes.jobs || []);
        showToast('已加入 ScreenScraper 刮削队列');
      } catch (err: unknown) {
        showToast((err as Error).message);
      }
    },
    [backendOnline, showToast]
  );

  const value: VitrineContextValue = {
    loading,
    backendOnline,
    toastText,
    showToast,
    route,
    setRoute,
    launcherTab,
    setLauncherTab,
    selectedPlatformId,
    setSelectedPlatformId,
    selectedGameId,
    setSelectedGameId,
    detailBackRoute,
    openGameDetail,
    platforms,
    games,
    launcherGames,
    libraries,
    frontendState,
    jobs,
    ssSource,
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
    launchOverlay,
    launchGame,
    launchApp,
    closeLaunchOverlay,
    refreshAll,
    pullGamesToLocal,
    removeLocalCopy,
    scrapeGame,
    refreshScreenScraper,
  };

  return <VitrineContext.Provider value={value}>{children}</VitrineContext.Provider>;
};

export function useVitrine(): VitrineContextValue {
  const ctx = useContext(VitrineContext);
  if (!ctx) throw new Error('useVitrine must be used inside VitrineProvider');
  return ctx;
}
