import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LAUNCHER_ALL_ID, type SettingsTab, VitrineProvider, useVitrine } from './store/VitrineContext';
import { getImageVariantUrl, vitrineClient } from './api/vitrineClient';
import { GameMenuModal } from './components/GameMenuModal';
import { SettingsModal } from './components/SettingsModal';
import { LaunchOverlay, TaskTray, VersionModal } from './components/VersionAndLaunchModals';
import { ConfirmModal } from './components/ConfirmModal';
import { FocusCursorOverlay } from './components/FocusCursorOverlay';
import { useAuth } from './store/authContext';
import { RETRO_WASM_CORES } from './utils/retroWasmCores';
import { makeFallbackFanart } from './utils/coverArt';
import { sound } from './utils/audioEngine';
import { INPUT_HINTS, markGamepadInput, useInputModality, useInputModalityDetector } from './utils/inputModality';
import { Icons } from './components/Icons';
import {
  type NavDir,
  type NavSource,
  activateNavElement,
  clearNavFocus,
  dispatchVitrineNav,
  focusFirstInScope,
  getCurrentNavFocus,
  getTopNavScope,
  moveSpatialFocus,
  scrollActiveContainerWithStick,
  setNavFocus,
} from './utils/spatialNav';
import {
  DualScreenBus,
  type DualScreenCommand,
  type DualScreenStateSnapshot,
  hasAndroidSecondaryDisplay,
  isSimulatorIframe,
} from './utils/dualScreenBridge';
import { androidHost } from './utils/androidHost';
import './styles/tactile.css';

// 下屏 / 主屏路由视图 / 大型覆盖层都是按需 chunk：副屏不加载启动页、库、详情等主屏视图，
// 主屏单屏启动也不会加载双屏下屏的代码。所有 chunk 仍通过 appassets 虚拟源同源加载。
const LauncherView = React.lazy(() =>
  import('./components/LauncherView').then((m) => ({ default: m.LauncherView }))
);
const LauncherAllView = React.lazy(() =>
  import('./components/LauncherAllView').then((m) => ({ default: m.LauncherAllView }))
);
const LibraryView = React.lazy(() =>
  import('./components/LibraryView').then((m) => ({ default: m.LibraryView }))
);
const GameDetailView = React.lazy(() =>
  import('./components/GameDetailView').then((m) => ({ default: m.GameDetailView }))
);
const DualAuxShell = React.lazy(() =>
  import('./components/DualAuxShell').then((m) => ({ default: m.DualAuxShell }))
);
const LauncherLayoutEditor = React.lazy(() =>
  import('./components/LauncherLayoutEditor').then((m) => ({ default: m.LauncherLayoutEditor }))
);
const RpDuoSimulator = React.lazy(() =>
  import('./components/RpDuoSimulator').then((m) => ({ default: m.RpDuoSimulator }))
);

// 实体手柄方向输入节奏：按住后等待一段时间再连发，避免一次按压连续跳过多个条目。
const GAMEPAD_HOLD_DELAY_MS = 400;
const GAMEPAD_REPEAT_INTERVAL_MS = 180;
// 左摇杆方向阈值带迟滞，避免摇杆在临界值附近抖动时反复触发。
const GAMEPAD_STICK_ENTER_THRESHOLD = 0.62;
const GAMEPAD_STICK_RELEASE_THRESHOLD = 0.35;

const PS4WavesBackground: React.FC<{ staticOnly?: boolean }> = ({ staticOnly = false }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let t = 0;
    let raf = 0;
    const drawFrame = () => {
      const g = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
      g.addColorStop(0, '#002366');
      g.addColorStop(0.55, '#0047ab');
      g.addColorStop(1, '#001438');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        ctx.moveTo(0, canvas.height);
        for (let x = 0; x <= canvas.width; x += 28) {
          const y =
            canvas.height * (0.45 + k * 0.08) +
            Math.sin(x * 0.003 + t + k) * 48 +
            Math.cos(x * 0.0018 - t * 0.7) * 26;
          ctx.lineTo(x, y);
        }
        ctx.lineTo(canvas.width, canvas.height);
        ctx.closePath();
        ctx.fillStyle = `rgba(96, 165, 250, ${0.07 - k * 0.01})`;
        ctx.fill();
      }
    };
    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      if (staticOnly) drawFrame();
    };
    window.addEventListener('resize', resize);
    resize();

    if (staticOnly) {
      return () => {
        window.removeEventListener('resize', resize);
      };
    }

    const draw = () => {
      t += 0.008;
      drawFrame();
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, [staticOnly]);

  return <canvas id="ps4-waves-canvas" ref={canvasRef} />;
};

interface BackdropVideoProps {
  videoUrl?: string;
  playNonce: number;
  onPauseTail: () => void;
  framed?: boolean;
}

const BackdropVideo: React.FC<BackdropVideoProps> = ({ videoUrl, playNonce, onPauseTail, framed = false }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const pausedByTailRef = useRef<boolean>(false);

  useEffect(() => {
    pausedByTailRef.current = false;
    const el = videoRef.current;
    if (!el || !videoUrl) return;
    el.currentTime = 0;
    const promise = el.play();
    if (promise && typeof promise.catch === 'function') {
      promise.catch(() => {
        // Ignore autoplay rejection if browser blocks unmuted/early play
      });
    }
  }, [videoUrl, playNonce]);

  if (!videoUrl) return null;

  return (
    <div className="backdrop-video-anchor" aria-hidden="true">
      <div className="backdrop-video-stage">
        <video
          ref={videoRef}
          key={videoUrl}
          className="backdrop-video-el"
          src={videoUrl}
          muted
          playsInline
          autoPlay
          preload="metadata"
          onTimeUpdate={(e) => {
            const v = e.currentTarget;
            if (
              !pausedByTailRef.current &&
              Number.isFinite(v.duration) &&
              v.duration > 3.5 &&
              v.currentTime >= v.duration - 3
            ) {
              pausedByTailRef.current = true;
              v.pause();
              onPauseTail();
            }
          }}
          onEnded={() => {
            if (!pausedByTailRef.current) {
              pausedByTailRef.current = true;
              onPauseTail();
            }
          }}
        />
        <div className="backdrop-video-edge-blur" />
        <div className="backdrop-video-scanlines" />
        {framed && <div className="backdrop-video-caption">CRT PREVIEW</div>}
      </div>
    </div>
  );
};

const VitrineShell: React.FC = () => {
  const { activeProfile, openSwitcher } = useAuth();
  const {
    loading,
    backendOnline,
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
    platforms,
    libraryBindFilter,
    setLibraryBindFilter,
    librarySearchQuery,
    setLibrarySearchQuery,
    showEmptyPlatforms,
    setShowEmptyPlatforms,
    dualLibraryViewMode,
    setDualLibraryViewMode,
    launcherGames,
    games,
    frontendState,
    selectedGameId,
    setSelectedGameId,
    detailBackRoute,
    openGameDetail,
    openGameMenu,
    openSettings,
    updateGlobalSettings,
    refreshAll,
    launchGame,
    launchApp,
    selectGameRelease,
    updateGameConfig,
    addAppTile,
    removeAppTile,
    loadGameDetail,
    getGameConfig,
    getMergedGameDisplay,
    versionModal,
    gameMenu,
    settingsModal,
    confirmState,
    launchOverlay,
    launcherVideoStatus,
    setLauncherVideoStatus,
    launcherVideoPlayNonce,
    closeVersionModal,
    closeGameMenu,
    closeSettings,
    resolveConfirm,
    closeLaunchOverlay,
  } = useVitrine();

  // 按键提示随最近使用的输入设备在键盘（Q / E / Enter…）与手柄（L1 / L2 / A…）之间自动切换
  const inputModality = useInputModality();
  const inputHints = INPUT_HINTS[inputModality];
  useInputModalityDetector();

  // RP Duo 双屏状态：'single' | 'simulated' | 'primary' | 'auxiliary'
  const [auxSnapshot, setAuxSnapshot] = useState<DualScreenStateSnapshot | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [layoutEditorOpen, setLayoutEditorOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('layoutEditor') === '1';
    } catch {
      return false;
    }
  });
  const [searchQ, setSearchQ] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchHits, setSearchHits] = useState<
    Array<{ id: string; title: string; titleEn: string; platformShort: string; year?: number; developer?: string }>
  >([]);
  const busRef = useRef<DualScreenBus | null>(null);
  const autoAttachedRef = useRef<boolean>(false);
  const simImeOverrideRef = useRef<boolean>(false);
  const simNavHandlerRef = useRef<(detail: Parameters<typeof dispatchVitrineNav>[0]) => void>(() => {});
  const detailPrefetchedRef = useRef<string>('');
  const executeDualCommandRef = useRef<(cmd: DualScreenCommand) => void>(() => {});
  const publishLiveSnapshotRef = useRef<() => void>(() => {});
  const searchModalRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const isEmulatorPlaying = Boolean(
    launchOverlay?.open &&
      launchOverlay.game &&
      (launchOverlay.prep?.mode === 'web_fc_wasm' ||
        ((launchOverlay.prep?.mode as string) === 'web_retro_wasm' &&
          RETRO_WASM_CORES[launchOverlay.game.platformId]))
  );

  const handleOpenAccountSwitcher = () => {
    if (isEmulatorPlaying || launchOverlay?.open) {
      showToast('请先退出正在运行的游戏，再切换用户');
      return;
    }
    openSwitcher();
  };

  // 全局搜索防抖（在线走 /api/v2/search，离线走本地内存检索）
  useEffect(() => {
    if (!searchOpen) return;
    const q = searchQ.trim();
    if (!q) {
      setSearchHits([]);
      setSearchBusy(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      if (backendOnline) {
        setSearchBusy(true);
        try {
          const res = await vitrineClient.searchWorks(q, 40);
          setSearchHits(
            (res.works || []).map((w) => ({
              id: w.work_key,
              title: w.title_zh || w.title_en || w.title_jp || w.work_key,
              titleEn: w.title_en || w.title_jp || '',
              platformShort: w.platform_short || w.platform_id.toUpperCase(),
              year: w.year,
              developer: w.developer,
            }))
          );
          return;
        } catch {
          // fallback to local filter below
        } finally {
          setSearchBusy(false);
        }
      }
      const ql = q.toLowerCase();
      setSearchHits(
        games
          .filter((g) => `${g.title} ${g.titleEn} ${g.developer} ${g.platformShort}`.toLowerCase().includes(ql))
          .slice(0, 40)
          .map((g) => ({
            id: g.id,
            title: g.title,
            titleEn: g.titleEn,
            platformShort: g.platformShort,
            year: g.year,
            developer: g.developer,
          }))
      );
    }, 220);
    return () => window.clearTimeout(timer);
  }, [searchOpen, searchQ, backendOnline, games]);

  useEffect(() => {
    const active = dualRole === 'primary' || dualRole === 'auxiliary';
    const bus = new DualScreenBus(active);
    busRef.current = bus;
    if (!active) {
      return () => bus.dispose();
    }
    const unsub = bus.subscribe((payload) => {
      if (dualRole === 'auxiliary' && payload.kind === 'snapshot' && payload.snapshot) {
        setAuxSnapshot(payload.snapshot);
      } else if (dualRole === 'primary' && payload.kind === 'command' && payload.command) {
        if (payload.command.type === 'REQUEST_SNAPSHOT') {
          publishLiveSnapshotRef.current();
        } else {
          executeDualCommandRef.current(payload.command);
        }
      }
    });
    if (dualRole === 'auxiliary') {
      bus.sendCommand({ type: 'REQUEST_SNAPSHOT', sender: 'auxiliary', timestamp: Date.now() });
    }
    return () => {
      unsub();
      bus.dispose();
    };
  }, [dualRole]);

  useEffect(() => {
    if (dualRole !== 'auxiliary') return;
    const onAuxCmd = (ev: Event) => {
      const cmd = (ev as CustomEvent<DualScreenCommand>).detail;
      if (cmd) busRef.current?.sendCommand(cmd);
    };
    window.addEventListener('vitrine:aux-command', onAuxCmd);
    return () => window.removeEventListener('vitrine:aux-command', onAuxCmd);
  }, [dualRole]);

  // 监听 Android 软键盘弹出（visualViewport 压缩）以抬升弹窗和输入框
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const vv = window.visualViewport;
    const syncViewport = () => {
      if (simImeOverrideRef.current) return;
      const winH = window.innerHeight || 0;
      const curH = vv?.height || winH;
      const keyboardOpen = winH > 0 && curH > 0 && curH < winH * 0.78;
      document.body.classList.toggle('has-virtual-keyboard', keyboardOpen);
      if (keyboardOpen) {
        document.documentElement.style.setProperty('--vvh', `${Math.round(curH)}px`);
      } else {
        document.documentElement.style.removeProperty('--vvh');
      }
    };
    syncViewport();
    vv?.addEventListener('resize', syncViewport);
    window.addEventListener('resize', syncViewport);
    return () => {
      vv?.removeEventListener('resize', syncViewport);
      window.removeEventListener('resize', syncViewport);
    };
  }, []);

  // RP DUO 网页模拟器内嵌 iframe 联动：接收虚拟手柄指令、键盘穿透、热区/IME 调试状态
  useEffect(() => {
    if (!isSimulatorIframe()) return;
    const roleLabel = dualRole === 'auxiliary' ? 'auxiliary' : 'primary';
    const onPointerDown = () => {
      window.parent?.postMessage({ type: 'vitrine:sim-focus', role: roleLabel }, window.location.origin);
    };
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin || !ev.data || typeof ev.data !== 'object') return;
      const msg = ev.data as {
        type?: string;
        detail?: Parameters<typeof dispatchVitrineNav>[0];
        key?: string;
        code?: string;
        ctrlKey?: boolean;
        metaKey?: boolean;
        showHitboxes?: boolean;
        imeActive?: boolean;
        vvh?: number | null;
        theme?: typeof frontendState.theme;
        handheldPerfMode?: boolean;
      };
      if (msg.type === 'vitrine:sim-nav' && msg.detail) {
        markGamepadInput();
        simNavHandlerRef.current(msg.detail);
      } else if (msg.type === 'vitrine:sim-keydown' && msg.key) {
        window.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: msg.key,
            code: msg.code || msg.key,
            ctrlKey: Boolean(msg.ctrlKey),
            metaKey: Boolean(msg.metaKey),
            bubbles: true,
            cancelable: true,
          })
        );
      } else if (msg.type === 'vitrine:sim-debug') {
        document.body.classList.toggle('sim-show-hitboxes', Boolean(msg.showHitboxes));
        simImeOverrideRef.current = Boolean(msg.imeActive);
        document.body.classList.toggle('has-virtual-keyboard', Boolean(msg.imeActive));
        if (msg.imeActive && typeof msg.vvh === 'number') {
          document.documentElement.style.setProperty('--vvh', `${Math.round(msg.vvh)}px`);
        } else if (!msg.imeActive) {
          document.documentElement.style.removeProperty('--vvh');
        }
      } else if (msg.type === 'vitrine:sim-settings') {
        const patch: Partial<typeof frontendState.global> = {};
        if (typeof msg.handheldPerfMode === 'boolean' && msg.handheldPerfMode !== Boolean(frontendState.global.handheldPerfMode)) {
          patch.handheldPerfMode = msg.handheldPerfMode;
        }
        const themeChanged = msg.theme && msg.theme !== frontendState.theme;
        if (Object.keys(patch).length > 0 || themeChanged) {
          updateGlobalSettings(patch, themeChanged ? msg.theme : undefined);
        }
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('message', onMessage);
    };
  }, [dualRole, frontendState.theme, frontendState.global.handheldPerfMode, updateGlobalSettings]);

  // 仅在首次启动检测到 Android 物理副屏时自动进入双屏（退出后不再强行重新拉回）
  useEffect(() => {
    if (autoAttachedRef.current) return;
    autoAttachedRef.current = true;
    if (dualRole === 'single' && hasAndroidSecondaryDisplay()) {
      void androidHost
        .openAuxiliary()
        .then((ok) => {
          if (ok) setDualRole('primary');
        })
        .catch((error) => {
          console.warn('[VitrineHost] 自动打开副屏失败', error);
        });
    }
  }, [dualRole, setDualRole]);

  const enterDualScreen = useCallback(async () => {
    autoAttachedRef.current = true;
    if (hasAndroidSecondaryDisplay()) {
      try {
        const ok = await androidHost.openAuxiliary();
        if (ok) {
          setDualRole('primary');
          return;
        }
      } catch (error) {
        console.warn('[VitrineHost] 打开副屏失败', error);
      }
    }
    setDualRole('simulated');
  }, [setDualRole]);

  const exitDualScreen = useCallback(() => {
    autoAttachedRef.current = true;
    void androidHost.closeAuxiliary().catch(() => false);
    setDualRole('single');
    try {
      if (window.location.search.includes('screen=')) {
        window.history.replaceState(null, '', window.location.pathname);
      }
    } catch {
      // ignore
    }
  }, [setDualRole]);

  useEffect(() => {
    const onEnterDual = () => enterDualScreen();
    window.addEventListener('vitrine:enter-dual-screen', onEnterDual);
    return () => window.removeEventListener('vitrine:enter-dual-screen', onEnterDual);
  }, [enterDualScreen]);

  useEffect(() => {
    const onExitDual = () => {
      autoAttachedRef.current = true;
      setDualRole('single');
    };
    window.addEventListener('vitrine:exit-dual-screen', onExitDual);
    return () => window.removeEventListener('vitrine:exit-dual-screen', onExitDual);
  }, [setDualRole]);

  const visibleLauncherGames = launcherGames.slice(0, frontendState.global.launcherLimit || 10);
  const lastNavTickRef = useRef<number>(0);
  const lastRealGameIdRef = useRef<string>('');
  // 手柄按键上一帧状态放在 ref 中：路由 / 页签变化会重建轮询 effect，
  // 若重置为空数组，按住 L1 跨页返回时会被识别成第二次按下并误切换页签
  const gamepadButtonsRef = useRef<boolean[]>([]);

  useEffect(() => {
    if (selectedGameId && selectedGameId !== LAUNCHER_ALL_ID) {
      lastRealGameIdRef.current = selectedGameId;
    }
  }, [selectedGameId]);

  // 重新打开应用（包括从桌面图标重新唤起同一个 singleTask Activity）时，
  // 启动页的光标默认回到游戏队列的第一个游戏。
  useEffect(() => {
    const onAppForeground = () => {
      if (dualRole === 'auxiliary') return;
      if (route === 'launcher' && launcherGames.length > 0) {
        setSelectedGameId(launcherGames[0].id);
      }
    };
    window.addEventListener('vitrine:app-foreground', onAppForeground);
    return () => window.removeEventListener('vitrine:app-foreground', onAppForeground);
  }, [dualRole, route, launcherGames, setSelectedGameId]);

  // 路由、启动页页签切换时清理残余方向焦点；鼠标点击时让位给指针体验
  useEffect(() => {
    clearNavFocus();
  }, [route, launcherTab]);

  useEffect(() => {
    const onPointerDown = () => clearNavFocus();
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, []);

  useEffect(() => {
    if (!searchOpen) return;
    const raf = requestAnimationFrame(() => {
      if (searchInputRef.current) {
        setNavFocus(searchInputRef.current, { playSound: false });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [searchOpen]);

  const stepFocus = useCallback(
    (delta: 1 | -1) => {
      const ids: string[] =
        route === 'launcher'
          ? visibleLauncherGames.length > 0
            ? [...visibleLauncherGames.map((g) => g.id), LAUNCHER_ALL_ID]
            : []
          : games.map((g) => g.id);
      if (ids.length === 0) return;
      const now = performance.now();
      if (now - lastNavTickRef.current < 45) return;
      lastNavTickRef.current = now;

      const idx = ids.indexOf(selectedGameId);
      const cur = idx >= 0 ? idx : 0;
      const next = (cur + delta + ids.length) % ids.length;
      sound.playSelect();
      setSelectedGameId(ids[next]);
    },
    [route, visibleLauncherGames, games, selectedGameId, setSelectedGameId]
  );

  const handleBackAction = useCallback(
    (source: NavSource) => {
      if (dispatchVitrineNav({ kind: 'back', source })) return;
      if (confirmState) return resolveConfirm(false);
      if (searchOpen) return setSearchOpen(false);
      if (launchOverlay?.open) return closeLaunchOverlay();
      if (gameMenu) return closeGameMenu();
      if (versionModal) return closeVersionModal();
      if (settingsModal.open) return closeSettings();
      if (getCurrentNavFocus()?.closest('.top-nav')) {
        clearNavFocus();
        return;
      }
      if (route === 'game-detail') return setRoute(detailBackRoute || 'launcher');
      if (route === 'launcher-all' || route === 'library-list' || route === 'library-platforms') {
        return setRoute('launcher');
      }
      if (dualRole === 'simulated') return exitDualScreen();
    },
    [
      confirmState,
      resolveConfirm,
      searchOpen,
      launchOverlay,
      closeLaunchOverlay,
      gameMenu,
      closeGameMenu,
      versionModal,
      closeVersionModal,
      settingsModal.open,
      closeSettings,
      dualRole,
      exitDualScreen,
      route,
      detailBackRoute,
      setRoute,
    ]
  );

  const handleDirAction = useCallback(
    (dir: NavDir, source: NavSource) => {
      if (dispatchVitrineNav({ kind: 'dir', dir, source })) return;
      const scope = getTopNavScope();
      if (
        !scope &&
        dualRole !== 'auxiliary' &&
        route === 'launcher' &&
        launcherTab === 'games' &&
        visibleLauncherGames.length > 0 &&
        (dir === 'left' || dir === 'right') &&
        !getCurrentNavFocus()
      ) {
        stepFocus(dir === 'right' ? 1 : -1);
        return;
      }
      moveSpatialFocus(dir, scope?.el || null);
    },
    [dualRole, route, launcherTab, visibleLauncherGames.length, stepFocus]
  );

  const handleConfirmAction = useCallback(
    (source: NavSource) => {
      if (dispatchVitrineNav({ kind: 'confirm', source })) return;
      const scope = getTopNavScope();
      const cur = getCurrentNavFocus(scope?.el || null);
      if (cur) {
        activateNavElement(cur, source);
        return;
      }
      if (scope?.el) {
        const first = focusFirstInScope(scope.el);
        if (first) activateNavElement(first, source);
        return;
      }
      if (dualRole !== 'auxiliary' && route === 'launcher' && (dualActive || launcherTab === 'games') && selectedGameId) {
        if (selectedGameId === LAUNCHER_ALL_ID) {
          setRoute('launcher-all');
        } else {
          launchGame(selectedGameId);
        }
      }
    },
    [dualRole, dualActive, route, launcherTab, selectedGameId, setRoute, launchGame]
  );

  const handleShoulderAction = useCallback(
    (shoulder: 'l1' | 'r1' | 'l2' | 'r2', source: NavSource) => {
      if (dispatchVitrineNav({ kind: 'shoulder', shoulder, source })) return;
      if (getTopNavScope() || dualRole === 'auxiliary') return;
      if (shoulder === 'l1') {
        if (route === 'launcher') {
          setLauncherTab(launcherTab === 'games' ? 'apps' : 'games');
        } else {
          setLauncherTab('games');
          setRoute('launcher');
        }
      } else if (shoulder === 'l2') {
        setRoute(route === 'launcher' || route === 'launcher-all' ? 'library-list' : 'launcher');
      }
    },
    [dualRole, route, launcherTab, setLauncherTab, setRoute]
  );

  const handleContextualAction = useCallback(
    (kind: 'more' | 'detail' | 'menu' | 'video', source: NavSource) => {
      if (dispatchVitrineNav({ kind, source })) return;
      if (getTopNavScope() || dualRole === 'auxiliary') return;
      if (!selectedGameId || selectedGameId === LAUNCHER_ALL_ID) return;
      if (kind === 'menu') {
        openGameMenu(selectedGameId, 'menu');
      } else if (kind === 'detail' && route !== 'game-detail') {
        openGameDetail(selectedGameId, route);
      }
    },
    [dualRole, selectedGameId, route, openGameMenu, openGameDetail]
  );

  simNavHandlerRef.current = (detail) => {
    if (detail.kind === 'dir' && detail.dir) {
      handleDirAction(detail.dir, 'gamepad');
    } else if (detail.kind === 'confirm') {
      handleConfirmAction('gamepad');
    } else if (detail.kind === 'back') {
      handleBackAction('gamepad');
    } else if (detail.kind === 'shoulder' && detail.shoulder) {
      handleShoulderAction(detail.shoulder, 'gamepad');
    } else if (detail.kind === 'search') {
      setSearchOpen((v) => !v);
    } else if (
      detail.kind === 'more' ||
      detail.kind === 'detail' ||
      detail.kind === 'menu' ||
      detail.kind === 'video'
    ) {
      handleContextualAction(detail.kind, 'gamepad');
    } else {
      dispatchVitrineNav(detail);
    }
  };

  useEffect(() => {
    const onOpenEditor = () => setLayoutEditorOpen(true);
    window.addEventListener('vitrine:open-layout-editor', onOpenEditor);
    return () => window.removeEventListener('vitrine:open-layout-editor', onOpenEditor);
  }, []);

  // 全场景键盘映射（支持全界面 4 向焦点移动、确认、返回、搜素、设置、页签与双屏切换）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEmulatorPlaying) return;
      // 物理双屏：键盘/手柄按键只驱动上屏。下屏仅保留右摇杆滚动（见下方手柄轮询）。
      if (e.key === 'F10') {
        e.preventDefault();
        if (isSimulatorIframe()) {
          window.parent?.postMessage({ type: 'vitrine:exit-sim' }, window.location.origin);
          return;
        }
        if (dualRole === 'single') {
          enterDualScreen();
        } else {
          exitDualScreen();
        }
        return;
      }
      if (dualRole === 'auxiliary') return;

      if (e.key === 'F9') {
        e.preventDefault();
        setLayoutEditorOpen((v) => !v);
        return;
      }

      if (layoutEditorOpen) return;

      const target = e.target as HTMLElement | null;
      const tagName = target?.tagName || '';
      const isTextInput =
        tagName === 'TEXTAREA' ||
        (tagName === 'INPUT' &&
          !['checkbox', 'radio', 'button', 'submit', 'color', 'file'].includes(
            (target as HTMLInputElement).type
          ));

      if (e.key === 'Escape') {
        e.preventDefault();
        handleBackAction('keyboard');
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !confirmState) {
        e.preventDefault();
        setSearchOpen((v) => !v);
        return;
      }

      if (isTextInput) {
        if (searchOpen && searchModalRef.current && e.key === 'ArrowDown') {
          e.preventDefault();
          moveSpatialFocus('down', searchModalRef.current, target);
        } else if (searchOpen && e.key === 'Enter' && searchHits.length > 0 && target === searchInputRef.current) {
          e.preventDefault();
          setSearchOpen(false);
          openGameDetail(searchHits[0].id, route);
        }
        return;
      }

      if (tagName === 'SELECT') {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          handleDirAction(e.key === 'ArrowLeft' ? 'left' : 'right', 'keyboard');
        }
        return;
      }

      if (e.key === 'Backspace') {
        e.preventDefault();
        handleBackAction('keyboard');
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const dir: NavDir =
          e.key === 'ArrowUp'
            ? 'up'
            : e.key === 'ArrowDown'
              ? 'down'
              : e.key === 'ArrowLeft'
                ? 'left'
                : 'right';
        handleDirAction(dir, 'keyboard');
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        handleConfirmAction('keyboard');
        return;
      }

      if (e.key === '/' && !confirmState && !launchOverlay?.open && !gameMenu && !versionModal && !settingsModal.open) {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }

      if ((e.key === 'F2' || e.key === ',') && !confirmState && !launchOverlay?.open) {
        e.preventDefault();
        if (!settingsModal.open) openSettings('global');
        return;
      }

      if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        const scope = getTopNavScope();
        const isModalOrSubTab = Boolean(scope || dualRole !== 'single' || route === 'game-detail');
        handleShoulderAction(e.key === ']' ? 'r1' : isModalOrSubTab ? 'l1' : 'r2', 'keyboard');
        return;
      }

      if (getTopNavScope()) {
        if (e.key === 'm' || e.key === 'M') {
          handleContextualAction('more', 'keyboard');
        }
        return;
      }

      if (!e.repeat && e.key === '1') {
        e.preventDefault();
        handleShoulderAction('l1', 'keyboard');
        return;
      }

      if (!e.repeat && e.key === '2') {
        e.preventDefault();
        handleShoulderAction('l2', 'keyboard');
        return;
      }

      if (e.key === 'p' || e.key === 'P' || e.key === '+' || e.key === '=') {
        e.preventDefault();
        handleContextualAction('menu', 'keyboard');
        return;
      }

      if (e.key === 'i' || e.key === 'I' || e.key === 'y' || e.key === 'Y') {
        e.preventDefault();
        handleContextualAction('detail', 'keyboard');
        return;
      }

      if (e.key === 'm' || e.key === 'M' || e.key === '.') {
        e.preventDefault();
        handleContextualAction('more', 'keyboard');
        return;
      }

      if (e.key === 'v' || e.key === 'V') {
        e.preventDefault();
        handleContextualAction('video', 'keyboard');
        return;
      }

      if ((e.key === 'q' || e.key === 'Q' || e.key === 'e' || e.key === 'E') && !confirmState && !launchOverlay?.open) {
        e.preventDefault();
        dispatchVitrineNav({
          kind: 'game_step',
          delta: e.key === 'q' || e.key === 'Q' ? -1 : 1,
          source: 'keyboard',
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isEmulatorPlaying,
    dualRole,
    route,
    confirmState,
    searchOpen,
    searchHits,
    launchOverlay,
    gameMenu,
    versionModal,
    settingsModal.open,
    handleBackAction,
    handleDirAction,
    handleConfirmAction,
    handleShoulderAction,
    handleContextualAction,
    openGameDetail,
    openSettings,
    enterDualScreen,
    exitDualScreen,
  ]);

  // 手柄处理函数通过 ref 取最新值，避免 selectedGameId 等变化导致轮询 effect 重建、重置按住计时。
  const gamepadActionsRef = useRef({
    back: handleBackAction,
    confirm: handleConfirmAction,
    contextual: handleContextualAction,
    shoulder: handleShoulderAction,
    dir: handleDirAction,
  });
  useEffect(() => {
    gamepadActionsRef.current = {
      back: handleBackAction,
      confirm: handleConfirmAction,
      contextual: handleContextualAction,
      shoulder: handleShoulderAction,
      dir: handleDirAction,
    };
  });

  // 全场景 Gamepad API 轮询（4 向十字键 + 左摇杆连发控制 + 右摇杆滚动 + 全功能键映射）
  useEffect(() => {
    let holdDir: NavDir | null = null;
    let holdStartAt = 0;
    let lastRepeatAt = 0;
    let stickXActive = false;
    let stickYActive = false;
    let raf = 0;

    const poll = () => {
      if (!isEmulatorPlaying) {
        const actions = gamepadActionsRef.current;
        const pads = navigator.getGamepads ? navigator.getGamepads() : [];
        const pad = Array.from(pads || []).find((p): p is Gamepad => Boolean(p && p.connected));
        if (pad) {
          const rStickX = pad.axes?.[2] ?? 0;
          const rStickY = pad.axes?.[3] ?? 0;

          if (dualRole === 'auxiliary') {
            // 物理双屏：下屏不响应任何按钮 / 十字键 / 左摇杆，只保留右摇杆滚动。
            scrollActiveContainerWithStick(rStickX, rStickY);
          } else {
            const pressed = pad.buttons.map((b) => b.pressed || b.value > 0.55);
            const lastBtns = gamepadButtonsRef.current;
            const edge = (idx: number) => pressed[idx] && !lastBtns[idx];

            const axisX = pad.axes?.[0] ?? 0;
            const axisY = pad.axes?.[1] ?? 0;
            const hatX = pad.axes?.[6] ?? 0;
            const hatY = pad.axes?.[7] ?? 0;

            stickXActive =
              Math.abs(axisX) >
              (stickXActive ? GAMEPAD_STICK_RELEASE_THRESHOLD : GAMEPAD_STICK_ENTER_THRESHOLD);
            stickYActive =
              Math.abs(axisY) >
              (stickYActive ? GAMEPAD_STICK_RELEASE_THRESHOLD : GAMEPAD_STICK_ENTER_THRESHOLD);

            const dirUp = pressed[12] || (stickYActive && axisY < 0) || hatY < -0.55;
            const dirDown = pressed[13] || (stickYActive && axisY > 0) || hatY > 0.55;
            const dirLeft = pressed[14] || (stickXActive && axisX < 0) || hatX < -0.55;
            const dirRight = pressed[15] || (stickXActive && axisX > 0) || hatX > 0.55;

            let curDir: NavDir | null = null;
            if (dirUp && !dirDown) curDir = 'up';
            else if (dirDown && !dirUp) curDir = 'down';
            else if (dirLeft && !dirRight) curDir = 'left';
            else if (dirRight && !dirLeft) curDir = 'right';

            if (edge(1)) {
              actions.back('gamepad');
            } else if (edge(0)) {
              actions.confirm('gamepad');
            } else if (edge(2)) {
              actions.contextual('more', 'gamepad');
            } else if (edge(3)) {
              actions.contextual('detail', 'gamepad');
            } else if (edge(4)) {
              actions.shoulder('l1', 'gamepad');
            } else if (edge(5)) {
              actions.shoulder('r1', 'gamepad');
            } else if (edge(6)) {
              actions.shoulder('l2', 'gamepad');
            } else if (edge(7)) {
              actions.shoulder('r2', 'gamepad');
            } else if (edge(8) && !confirmState) {
              setSearchOpen((v) => !v);
            } else if (edge(9)) {
              actions.contextual('menu', 'gamepad');
            } else if (edge(11)) {
              actions.contextual('video', 'gamepad');
            } else if (curDir) {
              const now = performance.now();
              if (curDir !== holdDir) {
                holdDir = curDir;
                holdStartAt = now;
                lastRepeatAt = now;
                actions.dir(curDir, 'gamepad');
              } else if (
                now - holdStartAt >= GAMEPAD_HOLD_DELAY_MS &&
                now - lastRepeatAt >= GAMEPAD_REPEAT_INTERVAL_MS
              ) {
                lastRepeatAt = now;
                actions.dir(curDir, 'gamepad');
              }
            } else {
              holdDir = null;
            }

            scrollActiveContainerWithStick(rStickX, rStickY);
            gamepadButtonsRef.current = pressed;
          }
        } else {
          holdDir = null;
          stickXActive = false;
          stickYActive = false;
        }
      }
      raf = requestAnimationFrame(poll);
    };

    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [
    isEmulatorPlaying,
    layoutEditorOpen,
    confirmState,
    dualRole,
  ]);

  const preset = frontendState.theme || 'ps5-3d';
  const effectiveSelectedId =
    selectedGameId === LAUNCHER_ALL_ID ? lastRealGameIdRef.current : selectedGameId;
  const activeGame = games.find((g) => g.id === effectiveSelectedId) || launcherGames[0] || games[0];
  const isLibrary = route === 'library-platforms' || route === 'library-list';
  const isDetail = route === 'game-detail';
  const isLauncher = route === 'launcher' || route === 'launcher-all';
  const isLauncherGames = route === 'launcher' && (dualActive || launcherTab === 'games');
  // 全局背景仅在「启动页 · 游戏」和「单作详情页」使用对应作品 Fanart；
  // 切换到游戏库、启动页全部库、应用页等集合视图时，统一回退到无封面光晕背景（.is-ambient），避免残留上一款游戏底图。
  const launcherFocusedGame = isLauncherGames
    ? visibleLauncherGames.find((g) => g.id === effectiveSelectedId) || visibleLauncherGames[0]
    : undefined;
  const backdropGame = isLauncherGames
    ? launcherFocusedGame
    : isDetail
      ? activeGame
      : undefined;
  const bgVideoUrl =
    isLauncherGames && selectedGameId !== LAUNCHER_ALL_ID ? launcherFocusedGame?.media?.video : undefined;
  const showBgVideo = Boolean(
    bgVideoUrl && (launcherVideoStatus === 'playing' || launcherVideoStatus === 'paused_tail')
  );
  const rawBackdropUrl = backdropGame
    ? backdropGame.media?.fanart ||
      backdropGame.media?.screenshot ||
      backdropGame.media?.miximage ||
      makeFallbackFanart(backdropGame.title, backdropGame.platformShort, backdropGame.accent)
    : '';
  const backdropUrl = getImageVariantUrl(rawBackdropUrl, 'backdrop') || rawBackdropUrl;
  const blurBackdrop = Boolean(backdropUrl) && (isDetail || showBgVideo);

  const liveSnapshotGameRaw = isLauncherGames
    ? launcherFocusedGame || activeGame
    : activeGame;
  const liveSnapshotGame = useMemo(
    () => (liveSnapshotGameRaw ? getMergedGameDisplay(liveSnapshotGameRaw) : undefined),
    [liveSnapshotGameRaw, getMergedGameDisplay]
  );
  const boundStatsByPlatform = useMemo(() => {
    const map: Record<string, { total: number; bound: number }> = {};
    games.forEach((g) => {
      if (!map[g.platformId]) map[g.platformId] = { total: 0, bound: 0 };
      map[g.platformId].total += 1;
      if (g.scraped) map[g.platformId].bound += 1;
    });
    return map;
  }, [games]);

  const currentPlatformGames = useMemo(() => {
    const q = librarySearchQuery.trim().toLowerCase();
    return games.filter((g) => {
      if (g.platformId !== selectedPlatformId) return false;
      if (libraryBindFilter === 'bound' && !g.scraped) return false;
      if (libraryBindFilter === 'unbound' && g.scraped) return false;
      if (q) {
        const m = getMergedGameDisplay(g);
        return `${m.title} ${m.titleEn} ${m.developer} ${m.publisher}`.toLowerCase().includes(q);
      }
      return true;
    });
  }, [games, selectedPlatformId, libraryBindFilter, librarySearchQuery, getMergedGameDisplay]);

  const currentPlatformCount = currentPlatformGames.length;

  const libraryQuickList = useMemo(() => {
    if (!isLibrary) return undefined;
    return currentPlatformGames.map((g) => {
      const m = getMergedGameDisplay(g);
      return {
        id: g.id,
        title: m.title,
        titleEn: m.titleEn,
        platformShort: g.platformShort,
        pinyinInitial: g.pinyinInitial,
        year: g.year,
        scraped: g.scraped,
        hasLocal: g.hasLocal,
      };
    });
  }, [isLibrary, currentPlatformGames, getMergedGameDisplay]);

  const liveDualSnapshot = useMemo<DualScreenStateSnapshot>(
    () => ({
      route,
      launcherTab,
      selectedPlatformId,
      selectedGameId: effectiveSelectedId || liveSnapshotGame?.id || '',
      allFocused: selectedGameId === LAUNCHER_ALL_ID,
      focusedGame: liveSnapshotGame,
      focusedGameConfig: liveSnapshotGame ? getGameConfig(liveSnapshotGame.id) : undefined,
      apps: frontendState.apps,
      dualAppsOpenNonce,
      backendOnline,
      platforms,
      libraryBindFilter,
      librarySearchQuery,
      libraryViewMode: dualLibraryViewMode,
      showEmptyPlatforms,
      platformGameCount: currentPlatformCount,
      boundStatsByPlatform,
      libraryGames: libraryQuickList,
    }),
    [
      route,
      launcherTab,
      selectedPlatformId,
      selectedGameId,
      effectiveSelectedId,
      liveSnapshotGame,
      getGameConfig,
      frontendState.apps,
      dualAppsOpenNonce,
      backendOnline,
      platforms,
      libraryBindFilter,
      librarySearchQuery,
      dualLibraryViewMode,
      showEmptyPlatforms,
      currentPlatformCount,
      boundStatsByPlatform,
      libraryQuickList,
    ]
  );

  const executeDualCommand = useCallback(
    (cmd: DualScreenCommand) => {
      switch (cmd.type) {
        case 'SET_ROUTE':
          setRoute(cmd.route);
          if (cmd.launcherTab) setLauncherTab(cmd.launcherTab);
          break;
        case 'SELECT_PLATFORM':
          setSelectedPlatformId(cmd.platformId);
          break;
        case 'SET_LIBRARY_BIND_FILTER':
          setLibraryBindFilter(cmd.filter);
          break;
        case 'SET_LIBRARY_SEARCH':
          setLibrarySearchQuery(cmd.query);
          break;
        case 'SET_LIBRARY_VIEW_MODE':
          setDualLibraryViewMode(cmd.mode);
          break;
        case 'SET_SHOW_EMPTY_PLATFORMS':
          setShowEmptyPlatforms(cmd.show);
          break;
        case 'REFRESH_LIBRARY':
          void refreshAll(false);
          break;
        case 'OPEN_SEARCH':
          setSearchOpen(true);
          break;
        case 'OPEN_SETTINGS':
          openSettings((cmd.tab as SettingsTab) || 'global');
          break;
        case 'OPEN_ACCOUNT':
          handleOpenAccountSwitcher();
          break;
        case 'UPDATE_GLOBAL_SETTINGS':
          updateGlobalSettings(cmd.patch, cmd.theme);
          break;
        case 'PAUSE_UPPER_VIDEO':
          setLauncherVideoStatus('idle');
          break;
        case 'SELECT_GAME':
          setSelectedGameId(cmd.gameId);
          break;
        case 'LAUNCH_GAME':
          void launchGame(cmd.gameId, cmd.releaseId);
          break;
        case 'SELECT_RELEASE':
          selectGameRelease(cmd.gameId, cmd.releaseId, false);
          break;
        case 'TOGGLE_IN_LAUNCHER': {
          const inL = Boolean(getGameConfig(cmd.gameId).inLauncher);
          updateGameConfig(cmd.gameId, {
            inLauncher: !inL,
            lastTouchAt: new Date().toISOString().replace('T', ' ').slice(0, 19),
          });
          break;
        }
        case 'OPEN_GAME_MENU':
          openGameMenu(cmd.gameId, cmd.tab || 'menu');
          break;
        case 'OPEN_GAME_DETAIL':
          openGameDetail(cmd.gameId, route);
          break;
        case 'LAUNCH_APP':
          launchApp(cmd.app);
          break;
        case 'ADD_APP':
          addAppTile(cmd.app);
          break;
        case 'REMOVE_APP':
          removeAppTile(cmd.appId);
          break;
        case 'REQUEST_SNAPSHOT':
          busRef.current?.publishSnapshot(liveDualSnapshot);
          break;
      }
    },
    [
      setRoute,
      setLauncherTab,
      setSelectedPlatformId,
      setLibraryBindFilter,
      setLibrarySearchQuery,
      setDualLibraryViewMode,
      setShowEmptyPlatforms,
      refreshAll,
      openSettings,
      handleOpenAccountSwitcher,
      updateGlobalSettings,
      setSelectedGameId,
      launchGame,
      selectGameRelease,
      getGameConfig,
      updateGameConfig,
      openGameMenu,
      openGameDetail,
      route,
      launchApp,
      addAppTile,
      removeAppTile,
      setLauncherVideoStatus,
      liveDualSnapshot,
    ]
  );

  executeDualCommandRef.current = executeDualCommand;
  publishLiveSnapshotRef.current = () => {
    if (dualRole === 'primary') {
      busRef.current?.publishSnapshot(liveDualSnapshot);
    }
  };

  // 双屏模式下主屏/虚拟上屏预拉取焦点作品详情，确保下屏元数据与图片列表完整
  useEffect(() => {
    if (loading || !dualActive || dualRole === 'auxiliary') return;
    const gid = liveSnapshotGame?.id;
    if (!gid || !backendOnline) return;
    if (detailPrefetchedRef.current === gid) return;
    detailPrefetchedRef.current = gid;
    void loadGameDetail(gid);
  }, [loading, dualActive, dualRole, backendOnline, liveSnapshotGame?.id, loadGameDetail]);

  // 物理双屏主屏向副屏广播状态快照（快速连按方向键时合并 45ms 内的中间帧，避免跨桥 JSON 泛滥）
  const lastSnapshotSendAtRef = useRef<number>(0);
  useEffect(() => {
    if (dualRole !== 'primary') return;
    const now = performance.now();
    const elapsed = now - lastSnapshotSendAtRef.current;
    if (elapsed >= 45) {
      lastSnapshotSendAtRef.current = now;
      busRef.current?.publishSnapshot(liveDualSnapshot);
      return;
    }
    const timer = window.setTimeout(() => {
      lastSnapshotSendAtRef.current = performance.now();
      busRef.current?.publishSnapshot(liveDualSnapshot);
    }, 45 - elapsed);
    return () => window.clearTimeout(timer);
  }, [dualRole, liveDualSnapshot]);

  const searchModalNode = searchOpen ? (
    <div className="modal-backdrop" data-nav-scope="search" onClick={() => setSearchOpen(false)}>
      <div ref={searchModalRef} className="modal-panel" style={{ maxWidth: 620 }} onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <div className="modal-head-kicker">搜索游戏库</div>
            <h3>全局搜索</h3>
          </div>
          <button className="btn-ghost btn-sm" onClick={() => setSearchOpen(false)} aria-label="关闭搜索">
            <Icons.Close size={14} />
            <span>关闭</span>
          </button>
        </div>
        <div className="modal-body">
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <span style={{ position: 'absolute', left: 12, color: 'var(--text-muted)', display: 'inline-flex', pointerEvents: 'none' }}>
              <Icons.Search size={15} />
            </span>
            <input
              ref={searchInputRef}
              autoFocus
              className="input-field"
              style={{ paddingLeft: 36 }}
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="输入游戏名称、开发商或平台..."
            />
          </div>
          {searchBusy && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>检索中...</div>}
          {!searchBusy && searchQ.trim() && searchHits.length === 0 && (
            <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '14px 0', textAlign: 'center' }}>
              未找到匹配的游戏作品
            </div>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 'min(360px, 46dvh)', overflowY: 'auto' }} className="vitrine-scroll">
            {searchHits.map((hit) => (
              <button
                key={hit.id}
                className="release-row"
                style={{ cursor: 'pointer', textAlign: 'left', color: 'var(--text)' }}
                onClick={() => {
                  setSearchOpen(false);
                  if (dualRole === 'auxiliary') {
                    busRef.current?.sendCommand({ type: 'OPEN_GAME_DETAIL', gameId: hit.id, timestamp: Date.now() });
                  } else {
                    openGameDetail(hit.id, route);
                  }
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>{hit.title}</div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {hit.titleEn} {hit.developer ? `· ${hit.developer}` : ''} {hit.year ? `· ${hit.year}` : ''}
                  </div>
                </div>
                <span className="pill-badge">{hit.platformShort}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  ) : null;

  const auxModalHost = dualActive && typeof document !== 'undefined' ? document.getElementById('rpduo-aux-modal-host') : null;
  const renderedSearchModal = searchModalNode
    ? auxModalHost
      ? createPortal(searchModalNode, auxModalHost)
      : searchModalNode
    : null;

  // RP Duo 物理副屏 (?screen=auxiliary) 专用下屏视图
  if (dualRole === 'auxiliary') {
    return (
      <div className="vitrine-shell is-aux-screen">
        <React.Suspense fallback={null}>
          <DualAuxShell
            role="auxiliary"
            snapshot={auxSnapshot || liveDualSnapshot}
            onCommand={(cmd) => busRef.current?.sendCommand(cmd)}
            onOpenSearch={() => setSearchOpen(true)}
            onOpenSettings={() => openSettings('global')}
            onOpenAccount={handleOpenAccountSwitcher}
            onExitDual={exitDualScreen}
          />
        </React.Suspense>
        <VersionModal />
        <GameMenuModal />
        <SettingsModal />
        <ConfirmModal />
        <TaskTray />
        {renderedSearchModal}
        {toastText && (
          <div style={{ position: 'fixed', top: 14, left: '50%', transform: 'translateX(-50%)', zIndex: 130, padding: '7px 16px', borderRadius: 999, background: '#131720', border: '1px solid rgba(255,255,255,0.22)', color: '#f8fafc', fontSize: 12, fontWeight: 600 }}>
            {toastText}
          </div>
        )}
      </div>
    );
  }

  const upperShellJsx = (
    <div className={`vitrine-shell ${dualRole === 'simulated' ? 'is-sim-upper' : ''} ${dualActive ? 'is-dual-upper' : ''}`}>
      {preset === 'ps4' && !showBgVideo ? (
        <PS4WavesBackground staticOnly={Boolean(frontendState.global.handheldPerfMode)} />
      ) : preset !== 'ns' || blurBackdrop ? (
        <>
          <div
            className={`global-backdrop ${blurBackdrop ? 'is-blurred' : ''} ${backdropUrl ? '' : 'is-ambient'}`}
            style={backdropUrl ? { backgroundImage: `url("${backdropUrl}")` } : undefined}
          />
          <BackdropVideo
            videoUrl={showBgVideo ? bgVideoUrl : undefined}
            playNonce={launcherVideoPlayNonce}
            onPauseTail={() => setLauncherVideoStatus('paused_tail')}
            framed={preset === 'artbook'}
          />
          {(backdropUrl || showBgVideo) && (
            <div className={`global-scrim ${showBgVideo ? 'has-video' : ''}`} />
          )}
        </>
      ) : null}

      {/* 双屏模式下顶部导航栏下移至下屏，保留纯净上屏展台 */}
      {!dualActive && (
      <header className="top-nav">
        <div className="nav-left">
          <span className="nav-brand">VITRINE</span>
          <span className="nav-brand-divider" aria-hidden="true" />
          <nav className="nav-tabs-group" role="tablist" aria-label="主导航">
            <button
              type="button"
              role="tab"
              aria-selected={isLauncher && launcherTab === 'games'}
              className={`nav-tab ${isLauncher && launcherTab === 'games' ? 'is-active' : ''}`}
              onClick={() => {
                setRoute('launcher');
                setLauncherTab('games');
              }}
              title={inputModality === 'gamepad' ? '游戏 (L1 切换游戏/应用)' : '游戏 (快捷键 1)'}
            >
              游戏
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!dualActive && isLauncher && launcherTab === 'apps'}
              className={`nav-tab ${!dualActive && isLauncher && launcherTab === 'apps' ? 'is-active' : ''}`}
              onClick={() => {
                if (dualActive) {
                  triggerDualAppsOpen();
                } else {
                  setRoute('launcher');
                  setLauncherTab('apps');
                }
              }}
              title={dualActive ? '在下屏展开应用页 (L1)' : inputModality === 'gamepad' ? '应用 (L1 切换游戏/应用)' : '应用 (快捷键 1)'}
            >
              应用
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isLibrary}
              className={`nav-tab ${isLibrary ? 'is-active' : ''}`}
              onClick={() => setRoute('library-list')}
              title={inputModality === 'gamepad' ? '游戏库 (L2 切换)' : '游戏库 (快捷键 2)'}
            >
              游戏库
            </button>
          </nav>
        </div>

        <div className="nav-right">
          <button
            type="button"
            className="nav-icon-btn"
            onClick={() => setSearchOpen(true)}
            title="全局搜索游戏 (快捷键 /)"
            aria-label="全局搜索游戏"
          >
            <Icons.Search size={17} />
          </button>
          <button
            type="button"
            className="nav-icon-btn"
            onClick={() => openSettings('global')}
            title="系统设置"
            aria-label="系统设置"
          >
            <Icons.Settings size={17} />
          </button>
          <button
            type="button"
            className="nav-avatar-btn"
            onClick={handleOpenAccountSwitcher}
            title={activeProfile ? `${activeProfile.localName || activeProfile.displayName || activeProfile.handle} · 切换用户` : '账户'}
            aria-label={activeProfile ? `当前用户 ${activeProfile.displayName || activeProfile.handle}，点击切换用户` : '打开账户'}
          >
            {activeProfile ? (
              <span style={{ fontSize: 12.5, fontWeight: 800 }}>
                {activeProfile.localAvatar || activeProfile.avatar || [...(activeProfile.localName || activeProfile.displayName || activeProfile.handle || '?')][0]}
              </span>
            ) : (
              <Icons.User size={16} />
            )}
          </button>
        </div>
      </header>
      )}

      <main className="main-viewport">
        {loading ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
            正在扫描本地与 NAS 游戏库...
          </div>
        ) : (
          <React.Suspense fallback={null}>
            {route === 'launcher' && <LauncherView />}
            {route === 'launcher-all' && <LauncherAllView />}
            {(route === 'library-platforms' || route === 'library-list') && <LibraryView />}
            {route === 'game-detail' && <GameDetailView />}
          </React.Suspense>
        )}
      </main>

      <footer className="bottom-legend">
        {isLibrary ? (
          <>
            <span><b>{inputHints.launch}</b> 打开</span>
            <span><b>{inputHints.more}</b> 列表/图标</span>
            <span><b>{inputHints.pageCycle}</b> 平台</span>
            <span><b>{inputHints.back}</b> 返回</span>
          </>
        ) : isDetail ? (
          <>
            <span><b>{inputHints.launch}</b> 启动</span>
            <span><b>{inputHints.menu}</b> 设置</span>
            <span><b>{inputHints.back}</b> 返回</span>
          </>
        ) : (
          <>
            <span><b>{inputHints.launch}</b> 确认</span>
            <span><b>{inputHints.detail}</b> 详情</span>
            <span><b>{inputHints.more}</b> 更多</span>
            <span><b>{inputHints.back}</b> 返回</span>
          </>
        )}
      </footer>

      <VersionModal />
      <GameMenuModal />
      <SettingsModal />
      {layoutEditorOpen && (
        <React.Suspense fallback={null}>
          <LauncherLayoutEditor open={layoutEditorOpen} onClose={() => setLayoutEditorOpen(false)} />
        </React.Suspense>
      )}
      <LaunchOverlay />
      <ConfirmModal />
      <TaskTray />

      {renderedSearchModal}

      {toastText && (
        <div
          style={{
            position: 'fixed',
            top: 72,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 130,
            padding: '8px 18px',
            borderRadius: 999,
            background: '#131720',
            border: '1px solid rgba(255,255,255,0.22)',
            color: '#f8fafc',
            fontSize: 12.5,
            fontWeight: 600,
            boxShadow: '0 12px 32px rgba(0,0,0,0.65)',
          }}
        >
          {toastText}
        </div>
      )}
    </div>
  );

  if (dualRole === 'simulated') {
    return (
      <React.Suspense fallback={null}>
        <RpDuoSimulator onExit={exitDualScreen} />
      </React.Suspense>
    );
  }

  return upperShellJsx;
};

export const App: React.FC = () => (
  <VitrineProvider>
    <VitrineShell />
    <FocusCursorOverlay />
  </VitrineProvider>
);
