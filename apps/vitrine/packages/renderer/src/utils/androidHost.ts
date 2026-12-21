/**
 * Android 原生宿主的异步客户端。
 *
 * Kotlin 侧通过 WebViewCompat.addWebMessageListener 注入 `window.VitrineHost`，
 * 只允许 https://appassets.vitrine.local 的 main frame 访问。这里不保存任何
 * “同步读取原生值”的旧 API：所有跨进程能力都是 Promise；显示热插拔 / 双屏消息是事件。
 *
 * 启动顺序：main.tsx -> initAndroidHost()（host.hello）-> 渲染 App。这样 getApiBase()
 * 等同步读取只读本地快照，永远不阻塞 WebView 桥线程。
 */

export interface HostDisplayInfo {
  displayId: number;
  name: string;
  width: number;
  height: number;
  refreshRate: number;
}

export interface HostSnapshot {
  protocol: number;
  role: 'primary' | 'auxiliary';
  serverUrl: string;
  autoStartOnBoot: boolean;
  homeLauncherEnabled: boolean;
  hasStoragePermission: boolean;
  localModelsDir: string;
  localModelPlatforms: string[];
  hasSecondaryDisplay: boolean;
  displays: HostDisplayInfo[];
}

interface NativeHostObject {
  postMessage(message: string): void;
  onmessage: ((event: { data: string }) => void) | null;
}

interface NativeRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

interface NativeResponse {
  id?: number | string;
  ok?: boolean;
  result?: unknown;
  error?: { code?: string; message?: string };
  event?: string;
  data?: unknown;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: number;
}

declare global {
  interface Window {
    VitrineHost?: NativeHostObject;
  }
}

let snapshot: HostSnapshot | null = null;
let initPromise: Promise<void> | null = null;
let nextRequestId = 1;
let lastInitError: string | null = null;
const pending = new Map<number, PendingRequest>();
const eventListeners = new Map<string, Set<(data: unknown) => void>>();
const dualListeners = new Set<(payload: unknown) => void>();
let dualBacklog: unknown[] = [];

function getHostObject(): NativeHostObject | null {
  if (typeof window === 'undefined') return null;
  return window.VitrineHost ?? null;
}

export function isNativeHostAvailable(): boolean {
  return Boolean(getHostObject());
}

export function getHostSnapshot(): HostSnapshot | null {
  return snapshot;
}

export function getAndroidHostInitError(): string | null {
  return lastInitError;
}

export function hasLocalModelCached(platformId: string): boolean {
  return Boolean(snapshot?.localModelPlatforms.includes(platformId));
}

function handleNativeMessage(raw: unknown): void {
  let message: NativeResponse;
  try {
    message = (typeof raw === 'string' ? JSON.parse(raw) : raw) as NativeResponse;
  } catch {
    return;
  }
  if (!message || typeof message !== 'object') return;

  if (message.id !== undefined && message.id !== null) {
    const id = Number(message.id);
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    window.clearTimeout(entry.timer);
    if (message.ok) {
      entry.resolve(message.result);
    } else {
      const error = new Error(message.error?.message || '原生调用失败') as Error & { code?: string };
      error.code = message.error?.code;
      entry.reject(error);
    }
    return;
  }

  if (typeof message.event === 'string') {
    handleHostEvent(message.event, message.data);
  }
}

function handleHostEvent(event: string, data: unknown): void {
  switch (event) {
    case 'display.changed': {
      if (!snapshot || !data || typeof data !== 'object') return;
      const next = data as Partial<Pick<HostSnapshot, 'hasSecondaryDisplay' | 'displays'>>;
      const hadDisplay = snapshot.hasSecondaryDisplay;
      const hasDisplay = Boolean(next.hasSecondaryDisplay);
      snapshot = {
        ...snapshot,
        hasSecondaryDisplay: hasDisplay,
        displays: Array.isArray(next.displays) ? (next.displays as HostDisplayInfo[]) : snapshot.displays,
      };
      if (hadDisplay !== hasDisplay) {
        window.dispatchEvent(
          new Event(hasDisplay ? 'vitrine:enter-dual-screen' : 'vitrine:exit-dual-screen')
        );
      }
      return;
    }
    case 'dual.closed':
    case 'dual.crashed':
      window.dispatchEvent(new Event('vitrine:exit-dual-screen'));
      return;
    case 'app.foreground':
      // Activity 从后台回到前台（或点桌面图标重新打开）时触发：上屏可据此恢复默认焦点。
      window.dispatchEvent(new Event('vitrine:app-foreground'));
      return;
    case 'dual.message': {
      let payload = data;
      if (typeof payload === 'string') {
        try {
          payload = JSON.parse(payload);
        } catch {
          return;
        }
      }
      if (!payload || typeof payload !== 'object') return;
      if (dualListeners.size > 0) {
        dualListeners.forEach((listener) => listener(payload));
      } else {
        // App 的模块/React effect 还没挂载时先缓存；DualScreenBus 第一次 subscribe 会补发。
        if ((payload as { kind?: string }).kind === 'snapshot') {
          dualBacklog = dualBacklog.filter(
            (item) => (item as { kind?: string } | null)?.kind !== 'snapshot'
          );
        }
        dualBacklog.push(payload);
        if (dualBacklog.length > 32) dualBacklog.splice(0, dualBacklog.length - 32);
      }
      return;
    }
    default:
      eventListeners.get(event)?.forEach((listener) => listener(data));
  }
}

function request<T>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs = 12000
): Promise<T> {
  const host = getHostObject();
  if (!host) {
    return Promise.reject(new Error(`原生宿主不可用（${method}）`));
  }
  const id = nextRequestId++;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error(`原生调用超时（${method}）`));
    }, timeoutMs);
    pending.set(id, {
      resolve: (value) => resolve(value as T),
      reject,
      timer,
    });
    try {
      const payload: NativeRequest = { id, method, params };
      host.postMessage(JSON.stringify(payload));
    } catch (error) {
      pending.delete(id);
      window.clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

/**
 * 必须在 React 渲染和任何业务请求之前 await 一次。
 * 非 Android 环境 / 没有注入对象时立即返回。
 */
export function initAndroidHost(): Promise<void> {
  if (initPromise) return initPromise;
  const host = getHostObject();
  if (!host) {
    initPromise = Promise.resolve();
    return initPromise;
  }
  host.onmessage = (event) => handleNativeMessage(event.data);
  initPromise = (async () => {
    try {
      const state = await request<HostSnapshot>('host.hello', {}, 8000);
      if (!state || typeof state !== 'object' || typeof state.protocol !== 'number') {
        throw new Error('host.hello 返回了无效状态');
      }
      snapshot = state;
      lastInitError = null;
    } catch (error) {
      lastInitError = error instanceof Error ? error.message : String(error);
      // 不阻止界面启动：会退化为无原生能力的单屏预览，并在控制台保留具体原因。
      console.error('[VitrineHost] handshake failed', error);
    }
  })();
  return initPromise;
}

/** 订阅原生协调器路由过来的双屏消息（payload 仍是现有 DualScreenBus 的 JSON 结构）。 */
export function subscribeNativeDual(listener: (payload: unknown) => void): () => void {
  if (!isNativeHostAvailable()) return () => {};
  dualListeners.add(listener);
  if (dualBacklog.length > 0) {
    const queued = dualBacklog;
    dualBacklog = [];
    for (const payload of queued) listener(payload);
  }
  return () => {
    dualListeners.delete(listener);
  };
}

/**
 * 给非原生页面（比如直接刷新 / 嵌入其它宿主）订阅原生事件的逃生口。
 * 目前只在双屏显示与关闭事件之上使用；业务优先用 DualScreenBus。
 */
export function subscribeHostEvent(event: string, listener: (data: unknown) => void): () => void {
  let set = eventListeners.get(event);
  if (!set) {
    set = new Set();
    eventListeners.set(event, set);
  }
  set.add(listener);
  return () => set?.delete(listener);
}

/**
 * 所有跨进程 native 能力都在这个对象里；调用方要处理 Promise 失败。
 * 保持方法数量少、每个方法只对应一个真实原生能力。
 */
export const androidHost = {
  /** 重新向原生要一份权威状态（显示热插拔、权限等可能变化）。 */
  getState(): Promise<HostSnapshot> {
    return request<HostSnapshot>('host.getState').then((state) => {
      snapshot = state;
      return state;
    });
  },

  openServerSettings(): Promise<boolean> {
    return request<boolean>('app.openServerSettings');
  },

  setServerUrl(url: string): Promise<string> {
    return request<string>('settings.setServerUrl', { url });
  },

  openAuxiliary(): Promise<boolean> {
    return request<boolean>('dual.openAuxiliary');
  },

  closeAuxiliary(): Promise<boolean> {
    return request<boolean>('dual.closeAuxiliary');
  },

  /** 经原生 DualScreenCoordinator 路由到另一块屏；snapshot/command 的合法性由原生判定。 */
  publishDual(payload: unknown): Promise<boolean> {
    return request<boolean>('dual.publish', { payload });
  },

  scanLocalGames(): Promise<string> {
    return request<string>('rom.scanLocal', {}, 30000);
  },

  hasStoragePermission(): Promise<boolean> {
    return request<boolean>('storage.hasAllFiles');
  },

  requestStoragePermission(): Promise<boolean> {
    return request<boolean>('storage.requestAllFiles');
  },

  hasRomFolderAccess(): Promise<boolean> {
    return request<boolean>('storage.hasRomFolderAccess');
  },

  requestRomFolderAccess(): Promise<boolean> {
    return request<boolean>('storage.requestRomFolderAccess');
  },

  launchExternalEmulator(packageName: string, romPath = ''): Promise<boolean> {
    return request<boolean>('rom.launchExternalEmulator', { packageName, romPath });
  },

  launchExternalRom(platformId: string, romPath: string): Promise<string> {
    return request<string>('rom.launchExternalRom', { platformId, romPath }, 15000);
  },

  downloadAndLaunchRom(
    platformId: string,
    releaseId: string,
    fileName: string,
    title: string,
    accessToken: string
  ): Promise<string> {
    return request<string>(
      'rom.downloadAndLaunch',
      { platformId, releaseId, fileName, title, accessToken },
      15000
    );
  },
};
