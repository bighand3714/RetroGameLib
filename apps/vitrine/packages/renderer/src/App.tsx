import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ModelMode } from '@vitrine/core';
import { LAUNCHER_ALL_ID, VitrineProvider, useVitrine } from './store/VitrineContext';
import { vitrineClient } from './api/vitrineClient';
import { LauncherView } from './components/LauncherView';
import { LauncherAllView } from './components/LauncherAllView';
import { LibraryView } from './components/LibraryView';
import { GameDetailView } from './components/GameDetailView';
import { GameMenuModal } from './components/GameMenuModal';
import { SettingsModal } from './components/SettingsModal';
import { LaunchOverlay, TaskTray, VersionModal } from './components/VersionAndLaunchModals';
import { DualScreenView } from './components/DualScreenView';
import { makeFallbackFanart } from './utils/coverArt';
import { sound } from './utils/audioEngine';
import { INPUT_HINTS, useInputModality, useInputModalityDetector } from './utils/inputModality';
import {
  DualScreenBus,
  DualScreenRole,
  detectInitialScreenRole,
  hasAndroidSecondaryDisplay,
} from './utils/dualScreenBridge';
import './styles/tactile.css';

const PS4WavesBackground: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let t = 0;
    let raf = 0;
    const resize = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    };
    window.addEventListener('resize', resize);
    resize();

    const draw = () => {
      t += 0.008;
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
      raf = requestAnimationFrame(draw);
    };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return <canvas id="ps4-waves-canvas" ref={canvasRef} />;
};

interface BackdropVideoProps {
  videoUrl?: string;
  playNonce: number;
  onPauseTail: () => void;
}

const BackdropVideo: React.FC<BackdropVideoProps> = ({ videoUrl, playNonce, onPauseTail }) => {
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
      </div>
    </div>
  );
};

const VitrineShell: React.FC = () => {
  const {
    loading,
    backendOnline,
    toastText,
    showToast,
    route,
    setRoute,
    launcherTab,
    setLauncherTab,
    launcherGames,
    games,
    frontendState,
    selectedGameId,
    setSelectedGameId,
    detailBackRoute,
    openGameDetail,
    openGameMenu,
    openSettings,
    launchGame,
    getEffectiveConfig,
    versionModal,
    gameMenu,
    settingsModal,
    launchOverlay,
    launcherVideoStatus,
    setLauncherVideoStatus,
    launcherVideoPlayNonce,
    closeVersionModal,
    closeGameMenu,
    closeSettings,
    closeLaunchOverlay,
  } = useVitrine();

  // 按键提示随最近使用的输入设备在键盘（Q / E / Enter…）与手柄（L1 / L2 / A…）之间自动切换
  const inputModality = useInputModality();
  const inputHints = INPUT_HINTS[inputModality];
  useInputModalityDetector();

  // 双屏状态：支持单屏、F10 虚拟分屏、Android 物理双屏 (?screen=primary / ?screen=auxiliary)
  const [dualRole, setDualRole] = useState<DualScreenRole>(() => detectInitialScreenRole());
  const [dualModelMode, setDualModelMode] = useState<ModelMode>('cart');
  const [manualPage, setManualPage] = useState<number>(1);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQ, setSearchQ] = useState('');
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchHits, setSearchHits] = useState<
    Array<{ id: string; title: string; titleEn: string; platformShort: string; year?: number; developer?: string }>
  >([]);
  const busRef = useRef<DualScreenBus | null>(null);
  const autoAttachedRef = useRef<boolean>(false);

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
    const bus = new DualScreenBus(dualRole !== 'single');
    busRef.current = bus;
    const unsub = bus.subscribe((payload) => {
      if (payload.selectedGameId) setSelectedGameId(payload.selectedGameId);
      if (payload.modelMode) setDualModelMode(payload.modelMode);
      if (typeof payload.manualPage === 'number') setManualPage(payload.manualPage);
      if (payload.lastEvent?.type === 'LAUNCH_GAME' && payload.lastEvent.gameId && dualRole === 'primary') {
        launchGame(payload.lastEvent.gameId, payload.lastEvent.releaseId);
      }
    });
    return () => {
      unsub();
      bus.dispose();
    };
  }, [dualRole, setSelectedGameId, launchGame]);

  // 仅在首次启动检测到 Android 物理副屏时自动进入双屏（退出后不再强行重新拉回）
  useEffect(() => {
    if (autoAttachedRef.current) return;
    autoAttachedRef.current = true;
    if (dualRole === 'single' && hasAndroidSecondaryDisplay()) {
      const auxUrl = `${window.location.origin}${window.location.pathname}?screen=auxiliary`;
      const ok = window.VitrineAndroidBridge?.openAuxiliaryPresentation?.(auxUrl);
      if (ok) setDualRole('primary');
    }
  }, [dualRole]);

  const enterDualScreen = useCallback(() => {
    autoAttachedRef.current = true;
    if (hasAndroidSecondaryDisplay() && window.VitrineAndroidBridge?.openAuxiliaryPresentation) {
      const auxUrl = `${window.location.origin}${window.location.pathname}?screen=auxiliary`;
      const ok = window.VitrineAndroidBridge.openAuxiliaryPresentation(auxUrl);
      if (ok) {
        setDualRole('primary');
        return;
      }
    }
    setDualRole('simulated');
  }, []);

  const exitDualScreen = useCallback(() => {
    autoAttachedRef.current = true;
    window.VitrineAndroidBridge?.closeAuxiliaryPresentation?.();
    setDualRole('single');
    try {
      if (window.location.search.includes('screen=')) {
        window.history.replaceState(null, '', window.location.pathname);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const onEnterDual = () => enterDualScreen();
    window.addEventListener('vitrine:enter-dual-screen', onEnterDual);
    return () => window.removeEventListener('vitrine:enter-dual-screen', onEnterDual);
  }, [enterDualScreen]);

  const handleDualSelectGame = useCallback(
    (gid: string) => {
      setSelectedGameId(gid);
      const target = games.find((g) => g.id === gid);
      const nextMode = target ? getEffectiveConfig(target).modelMode : dualModelMode;
      setDualModelMode(nextMode);
      setManualPage(1);
      busRef.current?.publish({
        selectedGameId: gid,
        modelMode: nextMode,
        manualPage: 1,
        lastEvent: { type: 'SYNC_FOCUS_WORK', gameId: gid, timestamp: Date.now() },
      });
    },
    [dualModelMode, games, getEffectiveConfig, setSelectedGameId]
  );

  const handleDualToggleModel = useCallback(() => {
    const next: ModelMode =
      dualModelMode === 'box' ? 'cart' : dualModelMode === 'cart' ? 'vc' : 'box';
    setDualModelMode(next);
    busRef.current?.publish({
      modelMode: next,
      lastEvent: { type: 'TOGGLE_MODEL', timestamp: Date.now() },
    });
  }, [dualModelMode]);

  const handleDualManualPage = useCallback((page: number) => {
    setManualPage(page);
    busRef.current?.publish({
      manualPage: page,
      lastEvent: { type: 'PAGE_MANUAL', timestamp: Date.now() },
    });
  }, []);

  const handleDualLaunch = useCallback(
    (gid: string, rid?: string) => {
      if (dualRole === 'auxiliary') {
        busRef.current?.publish({
          selectedGameId: gid,
          lastEvent: { type: 'LAUNCH_GAME', gameId: gid, releaseId: rid, timestamp: Date.now() },
        });
      }
      launchGame(gid, rid);
    },
    [dualRole, launchGame]
  );

  const handleOpenExternalAux = useCallback(() => {
    const auxUrl = `${window.location.origin}${window.location.pathname}?screen=auxiliary`;
    if (window.VitrineAndroidBridge?.openAuxiliaryPresentation) {
      const opened = window.VitrineAndroidBridge.openAuxiliaryPresentation(auxUrl);
      if (opened) {
        setDualRole('primary');
        showToast('已在 Android 物理副屏开启下屏控制台');
        return;
      }
    }
    window.open(auxUrl, 'vitrine-aux-screen', 'width=820,height=620');
    setDualRole('primary');
    showToast('已打开独立副屏窗口，主屏切换为纯净 3D 上屏');
  }, [showToast]);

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

  // 键盘映射（含 F10 双屏切换）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;

      if (e.key === 'F10') {
        e.preventDefault();
        if (dualRole === 'auxiliary') return;
        if (dualRole === 'single') {
          enterDualScreen();
        } else {
          exitDualScreen();
        }
        return;
      }

      if (e.key === 'Escape' || e.key === 'Backspace') {
        if (searchOpen) return setSearchOpen(false);
        if (launchOverlay?.open) return closeLaunchOverlay();
        if (gameMenu) return closeGameMenu();
        if (versionModal) return closeVersionModal();
        if (settingsModal.open) return closeSettings();
        if (dualRole === 'simulated') return setDualRole('single');
        if (route === 'game-detail') return setRoute(detailBackRoute || 'launcher');
        if (route === 'launcher-all') return setRoute('launcher');
        if (route === 'library-list' || route === 'library-platforms') return setRoute('launcher');
        return;
      }

      if (e.key === '/' && !launchOverlay?.open && !gameMenu && !versionModal && !settingsModal.open) {
        e.preventDefault();
        setSearchOpen(true);
        return;
      }

      if (dualRole !== 'single' || searchOpen || launchOverlay?.open || gameMenu || versionModal || settingsModal.open) return;

      if (!e.repeat && e.key === '1') {
        e.preventDefault();
        // 启动页内切换游戏 / 应用；从游戏库或详情页按下时只返回启动页并保留当前页签
        if (route === 'launcher') {
          setLauncherTab(launcherTab === 'games' ? 'apps' : 'games');
        } else {
          setRoute('launcher');
        }
        return;
      }

      if (!e.repeat && e.key === '2') {
        e.preventDefault();
        setRoute(route === 'launcher' || route === 'launcher-all' ? 'library-list' : 'launcher');
        return;
      }

      if (e.key === 'p' || e.key === 'P' || e.key === '+' || e.key === '=') {
        if (selectedGameId && selectedGameId !== LAUNCHER_ALL_ID) {
          e.preventDefault();
          openGameMenu(selectedGameId, 'menu');
        }
        return;
      }

      if (e.key === 'i' || e.key === 'I' || e.key === 'y' || e.key === 'Y') {
        if (selectedGameId && selectedGameId !== LAUNCHER_ALL_ID && route !== 'game-detail') {
          e.preventDefault();
          openGameDetail(selectedGameId);
        }
        return;
      }

      if (route === 'launcher' && launcherTab === 'games' && visibleLauncherGames.length > 0) {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          stepFocus(e.key === 'ArrowRight' ? 1 : -1);
          return;
        }
        if (e.key === 'Enter' && selectedGameId) {
          e.preventDefault();
          if (selectedGameId === LAUNCHER_ALL_ID) {
            setRoute('launcher-all');
          } else {
            launchGame(selectedGameId);
          }
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    dualRole,
    route,
    launcherTab,
    visibleLauncherGames,
    selectedGameId,
    detailBackRoute,
    searchOpen,
    launchOverlay,
    gameMenu,
    versionModal,
    settingsModal.open,
    setRoute,
    setLauncherTab,
    stepFocus,
    openGameMenu,
    openGameDetail,
    launchGame,
    closeLaunchOverlay,
    closeGameMenu,
    closeVersionModal,
    closeSettings,
    enterDualScreen,
    exitDualScreen,
  ]);

  // Gamepad API 轮询（支持十字键 + 左摇杆 + 长按连发加速，对齐 PS5/PS4 横向丝滑移动）
  useEffect(() => {
    let holdDir: -1 | 0 | 1 = 0;
    let holdStartAt = 0;
    let lastRepeatAt = 0;
    let raf = 0;
    const poll = () => {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const pad = pads && pads[0];
      if (pad) {
        const pressed = pad.buttons.map((b) => b.pressed);
        const lastBtns = gamepadButtonsRef.current;
        const edge = (idx: number) => pressed[idx] && !lastBtns[idx];
        const axisX = pad.axes?.[0] ?? 0;
        const hatX = pad.axes?.[6] ?? 0;
        const dirRight = pressed[15] || axisX > 0.55 || hatX > 0.55;
        const dirLeft = pressed[14] || axisX < -0.55 || hatX < -0.55;
        const curDir: -1 | 0 | 1 = dirRight && !dirLeft ? 1 : dirLeft && !dirRight ? -1 : 0;

        if (dualRole === 'single' && !launchOverlay?.open && !gameMenu && !versionModal && !settingsModal.open) {
          if (edge(4)) {
            // 在启动页内切换游戏 / 应用；从游戏库或详情页返回时保留当前页签
            if (route === 'launcher') {
              setLauncherTab(launcherTab === 'games' ? 'apps' : 'games');
            } else {
              setRoute('launcher');
            }
          } else if (edge(6)) {
            setRoute(route === 'launcher' || route === 'launcher-all' ? 'library-list' : 'launcher');
          } else if (edge(9) && selectedGameId && selectedGameId !== LAUNCHER_ALL_ID) {
            openGameMenu(selectedGameId, 'menu');
          } else if (edge(0) && selectedGameId) {
            if (selectedGameId === LAUNCHER_ALL_ID) {
              setRoute('launcher-all');
            } else {
              launchGame(selectedGameId);
            }
          } else if (edge(3) && selectedGameId && selectedGameId !== LAUNCHER_ALL_ID) {
            openGameDetail(selectedGameId);
          } else if (curDir !== 0) {
            const now = performance.now();
            if (curDir !== holdDir) {
              holdDir = curDir;
              holdStartAt = now;
              lastRepeatAt = now;
              stepFocus(curDir);
            } else if (now - holdStartAt >= 210 && now - lastRepeatAt >= 85) {
              lastRepeatAt = now;
              stepFocus(curDir);
            }
          } else {
            holdDir = 0;
          }
        } else {
          holdDir = 0;
          if (edge(1)) {
            closeLaunchOverlay();
            closeGameMenu();
            closeVersionModal();
            closeSettings();
          }
        }
        gamepadButtonsRef.current = pressed;
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(raf);
  }, [
    dualRole,
    route,
    launcherTab,
    selectedGameId,
    launchOverlay,
    gameMenu,
    versionModal,
    settingsModal.open,
    setRoute,
    setLauncherTab,
    stepFocus,
    openGameMenu,
    launchGame,
    openGameDetail,
    closeLaunchOverlay,
    closeGameMenu,
    closeVersionModal,
    closeSettings,
    enterDualScreen,
    exitDualScreen,
  ]);

  const preset = frontendState.theme || 'ps5-3d';
  const effectiveSelectedId =
    selectedGameId === LAUNCHER_ALL_ID ? lastRealGameIdRef.current : selectedGameId;
  const activeGame = games.find((g) => g.id === effectiveSelectedId) || launcherGames[0] || games[0];
  const isLibrary = route === 'library-platforms' || route === 'library-list';
  const isDetail = route === 'game-detail';
  const isLauncher = route === 'launcher' || route === 'launcher-all';
  const isLauncherGames = route === 'launcher' && launcherTab === 'games';
  const isAppsPage = route === 'launcher' && launcherTab === 'apps';
  // 启动页背景只能由启动队列内当前聚焦的游戏驱动：
  // 启动队列为空（或处于应用页）时不再借用游戏库的选中项 / games[0]，避免残留上一次的封面
  const launcherFocusedGame = isLauncherGames
    ? visibleLauncherGames.find((g) => g.id === effectiveSelectedId) || visibleLauncherGames[0]
    : undefined;
  const backdropGame = isLauncherGames
    ? launcherFocusedGame
    : isAppsPage
      ? undefined
      : route === 'launcher-all'
        ? launcherGames.find((g) => g.id === effectiveSelectedId) || launcherGames[0]
        : activeGame;
  const bgVideoUrl =
    isLauncherGames && selectedGameId !== LAUNCHER_ALL_ID ? launcherFocusedGame?.media?.video : undefined;
  const showBgVideo = Boolean(
    bgVideoUrl && (launcherVideoStatus === 'playing' || launcherVideoStatus === 'paused_tail')
  );
  const blurBackdrop = isLibrary || isDetail || showBgVideo;
  const backdropUrl = backdropGame
    ? backdropGame.media?.fanart ||
      backdropGame.media?.screenshot ||
      backdropGame.media?.miximage ||
      makeFallbackFanart(backdropGame.title, backdropGame.platformShort, backdropGame.accent)
    : '';

  // 如果是双屏模式（simulated / primary / auxiliary），直接呈现双屏职责视图
  if (dualRole !== 'single' && activeGame) {
    return (
      <div className="vitrine-shell">
        <DualScreenView
          mode={dualRole}
          game={activeGame}
          modelMode={dualModelMode}
          manualPage={manualPage}
          onSelectGame={handleDualSelectGame}
          onToggleModelMode={handleDualToggleModel}
          onChangeManualPage={handleDualManualPage}
          onTriggerLaunch={handleDualLaunch}
          onExitDual={exitDualScreen}
          onOpenExternalAux={handleOpenExternalAux}
        />
        <VersionModal />
        <GameMenuModal />
        <SettingsModal />
        <LaunchOverlay />
        <TaskTray />
        {toastText && (
          <div style={{ position: 'fixed', top: 18, left: '50%', transform: 'translateX(-50%)', zIndex: 130, padding: '8px 18px', borderRadius: 999, background: '#0f172a', border: '1px solid var(--accent)', color: '#fff', fontSize: 13, fontWeight: 600 }}>
            {toastText}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="vitrine-shell">
      {preset === 'ps4' && !showBgVideo ? (
        <PS4WavesBackground />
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
          />
          {(backdropUrl || showBgVideo) && (
            <div className={`global-scrim ${showBgVideo ? 'has-video' : ''}`} />
          )}
        </>
      ) : null}

      <header className="top-nav">
        <div className="nav-left">
          <span className="nav-brand">VITRINE</span>
          <div className="nav-mode-group">
            <div
              className={`nav-mode-switch ${launcherTab === 'apps' ? 'is-apps' : 'is-games'} ${
                isLauncher ? '' : 'is-inactive'
              }`}
              role="tablist"
              aria-label="主视图模式切换"
            >
              <span className="nav-mode-thumb" aria-hidden="true" />
              <button
                type="button"
                role="tab"
                aria-selected={isLauncher && launcherTab === 'games'}
                className={`nav-mode-option ${isLauncher && launcherTab === 'games' ? 'is-active' : ''}`}
                onClick={() => {
                  setRoute('launcher');
                  setLauncherTab('games');
                }}
              >
                游戏
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={isLauncher && launcherTab === 'apps'}
                className={`nav-mode-option ${isLauncher && launcherTab === 'apps' ? 'is-active' : ''}`}
                onClick={() => {
                  setRoute('launcher');
                  setLauncherTab('apps');
                }}
              >
                应用
              </button>
            </div>
            <span
              className="nav-key-hints"
              title={
                inputModality === 'gamepad'
                  ? '手柄 L1：切换游戏 / 应用'
                  : '键盘 1：切换游戏 / 应用'
              }
            >
              <span className="key-cap nav-mode-key">{inputHints.switchLauncherTab}</span>
            </span>
          </div>
          <button
            className={`nav-tab ${isLibrary ? 'is-active' : ''}`}
            onClick={() => setRoute('library-list')}
          >
            游戏库{' '}
            <span
              className="key-cap"
              title={
                inputModality === 'gamepad'
                  ? '手柄 L2：启动页 ↔ 游戏库'
                  : '键盘 2：启动页 ↔ 游戏库'
              }
            >
              {inputHints.toggleLibrary}
            </span>
          </button>
        </div>

        <div className="nav-right">
          <button
            className="nav-pill-btn"
            onClick={() => setSearchOpen(true)}
            title="全局搜索游戏 (快捷键 /)"
          >
            🔍 搜索
          </button>
          <button
            className="nav-pill-btn"
            onClick={() => openSettings('global')}
            title="打开设置、主题方案、双屏与服务管理"
          >
            ⚙ 设置
          </button>
          <button
            type="button"
            className="nav-avatar-btn"
            onClick={() => showToast('账户功能待实现（后续支持本地/NAS 个人存档与收藏同步）')}
            title="账户中心（待实现）"
            aria-label="账户头像（待实现）"
          >
            <svg
              viewBox="0 0 24 24"
              width="18"
              height="18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
              <circle cx="12" cy="7" r="4" />
            </svg>
          </button>
        </div>
      </header>

      <main className="main-viewport">
        {loading ? (
          <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-muted)' }}>
            正在扫描本地与 NAS 游戏库...
          </div>
        ) : (
          <>
            {route === 'launcher' && <LauncherView />}
            {route === 'launcher-all' && <LauncherAllView />}
            {(route === 'library-platforms' || route === 'library-list') && <LibraryView />}
            {route === 'game-detail' && <GameDetailView />}
          </>
        )}
      </main>

      <footer className="bottom-legend">
        <span><b>{inputHints.switchLauncherTab}</b> 游戏 ↔ 应用</span>
        <span><b>{inputHints.toggleLibrary}</b> 启动页 ↔ 游戏库</span>
        <span><b>{inputHints.launch}</b> 启动</span>
        <span><b>{inputHints.detail}</b> 详情页</span>
        <span><b>{inputHints.menu}</b> 独立设置与移除</span>
        {inputHints.dualScreen && <span><b>{inputHints.dualScreen}</b> 双屏模式</span>}
      </footer>

      <VersionModal />
      <GameMenuModal />
      <SettingsModal />
      <LaunchOverlay />
      <TaskTray />

      {searchOpen && (
        <div className="modal-backdrop" onClick={() => setSearchOpen(false)}>
          <div className="modal-panel" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <div>
                <div style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 700 }}>
                  GLOBAL SEARCH · {backendOnline ? '服务端 /api/v2/search' : '离线目录检索'}
                </div>
                <h3>全局搜索游戏</h3>
              </div>
              <button className="btn-ghost btn-sm" onClick={() => setSearchOpen(false)}>
                关闭 (Esc)
              </button>
            </div>
            <div className="modal-body">
              <input
                autoFocus
                className="input-field"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="输入中文名、英文名、开发商或平台..."
              />
              {searchBusy && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>检索中...</div>}
              {!searchBusy && searchQ.trim() && searchHits.length === 0 && (
                <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: '12px 0' }}>
                  未找到匹配作品（服务端 FTS5 索引待实现，当前为子串匹配）。
                </div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 360, overflowY: 'auto' }}>
                {searchHits.map((hit) => (
                  <button
                    key={hit.id}
                    className="release-row"
                    style={{ cursor: 'pointer', textAlign: 'left', color: 'var(--text)' }}
                    onClick={() => {
                      setSearchOpen(false);
                      openGameDetail(hit.id, route);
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
      )}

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
            background: '#0f172a',
            border: '1px solid var(--accent)',
            color: '#fff',
            fontSize: 13,
            fontWeight: 600,
            boxShadow: '0 10px 30px rgba(0,0,0,0.5)',
          }}
        >
          {toastText}
        </div>
      )}
    </div>
  );
};

export const App: React.FC = () => (
  <VitrineProvider>
    <VitrineShell />
  </VitrineProvider>
);
