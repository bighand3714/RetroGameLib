import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ModelMode } from '@vitrine/core';
import { VitrineProvider, useVitrine } from './store/VitrineContext';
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
    closeVersionModal,
    closeGameMenu,
    closeSettings,
    closeLaunchOverlay,
  } = useVitrine();

  // 双屏状态：支持单屏、F10 虚拟分屏、Android 物理双屏 (?screen=primary / ?screen=auxiliary)
  const [dualRole, setDualRole] = useState<DualScreenRole>(() => detectInitialScreenRole());
  const [dualModelMode, setDualModelMode] = useState<ModelMode>('cart');
  const [manualPage, setManualPage] = useState<number>(1);
  const busRef = useRef<DualScreenBus | null>(null);
  const autoAttachedRef = useRef<boolean>(false);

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

  const stepFocus = useCallback(
    (delta: 1 | -1) => {
      const list = route === 'launcher' ? visibleLauncherGames : games;
      if (list.length === 0) return;
      const now = performance.now();
      if (now - lastNavTickRef.current < 45) return;
      lastNavTickRef.current = now;

      const idx = list.findIndex((g) => g.id === selectedGameId);
      const cur = idx >= 0 ? idx : 0;
      const next = (cur + delta + list.length) % list.length;
      sound.playSelect();
      setSelectedGameId(list[next].id);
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
        if (launchOverlay?.open) return closeLaunchOverlay();
        if (gameMenu) return closeGameMenu();
        if (versionModal) return closeVersionModal();
        if (settingsModal.open) return closeSettings();
        if (dualRole === 'simulated') return setDualRole('single');
        if (route === 'game-detail') return setRoute(detailBackRoute || 'launcher');
        if (route === 'launcher-all') return setRoute('launcher');
        if (route === 'library-list') return setRoute('library-platforms');
        return;
      }

      if (dualRole !== 'single' || launchOverlay?.open || gameMenu || versionModal || settingsModal.open) return;

      if (e.key === 'q' || e.key === 'Q') {
        e.preventDefault();
        setRoute('launcher');
        setLauncherTab(launcherTab === 'games' ? 'apps' : 'games');
        return;
      }

      if (e.key === 'e' || e.key === 'E') {
        e.preventDefault();
        setRoute(route === 'launcher' || route === 'launcher-all' ? 'library-platforms' : 'launcher');
        return;
      }

      if (e.key === 'p' || e.key === 'P' || e.key === '+' || e.key === '=') {
        if (selectedGameId) {
          e.preventDefault();
          openGameMenu(selectedGameId, 'menu');
        }
        return;
      }

      if (e.key === 'i' || e.key === 'I' || e.key === 'y' || e.key === 'Y') {
        if (selectedGameId && route !== 'game-detail') {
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
          launchGame(selectedGameId);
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
    let lastBtns: boolean[] = [];
    let holdDir: -1 | 0 | 1 = 0;
    let holdStartAt = 0;
    let lastRepeatAt = 0;
    let raf = 0;
    const poll = () => {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const pad = pads && pads[0];
      if (pad) {
        const pressed = pad.buttons.map((b) => b.pressed);
        const edge = (idx: number) => pressed[idx] && !lastBtns[idx];
        const axisX = pad.axes?.[0] ?? 0;
        const hatX = pad.axes?.[6] ?? 0;
        const dirRight = pressed[15] || axisX > 0.55 || hatX > 0.55;
        const dirLeft = pressed[14] || axisX < -0.55 || hatX < -0.55;
        const curDir: -1 | 0 | 1 = dirRight && !dirLeft ? 1 : dirLeft && !dirRight ? -1 : 0;

        if (dualRole === 'single' && !launchOverlay?.open && !gameMenu && !versionModal && !settingsModal.open) {
          if (edge(4)) {
            setRoute('launcher');
            setLauncherTab(launcherTab === 'games' ? 'apps' : 'games');
          } else if (edge(5)) {
            setRoute(route === 'launcher' ? 'library-platforms' : 'launcher');
          } else if (edge(9) && selectedGameId) {
            openGameMenu(selectedGameId, 'menu');
          } else if (edge(0) && selectedGameId) {
            launchGame(selectedGameId);
          } else if (edge(3) && selectedGameId) {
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
        lastBtns = pressed;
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
  const activeGame = games.find((g) => g.id === selectedGameId) || launcherGames[0] || games[0];
  const backdropUrl = activeGame
    ? activeGame.media?.fanart ||
      activeGame.media?.screenshot ||
      makeFallbackFanart(activeGame.title, activeGame.platformShort, activeGame.accent)
    : '';

  const isLauncher = route === 'launcher' || route === 'launcher-all';
  const isLibrary = route === 'library-platforms' || route === 'library-list';
  const presetLabel =
    preset === 'ps5-3d' ? 'PS5 × 无框 3D' : preset === 'ns' ? 'Switch Horizon' : preset === 'ps5' ? 'PS5 Home' : 'PS4 Flow';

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
      {preset === 'ps4' ? (
        <PS4WavesBackground />
      ) : preset !== 'ns' ? (
        <>
          <div className="global-backdrop" style={backdropUrl ? { backgroundImage: `url("${backdropUrl}")` } : undefined} />
          <div className="global-scrim" />
        </>
      ) : null}

      <header className="top-nav">
        <div className="nav-left">
          <span className="nav-brand">VITRINE</span>
          <button
            className={`nav-tab ${isLauncher && launcherTab === 'games' ? 'is-active' : ''}`}
            onClick={() => {
              setRoute('launcher');
              setLauncherTab('games');
            }}
          >
            游戏
          </button>
          <button
            className={`nav-tab ${isLauncher && launcherTab === 'apps' ? 'is-active' : ''}`}
            onClick={() => {
              setRoute('launcher');
              setLauncherTab('apps');
            }}
          >
            应用 <span className="key-cap">L1</span>
          </button>
          <button
            className={`nav-tab ${isLibrary ? 'is-active' : ''}`}
            onClick={() => setRoute('library-platforms')}
          >
            游戏库 <span className="key-cap">R1</span>
          </button>
        </div>

        <div className="nav-right">
          <button
            className="nav-pill-btn"
            onClick={enterDualScreen}
            title="开启安卓双屏 / RP Duo 模式 (快捷键 F10)"
          >
            📱 双屏 <span className="key-cap">F10</span>
          </button>
          <button className="nav-pill-btn" onClick={() => openSettings('global')} title="点击切换界面方案预设">
            🎨 {presetLabel}
          </button>
          <button
            className="nav-pill-btn"
            onClick={() => openSettings('libraries')}
            title={backendOnline ? '已连接本地/NAS 服务' : '离线预览模式'}
          >
            {backendOnline ? '🗄️ 服务在线' : '○ 离线预览'}
          </button>
          <button className="nav-pill-btn" onClick={() => openSettings('global')}>
            ⚙ 设置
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
        <span><b>L1 / Q</b> 游戏 ↔ 应用</span>
        <span><b>R1 / E</b> 启动页 ↔ 游戏库</span>
        <span><b>A / Enter</b> 启动</span>
        <span><b>Y / I</b> 详情页</span>
        <span><b>+ / P</b> 独立设置与移除</span>
        <span><b>F10</b> 双屏模式</span>
      </footer>

      <VersionModal />
      <GameMenuModal />
      <SettingsModal />
      <LaunchOverlay />
      <TaskTray />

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
