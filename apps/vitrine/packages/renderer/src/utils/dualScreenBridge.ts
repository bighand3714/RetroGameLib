import type {
  AppTileItem,
  FrontendStatePayload,
  FrontendTheme,
  GameConfigEntry,
  LibraryGameItem,
  LibraryPlatformSummary,
  LibraryViewMode,
  ModelMode,
} from '@vitrine/core';
import {
  androidHost,
  getHostSnapshot,
  isNativeHostAvailable,
  subscribeNativeDual,
} from './androidHost';

export type DualScreenRoute = 'launcher' | 'launcher-all' | 'library-platforms' | 'library-list' | 'game-detail';
export type DualScreenLauncherTab = 'games' | 'apps';
export type DualScreenRole = 'single' | 'simulated' | 'primary' | 'auxiliary';

export interface DualScreenLibraryItemSummary {
  id: string;
  title: string;
  titleEn?: string;
  platformShort: string;
  pinyinInitial?: string;
  year?: number;
  scraped?: boolean;
  hasLocal?: boolean;
}

export type DualScreenCommand =
  | { type: 'REQUEST_SNAPSHOT'; sender?: string; timestamp: number }
  | { type: 'SET_ROUTE'; route: DualScreenRoute; launcherTab?: DualScreenLauncherTab; sender?: string; timestamp: number }
  | { type: 'SELECT_PLATFORM'; platformId: string; sender?: string; timestamp: number }
  | { type: 'SET_LIBRARY_BIND_FILTER'; filter: 'all' | 'bound' | 'unbound'; sender?: string; timestamp: number }
  | { type: 'SET_LIBRARY_SEARCH'; query: string; sender?: string; timestamp: number }
  | { type: 'SET_LIBRARY_VIEW_MODE'; mode: LibraryViewMode; sender?: string; timestamp: number }
  | { type: 'SET_SHOW_EMPTY_PLATFORMS'; show: boolean; sender?: string; timestamp: number }
  | { type: 'REFRESH_LIBRARY'; sender?: string; timestamp: number }
  | { type: 'SELECT_GAME'; gameId: string; sender?: string; timestamp: number }
  | { type: 'LAUNCH_GAME'; gameId: string; releaseId?: string; sender?: string; timestamp: number }
  | { type: 'SELECT_RELEASE'; gameId: string; releaseId: string; sender?: string; timestamp: number }
  | { type: 'TOGGLE_IN_LAUNCHER'; gameId: string; sender?: string; timestamp: number }
  | { type: 'OPEN_GAME_MENU'; gameId: string; tab?: 'menu' | 'config'; sender?: string; timestamp: number }
  | { type: 'OPEN_GAME_DETAIL'; gameId: string; sender?: string; timestamp: number }
  | { type: 'OPEN_SEARCH'; sender?: string; timestamp: number }
  | { type: 'OPEN_SETTINGS'; tab?: string; sender?: string; timestamp: number }
  | { type: 'OPEN_ACCOUNT'; sender?: string; timestamp: number }
  | { type: 'UPDATE_GLOBAL_SETTINGS'; patch: Partial<FrontendStatePayload['global']>; theme?: FrontendTheme; sender?: string; timestamp: number }
  | { type: 'PAUSE_UPPER_VIDEO'; sender?: string; timestamp: number }
  | { type: 'LAUNCH_APP'; app: AppTileItem; sender?: string; timestamp: number }
  | { type: 'ADD_APP'; app: Omit<AppTileItem, 'id'>; sender?: string; timestamp: number }
  | { type: 'REMOVE_APP'; appId: string; sender?: string; timestamp: number };

export interface DualScreenStateSnapshot {
  route: DualScreenRoute;
  launcherTab: DualScreenLauncherTab;
  selectedPlatformId: string;
  selectedGameId: string;
  /** 上屏当前选中的是启动页「全部」栏：下屏显示应用 Logo 占位而不是上一款游戏。 */
  allFocused?: boolean;
  focusedGame?: LibraryGameItem;
  focusedGameConfig?: GameConfigEntry;
  apps?: AppTileItem[];
  dualAppsOpenNonce?: number;
  backendOnline?: boolean;
  platforms?: LibraryPlatformSummary[];
  libraryBindFilter?: 'all' | 'bound' | 'unbound';
  librarySearchQuery?: string;
  libraryViewMode?: LibraryViewMode;
  showEmptyPlatforms?: boolean;
  platformGameCount?: number;
  libraryBoundCount?: number;
  libraryUnboundCount?: number;
  boundStatsByPlatform?: Record<string, { total: number; bound: number }>;
  libraryGames?: DualScreenLibraryItemSummary[];
}

export interface DualScreenSyncPayload {
  kind?: 'snapshot' | 'command';
  seq?: number;
  snapshot?: DualScreenStateSnapshot;
  command?: DualScreenCommand;
  /** 向后兼容旧字段 */
  selectedGameId?: string;
  modelMode?: ModelMode;
  activePlatformId?: string;
  manualPage?: number;
  lastEvent?: {
    type: 'SYNC_FOCUS_WORK' | 'TOGGLE_MODEL' | 'LAUNCH_GAME' | 'PAGE_MANUAL' | 'OPEN_DETAIL';
    gameId?: string;
    releaseId?: string;
    sender?: string;
    timestamp: number;
  } | null;
}

const CHANNEL_NAME = 'vitrine-dual-screen-bus-v2';

function resolveBroadcastChannelName(): string {
  try {
    const bus = new URLSearchParams(window.location.search).get('bus')?.trim();
    if (bus) return `${CHANNEL_NAME}:${bus}`;
  } catch {
    // ignore
  }
  return CHANNEL_NAME;
}

export function isSimulatorIframe(): boolean {
  try {
    return new URLSearchParams(window.location.search).get('sim') === '1';
  } catch {
    return false;
  }
}

export function detectInitialScreenRole(): DualScreenRole {
  try {
    const params = new URLSearchParams(window.location.search);
    const screen = params.get('screen');
    if (screen === 'auxiliary') return 'auxiliary';
    if (screen === 'primary') return 'primary';
  } catch {
    // ignore
  }
  return 'single';
}

export function isAndroidNativeHost(): boolean {
  return isNativeHostAvailable();
}

export function hasAndroidSecondaryDisplay(): boolean {
  return Boolean(getHostSnapshot()?.hasSecondaryDisplay);
}

/**
 * RP Duo / 同机双屏实时联动总线：
 * 浏览器 / 桌面多窗口走 BroadcastChannel；Android 原生双 WebView 走
 * VitrineHost 异步通道 → 原生 DualScreenCoordinator（唯一状态协调者）。
 * 原生模式下不再同时走 BroadcastChannel，避免命令双发。
 */
export class DualScreenBus {
  private channel: BroadcastChannel | null = null;
  private unsubscribeNative: (() => void) | null = null;
  private senderId = `scr-${Math.random().toString(36).slice(2, 8)}`;
  private seqCounter = 0;
  private listeners = new Set<(payload: DualScreenSyncPayload) => void>();
  private pendingPayloads: DualScreenSyncPayload[] = [];

  constructor(_enableRelayPolling = false) {
    if (isNativeHostAvailable()) {
      this.unsubscribeNative = subscribeNativeDual((payload) => {
        const data = payload as DualScreenSyncPayload & { _sender?: string };
        if (data && data._sender !== this.senderId) {
          if (this.listeners.size === 0) {
            // subscribeNativeDual 可能在构造时同步补发 backlog；App 的 listener 是
            // 构造之后才 subscribe 的，先在 bus 自己这里排一下，避免丢初始 snapshot。
            this.pendingPayloads.push(data);
          } else {
            this.emit(data);
          }
        }
      });
      return;
    }

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(resolveBroadcastChannelName());
        this.channel.onmessage = (ev) => {
          const data = ev.data as DualScreenSyncPayload & { _sender?: string };
          if (data && data._sender !== this.senderId) {
            this.emit(data);
          }
        };
      }
    } catch {
      this.channel = null;
    }

  }

  private emit(payload: DualScreenSyncPayload) {
    this.listeners.forEach((cb) => cb(payload));
  }

  subscribe(cb: (payload: DualScreenSyncPayload) => void): () => void {
    this.listeners.add(cb);
    if (this.pendingPayloads.length > 0) {
      const queued = this.pendingPayloads;
      this.pendingPayloads = [];
      queued.forEach((payload) => cb(payload));
    }
    return () => this.listeners.delete(cb);
  }

  publish(payload: DualScreenSyncPayload): void {
    this.seqCounter += 1;
    const wrapped = { ...payload, seq: this.seqCounter, _sender: this.senderId };
    if (isNativeHostAvailable()) {
      void androidHost.publishDual(wrapped).catch((error) => {
        console.warn('[VitrineHost] 双屏消息发送失败', error);
      });
      return;
    }
    try {
      this.channel?.postMessage(wrapped);
    } catch {
      // ignore
    }
  }

  publishSnapshot(snapshot: DualScreenStateSnapshot): void {
    this.publish({ kind: 'snapshot', snapshot });
  }

  sendCommand(command: DualScreenCommand): void {
    this.publish({
      kind: 'command',
      command: { ...command, sender: this.senderId },
    });
  }

  dispose() {
    this.channel?.close();
    this.unsubscribeNative?.();
    this.unsubscribeNative = null;
  }
}
