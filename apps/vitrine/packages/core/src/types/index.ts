/**
 * VITRINE 核心类型定义 (基于 VITRINE 完整方案 v0.5)
 */

export type PlatformFamily = 'home' | 'handheld' | 'arcade' | 'computer';
export type BoxFormat = 'cart-cardboard' | 'cart-snes-jp' | 'cart-plastic' | 'jewel' | 'dvd' | 'umd' | 'ds' | 'gb' | 'bigbox' | 'arcade-flyer';
export type ViewMode = 'auto' | 'multi' | 'single';
export type LibraryViewMode = 'list' | 'grid';
export type LibraryGridDensity = 'large' | 'medium' | 'small';

export interface PlatformDef {
  id: string;             // 'famicom', 'gb', 'n64'
  name: string;           // 'Family Computer'
  manufacturer: string;   // 'Nintendo'
  releaseYear: number;
  family: PlatformFamily;
  extensions: string[];
  boxFormat: BoxFormat;
  boxArtworkRotatedCcw?: boolean; // 日版早期横盒逆时针 90° 标记
  accent: string;         // '#C83E37'
  modelGlb?: string;      // 3D 模型相对路径
  consoleImg?: string;    // 2D 透明立绘兜底相对路径
}

export interface Work {
  id: number;
  platformId: string;
  title: string;
  titleAlt?: string;
  sortTitle: string;
  pinyin?: string;
  year?: number;
  developer?: string;
  publisher?: string;
  players?: string;
  rating?: number;
  synopsis?: string;
  genres?: string;
  hasSave?: boolean;
  lastPlayedAt?: string;
  playSeconds?: number;
  isFavorite?: boolean;
  releaseCount?: number;
}

export interface Release {
  id: number;
  workId: number;
  region: string;         // 'JP', 'US', 'WORLD', 'CHS', 'iQue'
  language?: string;
  version?: string;
  isDefault: boolean;
  discCount: number;
  hasIndependentSupport: boolean;
}

export type AssetKind = 
  | 'cover'     // box2dfront
  | 'spine'     // box2dside
  | 'back'      // box2dback
  | 'box_tex'   // boxtexture
  | 'box_3d'    // box3d
  | 'cart'      // support
  | 'cart_tex'  // supporttexture
  | 'cart_back_tex'   // supportbacktexture（2:1 背标 UV）
  | 'cart_back_plate' // supportbackplate（108:69 整块背面预览）
  | 'fanart'    // fanart
  | 'wheel'     // wheel
  | 'sstitle'   // screenshottitle
  | 'ss'        // screenshot
  | 'video'     // videos
  | 'manual'    // manual/*.pdf
  | 'map';      // maps

export interface AssetRecord {
  id: number;
  workId: number;
  releaseId?: number;
  kind: AssetKind;
  sourceLocator: string;
  width?: number;
  height?: number;
}

// -------------------------------------------------------------
// 屏幕拓扑与多视口/双屏扩展定义 (§4.9 & §4.10)
// -------------------------------------------------------------

export enum DisplayTopologyMode {
  SINGLE_WINDOW      = 'single_window',     // 模式 1：Windows 单屏 16:9 窗口化
  SINGLE_FULLSCREEN  = 'single_fullscreen', // 模式 2：单屏全屏
  DUAL_HARDWARE      = 'dual_hardware',     // 模式 3：物理双屏（RP Duo / 双显示器）
  DUAL_SIMULATED     = 'dual_simulated'     // 模式 4：单屏虚拟双屏模拟器（开发/宽屏尝鲜）
}

export type ScreenRole = 'primary' | 'auxiliary';

export interface ScreenDescriptor {
  id: string;
  role: ScreenRole;
  bounds: { x: number; y: number; width: number; height: number };
  aspectRatio: number;
  dpiScale: number;
  isTouchSupported: boolean;
}

export interface CrossScreenSyncEvent {
  type: 
    | 'SYNC_FOCUS_WORK'
    | 'TRIGGER_ACTION'
    | 'PAGE_MANUAL'
    | 'TOGGLE_VIEW_MODE'
    | 'EMULATOR_LAUNCHING'
    | 'EMULATOR_EXITED';
  payload: any;
  timestamp: number;
}

// -------------------------------------------------------------
// 多游戏库（本地 + NAS / Unraid）与前端重设计规范类型
// -------------------------------------------------------------

export type LibraryKind = 'local' | 'nas_mount' | 'nas_webdav' | 'vitrine_server';
export type SyncState = 'local_only' | 'nas_only' | 'synced';
export type QueuePosition = 'top' | 'center' | 'bottom';
export type IconSizeTier = 'large' | 'medium' | 'small';
export type IconRadiusTier = 'none' | 'small' | 'large';
export type BackgroundMetaTier = '1' | '2' | '3';
export type ModelMode = 'box' | 'cart' | 'vc';
export type FrontendTheme = 'ps5-3d' | 'artbook' | 'ns' | 'ps5' | 'ps4';

export interface LibraryStatus {
  online: boolean;
  message: string;
  gamesCount: number;
}

export interface LibrarySource {
  id: string;
  name: string;
  kind: LibraryKind;
  path?: string;
  url?: string;
  username?: string;
  hasPassword?: boolean;
  enabled: boolean;
  writable: boolean;
  isDefaultLocal?: boolean;
  createdAt?: string;
  status?: LibraryStatus;
}

export interface LibraryPlatformSummary {
  id: string;
  name: string;
  short: string;
  year: number;
  manufacturer: string;
  accent: string;
  defaultModel: ModelMode;
  count: number;
  localCount: number;
  nasCount: number;
}

export interface ReleaseTextDocItem {
  name: string;
  source?: string;
  text: string;
}

export interface LibraryReleaseItem {
  id: string;
  label: string;
  region: string;
  filename: string;
  relPath: string;
  absPath: string;
  libraryId: string;
  libraryKind: LibraryKind;
  libraryName: string;
  sizeBytes: number;
  isLocal: boolean;
  crc32?: string;
  sha1?: string;
  isZip?: boolean;
  innerName?: string;
  editionTags?: string[];
  companionFiles?: string[];
  releaseDocs?: ReleaseTextDocItem[];
  guides?: ReleaseTextDocItem[];
}

export interface WorkDocumentItem {
  name: string;
  kind?: string;
  store?: string;
  rel_path?: string;
  size?: number;
  url?: string;
}

export interface WorkSaveSummary {
  save_key: string;
  platform_id: string;
  work_key?: string;
  release_key?: string;
  rom_rel_path?: string;
  rom_crc32?: string;
  version: number;
  last_device_id?: string;
  play_seconds?: number;
  last_played_at?: string;
  updated_at?: string;
  size_bytes?: number;
  has_archive?: boolean;
}

export type GameStatBreakdownValue = number | string | { count?: number; pct?: number; percent?: number; votes?: number };
export type GameStatBreakdownMap = Record<string, GameStatBreakdownValue>;

export interface GameCommunityStats {
  rating?: string | number | null;
  ratingVotes?: number | null;
  ratingBreakdown?: GameStatBreakdownMap;
  difficulty?: string | null;
  difficultyScore?: number | null;
  difficultyVotes?: number | null;
  difficultyBreakdown?: GameStatBreakdownMap;
  lengthHours?: string | number | null;
  lengthVotes?: number | null;
  lengthBreakdown?: GameStatBreakdownMap;
  ownershipBreakdown?: GameStatBreakdownMap;
  progressBreakdown?: GameStatBreakdownMap;
}

export interface GameCreditRole {
  role: string;
  names: string[];
}

export interface GameCreditPlatform {
  platform: string;
  roles: GameCreditRole[];
}

export interface GameAchievementsSummary {
  unlocked: number;
  total: number;
  points?: number;
  totalPoints?: number;
  mastery?: boolean;
  gameUrl?: string;
}

export interface AlsoPlayingItem {
  title: string;
  platform?: string;
  coverUrl?: string;
  gamefaqsId?: string;
  titles?: Record<string, string>;
}

export interface MediaGalleryItem {
  type: string;
  region: string;
  url: string;
}

export interface LibraryGameItem {
  id: string;
  ssGameId?: string;
  gamefaqsKey?: string;
  platformId: string;
  platformName: string;
  platformShort: string;
  accent: string;
  title: string;
  titleEn: string;
  titleJp?: string;
  sortTitle?: string;
  pinyinInitial?: string;
  year?: number;
  developer: string;
  publisher: string;
  releaseDate: string;
  releaseDates?: Record<string, string>;
  genre: string;
  players: string;
  synopsis: string;
  ratingSs?: string;
  ratingGf?: number | null;
  metascore?: number | null;
  gfStats?: GameCommunityStats;
  credits?: GameCreditPlatform[];
  achievements?: GameAchievementsSummary;
  alsoPlaying?: AlsoPlayingItem[];
  mediaGallery?: MediaGalleryItem[];
  bindStatus?: string;
  defaultRegion?: string;
  regions?: string[];
  hasSave?: boolean;
  playSeconds?: number;
  lastPlayedAt?: string;
  shellColor?: string;
  media: {
    miximage?: string;
    cover?: string;
    backCover?: string;
    spine?: string;
    box3d?: string;
    cart?: string;
    cartLabel?: string;
    cartBackLabel?: string;
    fanart?: string;
    screenshot?: string;
    wheel?: string;
    video?: string;
    manual?: string;
    modelGlb?: string;
  };
  releases: LibraryReleaseItem[];
  documents?: WorkDocumentItem[];
  saves?: WorkSaveSummary[];
  hasLocal: boolean;
  hasNas: boolean;
  syncState: SyncState;
  scraped: boolean;
  sizeBytes: number;
}

export interface GameConfigEntry {
  inLauncher?: boolean;
  lastTouchAt?: string;
  playMinutes?: number;
  selectedReleaseId?: string;
  firstLaunchChosen?: boolean;
  configLocked?: boolean;
  hasCustomConfig?: boolean;
  overrides?: {
    metaTier?: BackgroundMetaTier;
    showText?: boolean;
    videoDelaySec?: number;
    modelMode?: ModelMode;
    title?: string;
    developer?: string;
    releaseDate?: string;
    genre?: string;
    synopsis?: string;
    note?: string;
  };
}

export interface AppTileItem {
  id: string;
  name: string;
  subtitle?: string;
  packageName: string;
  launchUrl?: string;
  color: string;
  glyph: string;
  preset?: boolean;
}

export interface FrontendStatePayload {
  theme: FrontendTheme;
  global: {
    queuePos: QueuePosition;
    iconSize: IconSizeTier;
    iconRadius?: IconRadiusTier;
    metaTier: BackgroundMetaTier;
    showText: boolean;
    launcherLimit: number;
    videoAutoPlay?: boolean;
    videoDelaySec: number;
    writeNasMetadata: boolean;
    nsLight?: boolean;
    spatialBackdrop?: boolean;
    handheldPerfMode?: boolean;
    libraryViewMode?: LibraryViewMode;
    libraryGridDensity?: LibraryGridDensity;
    savedBeforeCenter?: {
      iconSize: IconSizeTier;
      showText: boolean;
    };
  };
  platformDefaults: Record<string, { modelMode?: ModelMode; metaTier?: BackgroundMetaTier; note?: string }>;
  gameConfigs: Record<string, GameConfigEntry>;
  apps: AppTileItem[];
}

export interface SyncJobItem {
  jobId: string;
  type: 'nas_pull' | 'scrape';
  title: string;
  state: 'queued' | 'running' | 'done' | 'partial' | 'error';
  phase?: string;
  total: number;
  completed: number;
  failed: number;
  currentFile?: string;
  message: string;
  logs?: { time: string; text: string }[];
}
