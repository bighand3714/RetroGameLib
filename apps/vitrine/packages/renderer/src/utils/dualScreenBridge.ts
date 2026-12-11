import type { ModelMode } from '@vitrine/core';
import { getApiBase, isAndroidStandaloneOrigin } from '../api/vitrineClient';

export type DualScreenRole = 'single' | 'simulated' | 'primary' | 'auxiliary';

export interface DualScreenSyncPayload {
  seq?: number;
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
  /** 独立本地模式：扫描本机 ROM 目录并返回 JSON */
  scanLocalGames?: () => string;
  /** 检查是否存在本地自定义 .glb 模型 */
  hasLocalModel?: (platformId: string) => boolean;
  /** 存储权限状态与申请 */
  hasStoragePermission?: () => boolean;
  requestStoragePermission?: () => boolean;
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

const CHANNEL_NAME = 'vitrine-dual-screen-bus';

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

export class DualScreenBus {
  private channel: BroadcastChannel | null = null;
  private senderId = `scr-${Math.random().toString(36).slice(2, 8)}`;
  private lastSeq = 0;
  private listeners = new Set<(payload: DualScreenSyncPayload) => void>();
  private pollTimer: number | null = null;

  constructor(private enableRelayPolling: boolean) {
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

    const shouldPollRemote = !isAndroidStandaloneOrigin() || Boolean(getApiBase());
    if (this.enableRelayPolling && shouldPollRemote) {
      this.startRelayPolling();
    }
  }

  private emit(payload: DualScreenSyncPayload) {
    this.listeners.forEach((cb) => cb(payload));
  }

  subscribe(cb: (payload: DualScreenSyncPayload) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  async publish(payload: DualScreenSyncPayload, useHttpRelay = true): Promise<void> {
    const wrapped = { ...payload, _sender: this.senderId };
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
    const shouldRelayHttp = useHttpRelay && (!isAndroidStandaloneOrigin() || Boolean(getApiBase()));
    if (shouldRelayHttp) {
      try {
        const base = getApiBase();
        const res = await fetch(`${base}/api/v2/dual-screen/state`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...payload,
            lastEvent: payload.lastEvent
              ? { ...payload.lastEvent, sender: this.senderId }
              : undefined,
          }),
        });
        if (res.ok) {
          const data = await res.json();
          if (typeof data?.dualScreen?.seq === 'number') {
            this.lastSeq = Math.max(this.lastSeq, data.dualScreen.seq);
          }
        }
      } catch {
        // 离线或无服务端时仅依靠 BroadcastChannel / NativeBridge
      }
    }
  }

  setRelayPolling(enabled: boolean) {
    this.enableRelayPolling = enabled;
    if (enabled && !this.pollTimer) {
      this.startRelayPolling();
    } else if (!enabled && this.pollTimer) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private startRelayPolling() {
    if (this.pollTimer) return;
    this.pollTimer = window.setInterval(async () => {
      try {
        const base = getApiBase();
        const res = await fetch(`${base}/api/v2/dual-screen/state`);
        if (!res.ok) return;
        const data = await res.json();
        const ds = data?.dualScreen as DualScreenSyncPayload | undefined;
        if (!ds || typeof ds.seq !== 'number') return;
        if (ds.seq > this.lastSeq) {
          this.lastSeq = ds.seq;
          if (ds.lastEvent?.sender !== this.senderId) {
            this.emit(ds);
          }
        }
      } catch {
        // ignore
      }
    }, 650);
  }

  dispose() {
    if (this.pollTimer) window.clearInterval(this.pollTimer);
    this.channel?.close();
  }
}
