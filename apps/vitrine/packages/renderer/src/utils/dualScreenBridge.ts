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

export type DualScreenRoute = 'launcher' | 'launcher-all' | 'library-platforms' | 'library-list' | 'game-detail';
export type DualScreenLauncherTab = 'games' | 'apps';
export type DualScreenRole = 'single' | 'simulated' | 'primary' | 'auxiliary';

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
  | { type: 'LAUNCH_APP'; app: AppTileItem; sender?: string; timestamp: number }
  | { type: 'ADD_APP'; app: Omit<AppTileItem, 'id'>; sender?: string; timestamp: number }
  | { type: 'REMOVE_APP'; appId: string; sender?: string; timestamp: number };

export interface DualScreenStateSnapshot {
  route: DualScreenRoute;
  launcherTab: DualScreenLauncherTab;
  selectedPlatformId: string;
  selectedGameId: string;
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

export interface AndroidHostConfigSnapshot {
  standaloneMode: boolean;
  remoteServerUrl: string;
  autoStartOnBoot: boolean;
  homeLauncherEnabled: boolean;
  hasStoragePermission: boolean;
  localModelsDir: string;
}

export interface AndroidHardwareBridge {
  /** 是否运行在 Android 双屏原生容器内 */
  isDualScreenSupported?: () => boolean;
  /** 获取已连接物理副屏信息 JSON */
  getSecondaryDisplays?: () => string;
  /** 拉起/关闭 Android Presentation 副屏窗口 */
  openAuxiliaryPresentation?: (url: string) => boolean;
  closeAuxiliaryPresentation?: () => boolean;
  /** 向另一块屏幕 WebView 转发事件 */
  postToPeerScreen?: (jsonPayload: string) => void;
  /** 通过 Android Intent 启动外部模拟器 */
  launchExternalEmulator?: (packageName: string, romPath: string) => boolean;
  /** 按 ES-DE Android 风格启动已安装的 RetroArch 核心（返回 JSON 字符串） */
  launchExternalRom?: (platformId: string, romPath: string) => string;
  /** 下载服务端 ROM 并交给外部模拟器（立即返回 started/错误 JSON） */
  downloadAndLaunchRom?: (
    platformId: string,
    releaseId: string,
    fileName: string,
    title: string,
    accessToken: string
  ) => string;
  /** 独立本地模式：扫描本机 ROM 目录并返回 JSON */
  scanLocalGames?: () => string;
  /** 检查是否存在本地自定义 .glb 模型 */
  hasLocalModel?: (platformId: string) => boolean;
  /** 存储权限状态与申请 */
  hasStoragePermission?: () => boolean;
  requestStoragePermission?: () => boolean;
  /** PPSSPP/Dolphin 需要的 SAF 文件夹授权状态与系统选择器 */
  hasRomFolderAccess?: () => boolean;
  requestRomFolderAccess?: () => boolean;
  /** 可选远程服务端配置与开机自启动 / Home 桌面设置 */
  getServerUrl?: () => string;
  setRemoteServerUrl?: (url: string) => void;
  openServerSettings?: () => void;
  getHostConfig?: () => string;
  setAutoStartOnBoot?: (enabled: boolean) => boolean;
  setHomeLauncherEnabled?: (enabled: boolean) => boolean;
  openSystemHomeSettings?: () => void;
}

declare global {
  interface Window {
    VitrineAndroidBridge?: AndroidHardwareBridge;
    __VITRINE_ON_PEER_EVENT__?: (jsonPayload: string) => void;
  }
}

const CHANNEL_NAME = 'vitrine-dual-screen-bus-v2';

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
  return Boolean(window.VitrineAndroidBridge);
}

export function hasAndroidSecondaryDisplay(): boolean {
  try {
    if (window.VitrineAndroidBridge?.isDualScreenSupported) {
      return Boolean(window.VitrineAndroidBridge.isDualScreenSupported());
    }
    if (window.VitrineAndroidBridge?.getSecondaryDisplays) {
      const list = JSON.parse(window.VitrineAndroidBridge.getSecondaryDisplays() || '[]');
      return Array.isArray(list) && list.length > 0;
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * RP Duo / 同机双屏实时联动总线：
 * 纯走 BroadcastChannel（同源窗口）与 VitrineAndroidBridge.postToPeerScreen（Android 原生双 WebView），
 * 移除多余 650ms HTTP 轮询，保证主副屏毫秒级同步且零无谓请求开销。
 */
export class DualScreenBus {
  private channel: BroadcastChannel | null = null;
  private senderId = `scr-${Math.random().toString(36).slice(2, 8)}`;
  private seqCounter = 0;
  private listeners = new Set<(payload: DualScreenSyncPayload) => void>();

  constructor(_enableRelayPolling = false) {
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        this.channel = new BroadcastChannel(CHANNEL_NAME);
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

    // Android 原生双 WebView 直接调用回调
    window.__VITRINE_ON_PEER_EVENT__ = (rawJson: string) => {
      try {
        const parsed = (typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson) as
          DualScreenSyncPayload & { _sender?: string };
        if (parsed && parsed._sender !== this.senderId) {
          this.emit(parsed);
        }
      } catch {
        // ignore
      }
    };
  }

  private emit(payload: DualScreenSyncPayload) {
    this.listeners.forEach((cb) => cb(payload));
  }

  subscribe(cb: (payload: DualScreenSyncPayload) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  publish(payload: DualScreenSyncPayload): void {
    this.seqCounter += 1;
    const wrapped = { ...payload, seq: this.seqCounter, _sender: this.senderId };
    try {
      this.channel?.postMessage(wrapped);
    } catch {
      // ignore
    }
    try {
      window.VitrineAndroidBridge?.postToPeerScreen?.(JSON.stringify(wrapped));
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
  }
}
