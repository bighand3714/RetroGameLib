import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LibraryGameItem, ModelMode } from '@vitrine/core';
import { useAuth } from '../store/authContext';
import { useVitrine } from '../store/VitrineContext';
import { getImageVariantUrl } from '../api/vitrineClient';
import { makeFallbackCover, makeFallbackScreenshot } from '../utils/coverArt';
import type { DualScreenCommand, DualScreenStateSnapshot } from '../utils/dualScreenBridge';
import { useHorizontalDragScroll } from '../utils/horizontalDragScroll';
import { AppsPanel } from './AppsPanel';
import { HeroLaunchVersionButton } from './HeroLaunchVersionButton';
import { HorizontalCardDeck, type HorizontalCardDeckHandle } from './HorizontalCardDeck';
import { Icons } from './Icons';
import { LAUNCHER_AUX_CARD_LABELS, LauncherInlineDetail } from './LauncherInlineDetail';
import { SyncBadge } from './SyncBadge';
import { RETRO_WASM_CORES } from '../utils/retroWasmCores';
import vitrineLogoUrl from '../assets/vitrine-logo.png';

// 3D 与 PDF 是下屏的两项重型能力，只在用户真正切换到 3D / 打开说明书时才加载。
const Showcase3D = React.lazy(() =>
  import('./Showcase3D').then((m) => ({ default: m.Showcase3D }))
);
const ManualModal = React.lazy(() =>
  import('./ManualModal').then((m) => ({ default: m.ManualModal }))
);

interface DualAuxShellProps {
  role: 'simulated' | 'auxiliary';
  snapshot: DualScreenStateSnapshot;
  onCommand: (cmd: DualScreenCommand) => void;
  onOpenSearch?: () => void;
  onOpenSettings?: () => void;
  onOpenAccount?: () => void;
  onExitDual?: () => void;
}

const LIBRARY_AUX_CARD_LABELS = ['作品档案', '演示视频', '目录速选'];

const LibraryAuxVideoStage: React.FC<{ game: LibraryGameItem; onRequestPauseUpper?: () => void }> = ({
  game,
  onRequestPauseUpper,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const pausedByTailRef = useRef(false);
  const [pausedTail, setPausedTail] = useState(false);
  const [scanlines, setScanlines] = useState(true);
  const [muted, setMuted] = useState(true);
  const [playNonce, setPlayNonce] = useState(0);

  const videoUrl = game.media?.video;
  const fallbackImg =
    game.media?.screenshot ||
    game.media?.miximage ||
    game.media?.fanart ||
    makeFallbackScreenshot(game.title, game.platformShort, game.accent);

  useEffect(() => {
    pausedByTailRef.current = false;
    setPausedTail(false);
    setPlayNonce((n) => n + 1);
  }, [game.id, videoUrl]);

  const handleReplay = () => {
    pausedByTailRef.current = false;
    setPausedTail(false);
    onRequestPauseUpper?.();
    if (videoRef.current) {
      videoRef.current.currentTime = 0;
      void videoRef.current.play().catch(() => {});
    } else {
      setPlayNonce((n) => n + 1);
    }
  };

  if (!videoUrl) {
    return (
      <div className="ds-lib-video-empty">
        <img className="ds-lib-video-fallback" src={fallbackImg} alt={game.title} draggable={false} />
        <div className="ds-lib-video-empty-overlay">
          <Icons.Film size={22} />
          <strong>该作品暂无实机演示视频</strong>
          <span>当前展示游戏实机画面 / 封面图</span>
        </div>
      </div>
    );
  }

  const volume = muted ? 0 : 0.6;

  return (
    <div className="ds-lib-video-stage">
      <video
        ref={videoRef}
        key={`${videoUrl}-${playNonce}`}
        className="ds-lib-video-el"
        src={videoUrl}
        autoPlay
        muted={muted}
        playsInline
        preload="auto"
        onLoadedData={(e) => {
          e.currentTarget.volume = volume;
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (
            !pausedByTailRef.current &&
            Number.isFinite(v.duration) &&
            v.duration > 4 &&
            v.currentTime >= v.duration - 3
          ) {
            pausedByTailRef.current = true;
            v.pause();
            setPausedTail(true);
          }
        }}
        onEnded={() => {
          pausedByTailRef.current = true;
          setPausedTail(true);
        }}
      />
      {scanlines && <div className="backdrop-video-scanlines" />}
      <div className="ds-lib-video-bar">
        <span style={{ fontSize: 11.5, color: 'rgba(248,250,252,0.78)', fontWeight: 600 }}>
          {pausedTail ? '已暂停在片尾前 3 秒' : '实机演示播放中'}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button
            type="button"
            className={`btn-ghost btn-sm ${!muted ? 'is-active' : ''}`}
            onClick={() => {
              const nextMuted = !muted;
              setMuted(nextMuted);
              if (!nextMuted) onRequestPauseUpper?.();
              if (videoRef.current) {
                videoRef.current.muted = nextMuted;
                videoRef.current.volume = nextMuted ? 0 : 0.6;
              }
            }}
          >
            {muted ? '静音' : '声音'}
          </button>
          <button
            type="button"
            className={`btn-ghost btn-sm ${scanlines ? 'is-active' : ''}`}
            onClick={() => setScanlines((s) => !s)}
          >
            扫描线 {scanlines ? '开' : '关'}
          </button>
          <button type="button" className="btn-secondary btn-sm" onClick={handleReplay}>
            <Icons.Refresh size={12} />
            <span>重播</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export const DualAuxShell: React.FC<DualAuxShellProps> = ({
  role,
  snapshot,
  onCommand,
  onOpenSearch,
  onOpenSettings,
  onOpenAccount,
  onExitDual,
}) => {
  const { activeProfile } = useAuth();
  const {
    frontendState,
    games,
    platforms: ctxPlatforms,
    getGameConfig,
    getEffectiveConfig,
    getMergedGameDisplay,
  } = useVitrine();
  const [launcherCardIdx, setLauncherCardIdx] = useState(0);
  const [libCardIdx, setLibCardIdx] = useState(0);
  const [manualOpen, setManualOpen] = useState(false);
  const [libVisualMode, setLibVisualMode] = useState<'cover' | 'miximage' | '3d'>('miximage');
  const [localModelOverride, setLocalModelOverride] = useState<ModelMode | null>(null);
  const [platformDropdownOpen, setPlatformDropdownOpen] = useState(false);
  const [libSearchOpen, setLibSearchOpen] = useState(false);
  const [quickInitial, setQuickInitial] = useState<string>('ALL');

  const launcherDeckRef = useRef<HorizontalCardDeckHandle>(null);
  const libDeckRef = useRef<HorizontalCardDeckHandle>(null);
  const dropdownWrapRef = useRef<HTMLDivElement>(null);
  const platStripRef = useRef<HTMLDivElement>(null);
  const libSearchInputRef = useRef<HTMLInputElement>(null);
  const { dragScrollProps: platStripDragProps } = useHorizontalDragScroll<HTMLDivElement>();

  const focusedGameRaw = useMemo(() => {
    if (snapshot.focusedGame) return snapshot.focusedGame;
    return games.find((g) => g.id === snapshot.selectedGameId) || games[0];
  }, [snapshot.focusedGame, snapshot.selectedGameId, games]);

  const focusedGame = useMemo(
    () => (focusedGameRaw ? getMergedGameDisplay(focusedGameRaw) : undefined),
    [focusedGameRaw, getMergedGameDisplay]
  );

  const gameCfg = snapshot.focusedGameConfig || (focusedGame ? getGameConfig(focusedGame.id) : {});
  const eff = focusedGame ? getEffectiveConfig(focusedGame) : null;
  const modelMode = localModelOverride || eff?.modelMode || 'box';
  const appsList = snapshot.apps || frontendState.apps;

  const isLibraryRoute = snapshot.route === 'library-list' || snapshot.route === 'library-platforms';
  const isAppsRoute = snapshot.route === 'launcher' && snapshot.launcherTab === 'apps';
  const isLauncherGamesRoute = !isLibraryRoute && !isAppsRoute;

  const platformsList = snapshot.platforms && snapshot.platforms.length > 0 ? snapshot.platforms : ctxPlatforms;
  const showEmptyPlatforms = Boolean(snapshot.showEmptyPlatforms);
  const visiblePlatforms = useMemo(
    () => (showEmptyPlatforms ? platformsList : platformsList.filter((p) => p.count > 0)),
    [platformsList, showEmptyPlatforms]
  );
  const activePlatformId = snapshot.selectedPlatformId || visiblePlatforms[0]?.id || platformsList[0]?.id || '';
  const currentPlatform = useMemo(
    () => platformsList.find((p) => p.id === activePlatformId) || visiblePlatforms[0] || platformsList[0],
    [platformsList, visiblePlatforms, activePlatformId]
  );

  const bindFilter = snapshot.libraryBindFilter || 'all';
  const libSearchQuery = snapshot.librarySearchQuery || '';
  const libViewMode = snapshot.libraryViewMode || 'grid';
  const boundStatsByPlatform = snapshot.boundStatsByPlatform || {};

  const libraryQuickGames = useMemo(() => {
    if (Array.isArray(snapshot.libraryGames) && snapshot.libraryGames.length > 0) {
      return snapshot.libraryGames;
    }
    const q = libSearchQuery.trim().toLowerCase();
    return games
      .filter((g) => {
        if (g.platformId !== activePlatformId) return false;
        if (bindFilter === 'bound' && !g.scraped) return false;
        if (bindFilter === 'unbound' && g.scraped) return false;
        if (q) {
          return `${g.title} ${g.titleEn} ${g.developer} ${g.publisher}`.toLowerCase().includes(q);
        }
        return true;
      })
      .map((g) => ({
        id: g.id,
        title: g.title,
        titleEn: g.titleEn,
        platformShort: g.platformShort,
        pinyinInitial: g.pinyinInitial,
        year: g.year,
        scraped: g.scraped,
        hasLocal: g.hasLocal,
      }));
  }, [snapshot.libraryGames, games, activePlatformId, bindFilter, libSearchQuery]);

  const quickInitials = useMemo(() => {
    const set = new Set<string>();
    libraryQuickGames.forEach((g) => {
      const ch = (g.pinyinInitial || g.titleEn?.[0] || g.title?.[0] || '#').toUpperCase();
      set.add(/[A-Z]/.test(ch) ? ch : '#');
    });
    return ['ALL', ...Array.from(set).sort((a, b) => (a === '#' ? 1 : b === '#' ? -1 : a.localeCompare(b)))];
  }, [libraryQuickGames]);

  const filteredQuickGames = useMemo(() => {
    if (quickInitial === 'ALL') return libraryQuickGames;
    return libraryQuickGames.filter((g) => {
      const ch = (g.pinyinInitial || g.titleEn?.[0] || g.title?.[0] || '#').toUpperCase();
      const norm = /[A-Z]/.test(ch) ? ch : '#';
      return norm === quickInitial;
    });
  }, [libraryQuickGames, quickInitial]);

  useEffect(() => {
    setQuickInitial('ALL');
  }, [activePlatformId, bindFilter, libSearchQuery]);

  useEffect(() => {
    setLocalModelOverride(null);
    if (focusedGame) {
      setLibVisualMode(focusedGame.media?.miximage ? 'miximage' : 'cover');
    }
  }, [focusedGame?.id, focusedGame?.media?.miximage]);

  useEffect(() => {
    if (!isLibraryRoute) {
      setPlatformDropdownOpen(false);
      setLibSearchOpen(false);
    }
  }, [isLibraryRoute]);

  useEffect(() => {
    const strip = platStripRef.current;
    if (!strip || !activePlatformId || !isLibraryRoute) return;
    const activeEl = strip.querySelector<HTMLElement>(`[data-platform-id="${activePlatformId}"]`);
    if (activeEl) {
      activeEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
    }
  }, [activePlatformId, isLibraryRoute]);

  useEffect(() => {
    if (!platformDropdownOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (dropdownWrapRef.current && !dropdownWrapRef.current.contains(e.target as Node)) {
        setPlatformDropdownOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPlatformDropdownOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [platformDropdownOpen]);

  useEffect(() => {
    if (!libSearchOpen) return;
    const t = requestAnimationFrame(() => libSearchInputRef.current?.focus());
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.ds-lib-search-popover') || target?.closest('.ds-lib-search-toggle')) return;
      setLibSearchOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      cancelAnimationFrame(t);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [libSearchOpen]);

  const emitCmd = (cmd: DualScreenCommand) => onCommand({ ...cmd, timestamp: Date.now() });

  const pagerLabels = isLauncherGamesRoute
    ? LAUNCHER_AUX_CARD_LABELS
    : isLibraryRoute
      ? LIBRARY_AUX_CARD_LABELS
      : [];
  const activePagerIdx = isLauncherGamesRoute ? launcherCardIdx : libCardIdx;
  const activePagerRef = isLauncherGamesRoute ? launcherDeckRef : libDeckRef;

  const renderLibraryAux = (game?: LibraryGameItem) => {
    const platCount =
      typeof snapshot.platformGameCount === 'number' ? snapshot.platformGameCount : currentPlatform?.count ?? 0;

    return (
      <div className="ds-lib-aux">
        {/* 双屏游戏库下屏最上方：平台选择下拉按钮 + 可鼠标/触摸横向滚动的平台标签行 */}
        <div className="ds-lib-plat-bar">
          <div className="ds-lib-plat-dropdown-wrap" ref={dropdownWrapRef}>
            <button
              type="button"
              className={`ds-lib-plat-dropdown-btn ${platformDropdownOpen ? 'is-open' : ''}`}
              onClick={() => setPlatformDropdownOpen((v) => !v)}
              aria-expanded={platformDropdownOpen}
              title={`切换游戏平台（当前：${currentPlatform?.name || activePlatformId}）`}
            >
              <span className="ds-lib-plat-dropdown-name">{currentPlatform?.name || activePlatformId}</span>
              <span className="ds-lib-plat-dropdown-cnt">({platCount})</span>
              <Icons.ChevronDown size={12} />
            </button>

            {platformDropdownOpen && (
              <div className="ds-lib-plat-dropdown-menu" role="menu">
                <div className="lib-plat-dropdown-head">
                  <span>所有平台 ({visiblePlatforms.length})</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <label
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                        fontSize: 11,
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={showEmptyPlatforms}
                        onChange={(e) =>
                          emitCmd({ type: 'SET_SHOW_EMPTY_PLATFORMS', show: e.target.checked, timestamp: Date.now() })
                        }
                      />
                      <span>空平台</span>
                    </label>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() => emitCmd({ type: 'REFRESH_LIBRARY', timestamp: Date.now() })}
                      title="刷新目录"
                    >
                      <Icons.Refresh size={12} />
                    </button>
                  </div>
                </div>
                <div className="lib-plat-dropdown-list vitrine-scroll">
                  {visiblePlatforms.map((p) => {
                    const active = p.id === activePlatformId;
                    const webOk = p.id === 'famicom' || Boolean(RETRO_WASM_CORES[p.id]);
                    const stats = boundStatsByPlatform[p.id];
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`lib-plat-dropdown-item ${active ? 'is-active' : ''}`}
                        onClick={() => {
                          emitCmd({ type: 'SELECT_PLATFORM', platformId: p.id, timestamp: Date.now() });
                          setPlatformDropdownOpen(false);
                        }}
                      >
                        <span
                          className="lib-plat-dot"
                          style={{ background: active ? '#ffffff' : 'rgba(255,255,255,0.28)' }}
                        />
                        <span className="lib-plat-item-name">{p.name}</span>
                        <span className="lib-plat-item-meta">
                          {webOk && <span className="pill-badge synced">直玩</span>}
                          {stats && stats.total > 0 && (
                            <span className="lib-plat-item-stat">
                              {stats.bound}/{stats.total}
                            </span>
                          )}
                          <span className="pill-badge">{p.count}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="ds-lib-plat-strip" ref={platStripRef} {...platStripDragProps}>
            {visiblePlatforms.map((p) => {
              const active = p.id === activePlatformId;
              return (
                <button
                  key={p.id}
                  type="button"
                  data-platform-id={p.id}
                  className={`ds-lib-plat-tab ${active ? 'is-active' : ''}`}
                  onClick={() => emitCmd({ type: 'SELECT_PLATFORM', platformId: p.id, timestamp: Date.now() })}
                  title={`${p.name} (${p.count})`}
                >
                  {p.short || p.name}
                </button>
              );
            })}
          </div>
        </div>

        {!game ? (
          <div className="rpduo-aux-empty" style={{ flex: 1 }}>
            <Icons.Gamepad size={24} />
            <strong>当前筛选条件暂无作品</strong>
          </div>
        ) : (
          <HorizontalCardDeck
            count={3}
            activeIndex={libCardIdx}
            onIndexChange={(idx) => {
              setLibCardIdx(idx);
              if (idx === 1) emitCmd({ type: 'PAUSE_UPPER_VIDEO', timestamp: Date.now() });
            }}
            resetKey={`${game.id}-${activePlatformId}`}
            deckRef={libDeckRef}
            className="ds-lib-card-deck"
          >
            {/* 游戏库下屏卡片 1 · 作品档案与封面 */}
            <div className="ds-card-slide">
              <section className="ds-card-frame" aria-label="游戏库作品档案卡">
                <div className="ds-lib-aux-head">
                  <div style={{ minWidth: 0, flex: '1 1 auto' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <strong className="ds-lib-aux-title">{game.title}</strong>
                      <span className="pill-badge">{game.platformShort}</span>
                      <SyncBadge state={game.syncState} compact />
                    </div>
                    {game.titleEn && game.titleEn !== game.title && (
                      <div className="ds-lib-aux-sub">{game.titleEn}</div>
                    )}
                  </div>

                  <div className="ds-lib-aux-controls">
                    <HeroLaunchVersionButton
                      game={game}
                      dropdownPlacement="down"
                      compact={true}
                      gameConfigOverride={gameCfg}
                      onLaunchOverride={(gid, rid) =>
                        emitCmd({ type: 'LAUNCH_GAME', gameId: gid, releaseId: rid, timestamp: Date.now() })
                      }
                      onSelectReleaseOverride={(gid, rid) =>
                        emitCmd({ type: 'SELECT_RELEASE', gameId: gid, releaseId: rid, timestamp: Date.now() })
                      }
                    />
                  </div>
                </div>

                <div className="ds-card-scroll vitrine-scroll">
                  <div className="ds-lib-meta-grid">
                    <div className="detail-card ds-lib-meta-media">
                      <div className="detail-card-head">
                        <span className="detail-card-label">视觉与封面</span>
                        <div className="stage-mode-capsule">
                          <button
                            type="button"
                            className={`stage-capsule-btn ${libVisualMode === 'miximage' ? 'is-active' : ''}`}
                            onClick={() => setLibVisualMode('miximage')}
                          >
                            Miximage
                          </button>
                          <button
                            type="button"
                            className={`stage-capsule-btn ${libVisualMode === 'cover' ? 'is-active' : ''}`}
                            onClick={() => setLibVisualMode('cover')}
                          >
                            封面/截图
                          </button>
                          <button
                            type="button"
                            className={`stage-capsule-btn ${libVisualMode === '3d' ? 'is-active' : ''}`}
                            onClick={() => setLibVisualMode('3d')}
                          >
                            3D
                          </button>
                        </div>
                      </div>
                      <div
                        className="ds-lib-media-box"
                        data-no-card-swipe={libVisualMode === '3d' ? 'true' : undefined}
                      >
                        {libVisualMode === '3d' ? (
                          <React.Suspense fallback={null}>
                            <Showcase3D
                              game={game}
                              modelMode={modelMode}
                              interactive={true}
                              frameless={true}
                              showRing={false}
                              spatialBg={false}
                              height={165}
                              onToggleMode={() =>
                                setLocalModelOverride(modelMode === 'box' ? 'cart' : modelMode === 'cart' ? 'vc' : 'box')
                              }
                            />
                          </React.Suspense>
                        ) : (
                          <img
                            src={
                              libVisualMode === 'miximage' && game.media?.miximage
                                ? getImageVariantUrl(game.media.miximage, 'card') || game.media.miximage
                                : getImageVariantUrl(game.media?.screenshot || game.media?.cover, 'card') ||
                                  game.media?.screenshot ||
                                  game.media?.cover ||
                                  makeFallbackCover(game.title, game.titleEn, game.platformShort, game.accent)
                            }
                            alt={game.title}
                            decoding="async"
                            draggable={false}
                          />
                        )}
                      </div>
                    </div>

                    <div className="detail-card ds-lib-meta-info">
                      <div className="detail-card-head">
                        <span className="detail-card-label">作品档案与评分</span>
                        <div style={{ display: 'flex', gap: 5 }}>
                          {game.media?.manual && (
                            <button type="button" className="btn-ghost btn-sm" onClick={() => setManualOpen(true)}>
                              <Icons.BookOpen size={12} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            onClick={() => emitCmd({ type: 'TOGGLE_IN_LAUNCHER', gameId: game.id, timestamp: Date.now() })}
                          >
                            {gameCfg.inLauncher ? <Icons.Check size={12} /> : <Icons.Plus size={12} />}
                            <span>{gameCfg.inLauncher ? '已在启动页' : '加入启动页'}</span>
                          </button>
                          <button
                            type="button"
                            className="btn-ghost btn-sm"
                            onClick={() => emitCmd({ type: 'OPEN_GAME_MENU', gameId: game.id, tab: 'config', timestamp: Date.now() })}
                          >
                            <Icons.Sliders size={12} />
                          </button>
                        </div>
                      </div>

                      <div className="meta-facts">
                        {game.metascore != null && <span className="meta-fact-chip">Metascore {game.metascore}</span>}
                        {(game.ratingGf ?? game.gfStats?.rating) != null && (
                          <span className="meta-fact-chip">GameFAQs {game.ratingGf ?? game.gfStats?.rating}/5</span>
                        )}
                        {game.ratingSs && <span className="meta-fact-chip">SS {game.ratingSs}</span>}
                        {game.gfStats?.lengthHours != null && (
                          <span className="meta-fact-chip">约 {game.gfStats.lengthHours} 小时</span>
                        )}
                        {game.developer && <span className="meta-fact-chip">{game.developer}</span>}
                        {game.publisher && <span className="meta-fact-chip">{game.publisher}</span>}
                        {game.releaseDate && <span className="meta-fact-chip">{game.releaseDate}</span>}
                        {game.genre && <span className="meta-fact-chip">{game.genre}</span>}
                        <span className="meta-fact-chip">{game.players || '1 人'}</span>
                        <span className="meta-fact-chip">{game.releases.length} 版本</span>
                      </div>

                      <p className="ds-lib-synopsis">
                        {game.synopsis || '暂无剧情简介，可进入独立设置补充或重新刮削元数据。'}
                      </p>
                    </div>
                  </div>
                </div>
              </section>
            </div>

            {/* 游戏库下屏卡片 2 · 实机演示视频 */}
            <div className="ds-card-slide">
              <section className="ds-card-frame" aria-label="游戏库演示视频卡">
                <div className="ds-card-head">
                  <span className="ds-card-kicker">02 · 实机演示视频 · {game.title}</span>
                  <HeroLaunchVersionButton
                    game={game}
                    dropdownPlacement="down"
                    compact={true}
                    gameConfigOverride={gameCfg}
                    onLaunchOverride={(gid, rid) =>
                      emitCmd({ type: 'LAUNCH_GAME', gameId: gid, releaseId: rid, timestamp: Date.now() })
                    }
                    onSelectReleaseOverride={(gid, rid) =>
                      emitCmd({ type: 'SELECT_RELEASE', gameId: gid, releaseId: rid, timestamp: Date.now() })
                    }
                  />
                </div>
                <div className="ds-lib-video-card-body">
                  <LibraryAuxVideoStage
                    game={game}
                    onRequestPauseUpper={() => emitCmd({ type: 'PAUSE_UPPER_VIDEO', timestamp: Date.now() })}
                  />
                </div>
              </section>
            </div>

            {/* 游戏库下屏卡片 3 · 当前平台目录速选（手指点选直达上屏焦点） */}
            <div className="ds-card-slide">
              <section className="ds-card-frame" aria-label="当前平台目录速选卡">
                <div className="ds-card-head">
                  <span className="ds-card-kicker">
                    03 · 目录速选 · {currentPlatform?.short || activePlatformId} ({filteredQuickGames.length}/{libraryQuickGames.length})
                  </span>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => libDeckRef.current?.scrollToCard(0, true)}
                  >
                    返回档案
                  </button>
                </div>

                {quickInitials.length > 2 && (
                  <div className="ds-quicklist-initials" role="tablist" aria-label="首字母速跳">
                    {quickInitials.map((ini) => (
                      <button
                        key={ini}
                        type="button"
                        role="tab"
                        aria-selected={quickInitial === ini}
                        className={`ds-quicklist-ini-btn ${quickInitial === ini ? 'is-active' : ''}`}
                        onClick={() => setQuickInitial(ini)}
                      >
                        {ini === 'ALL' ? '全部' : ini}
                      </button>
                    ))}
                  </div>
                )}

                <div className="ds-card-scroll vitrine-scroll ds-quicklist-scroll">
                  {filteredQuickGames.map((item) => {
                    const isFocused = item.id === game.id;
                    return (
                      <div key={item.id} className={`ds-quicklist-row ${isFocused ? 'is-active' : ''}`}>
                        <button
                          type="button"
                          className="ds-quicklist-main"
                          onClick={() => {
                            emitCmd({ type: 'SELECT_GAME', gameId: item.id, timestamp: Date.now() });
                            libDeckRef.current?.scrollToCard(0, true);
                          }}
                        >
                          <span className="ds-quicklist-title">{item.title}</span>
                          {(item.titleEn || item.year) && (
                            <span className="ds-quicklist-sub">
                              {item.titleEn || ''}
                              {item.titleEn && item.year ? ' · ' : ''}
                              {item.year || ''}
                            </span>
                          )}
                        </button>
                        <button
                          type="button"
                          className="ds-quicklist-launch"
                          title={`启动 ${item.title}`}
                          aria-label={`启动 ${item.title}`}
                          onClick={() => emitCmd({ type: 'LAUNCH_GAME', gameId: item.id, timestamp: Date.now() })}
                        >
                          <Icons.Play size={13} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            </div>
          </HorizontalCardDeck>
        )}

        {manualOpen && game && (
          <React.Suspense fallback={null}>
            <ManualModal game={game} onClose={() => setManualOpen(false)} />
          </React.Suspense>
        )}
      </div>
    );
  };

  return (
    <div className={`rpduo-aux-shell is-${role}`}>
      {/* 双屏模式统一状态导航栏：左侧主导航 | 中间当前卡片圆点（。。。表示当前页）| 右侧工具与头像 */}
      <header className="rpduo-aux-topnav">
        <nav className="rpduo-aux-navtabs" role="tablist" aria-label="双屏主导航">
          <button
            type="button"
            role="tab"
            aria-selected={isLauncherGamesRoute}
            className={`rpduo-aux-navtab ${isLauncherGamesRoute ? 'is-active' : ''}`}
            onClick={() => emitCmd({ type: 'SET_ROUTE', route: 'launcher', launcherTab: 'games', timestamp: Date.now() })}
          >
            游戏
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isAppsRoute}
            className={`rpduo-aux-navtab ${isAppsRoute ? 'is-active' : ''}`}
            onClick={() => emitCmd({ type: 'SET_ROUTE', route: 'launcher', launcherTab: 'apps', timestamp: Date.now() })}
          >
            应用
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={isLibraryRoute}
            className={`rpduo-aux-navtab ${isLibraryRoute ? 'is-active' : ''}`}
            onClick={() => emitCmd({ type: 'SET_ROUTE', route: 'library-list', timestamp: Date.now() })}
          >
            游戏库
          </button>
        </nav>

        {/* 最上方状态栏页面圆点指示器（扩大拇指热区 + 展示当前页签名称） */}
        {pagerLabels.length > 1 && (
          <div className="rpduo-aux-pager-dots" role="tablist" aria-label="当前卡片页码">
            {pagerLabels.map((label, idx) => {
              const isCur = activePagerIdx === idx;
              return (
                <button
                  key={label}
                  type="button"
                  role="tab"
                  aria-selected={isCur}
                  className={`rpduo-aux-dot ${isCur ? 'is-active' : ''}`}
                  onClick={() => activePagerRef.current?.scrollToCard(idx, true)}
                  title={`${idx + 1}/${pagerLabels.length} · ${label}`}
                  aria-label={`切换到第 ${idx + 1} 页：${label}`}
                />
              );
            })}
            <span className="rpduo-aux-pager-label" aria-hidden="true">
              {pagerLabels[activePagerIdx] || ''}
            </span>
          </div>
        )}

        <div className="rpduo-aux-navright">
          {isLibraryRoute && (
            <div className="rpduo-aux-lib-tools">
              <div className="rpduo-aux-filter-pills" role="group" aria-label="匹配过滤">
                <button
                  type="button"
                  className={`rpduo-aux-filter-btn ${bindFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => emitCmd({ type: 'SET_LIBRARY_BIND_FILTER', filter: 'all', timestamp: Date.now() })}
                >
                  全部
                </button>
                <button
                  type="button"
                  className={`rpduo-aux-filter-btn ${bindFilter === 'bound' ? 'is-active' : ''}`}
                  onClick={() => emitCmd({ type: 'SET_LIBRARY_BIND_FILTER', filter: 'bound', timestamp: Date.now() })}
                >
                  已匹配
                </button>
                <button
                  type="button"
                  className={`rpduo-aux-filter-btn ${bindFilter === 'unbound' ? 'is-active' : ''}`}
                  onClick={() => emitCmd({ type: 'SET_LIBRARY_BIND_FILTER', filter: 'unbound', timestamp: Date.now() })}
                >
                  未绑定
                </button>
              </div>

              <button
                type="button"
                className={`rpduo-aux-icon-btn ds-lib-search-toggle ${libSearchOpen ? 'is-open' : ''} ${libSearchQuery ? 'has-query' : ''}`}
                onClick={() => setLibSearchOpen((v) => !v)}
                title="过滤当前平台游戏"
                aria-label="过滤当前平台游戏"
              >
                <Icons.Search size={13} />
              </button>

              {libSearchOpen && (
                <div className="ds-lib-search-popover" role="search">
                  <Icons.Search size={12} />
                  <input
                    ref={libSearchInputRef}
                    className="input-field"
                    value={libSearchQuery}
                    onChange={(e) => emitCmd({ type: 'SET_LIBRARY_SEARCH', query: e.target.value, timestamp: Date.now() })}
                    placeholder="过滤当前平台..."
                  />
                  {libSearchQuery && (
                    <button
                      type="button"
                      className="lib-search-clear"
                      onClick={() => emitCmd({ type: 'SET_LIBRARY_SEARCH', query: '', timestamp: Date.now() })}
                      aria-label="清空"
                    >
                      <Icons.Close size={11} />
                    </button>
                  )}
                </div>
              )}

              <div className="rpduo-aux-view-toggle" role="tablist" aria-label="游戏库视图">
                <button
                  type="button"
                  role="tab"
                  aria-selected={libViewMode === 'list'}
                  className={`rpduo-aux-view-btn ${libViewMode === 'list' ? 'is-active' : ''}`}
                  onClick={() => emitCmd({ type: 'SET_LIBRARY_VIEW_MODE', mode: 'list', timestamp: Date.now() })}
                  title="列表视图"
                  aria-label="列表视图"
                >
                  <Icons.List size={12} />
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={libViewMode === 'grid'}
                  className={`rpduo-aux-view-btn ${libViewMode === 'grid' ? 'is-active' : ''}`}
                  onClick={() => emitCmd({ type: 'SET_LIBRARY_VIEW_MODE', mode: 'grid', timestamp: Date.now() })}
                  title="图标视图"
                  aria-label="图标视图"
                >
                  <Icons.Grid size={12} />
                </button>
              </div>
            </div>
          )}

          <button
            type="button"
            className="rpduo-aux-icon-btn"
            onClick={() => (onOpenSearch ? onOpenSearch() : emitCmd({ type: 'OPEN_SEARCH', timestamp: Date.now() }))}
            title="全局搜索"
            aria-label="全局搜索"
          >
            <Icons.Search size={14} />
          </button>
          <button
            type="button"
            className="rpduo-aux-icon-btn"
            onClick={() => (onOpenSettings ? onOpenSettings() : emitCmd({ type: 'OPEN_SETTINGS', timestamp: Date.now() }))}
            title="系统设置"
            aria-label="系统设置"
          >
            <Icons.Settings size={14} />
          </button>
          <button
            type="button"
            className="rpduo-aux-avatar-btn"
            onClick={() => (onOpenAccount ? onOpenAccount() : emitCmd({ type: 'OPEN_ACCOUNT', timestamp: Date.now() }))}
            title={activeProfile ? `${activeProfile.localName || activeProfile.displayName || activeProfile.handle} · 切换用户` : '账户'}
            aria-label="切换用户"
          >
            {activeProfile ? (
              <span style={{ fontSize: 11.5, fontWeight: 800 }}>
                {activeProfile.localAvatar || activeProfile.avatar || [...(activeProfile.localName || activeProfile.displayName || activeProfile.handle || '?')][0]}
              </span>
            ) : (
              <Icons.User size={13} />
            )}
          </button>
          {onExitDual && role === 'simulated' && (
            <button
              type="button"
              className="rpduo-aux-exit-btn"
              onClick={onExitDual}
              title="退出双屏模拟 (F10)"
              aria-label="退出双屏模拟"
            >
              F10
            </button>
          )}
        </div>
      </header>

      <div className="rpduo-aux-body">
        {isAppsRoute ? (
          <div className="rpduo-apps-page vitrine-scroll">
            <AppsPanel
              apps={appsList}
              compact={true}
              onLaunchApp={(app) => emitCmd({ type: 'LAUNCH_APP', app, timestamp: Date.now() })}
              onAddApp={(app) => emitCmd({ type: 'ADD_APP', app, timestamp: Date.now() })}
              onRemoveApp={(appId) => emitCmd({ type: 'REMOVE_APP', appId, timestamp: Date.now() })}
            />
          </div>
        ) : isLibraryRoute ? (
          renderLibraryAux(focusedGame)
        ) : snapshot.allFocused || !focusedGame ? (
          <div className="rpduo-aux-placeholder" role="img" aria-label="VITRINE">
            <img
              className="rpduo-aux-placeholder-logo"
              src={vitrineLogoUrl}
              alt="VITRINE"
              draggable={false}
            />
          </div>
        ) : (
          <LauncherInlineDetail
            game={focusedGame}
            active={true}
            variant="dual-aux"
            dualCardIdx={launcherCardIdx}
            onDualCardIdxChange={setLauncherCardIdx}
            dualDeckRef={launcherDeckRef}
            skipDetailFetch={role === 'auxiliary'}
            gameConfigOverride={gameCfg}
            onLaunchOverride={(gid, rid) =>
              emitCmd({ type: 'LAUNCH_GAME', gameId: gid, releaseId: rid, timestamp: Date.now() })
            }
            onSelectReleaseOverride={(gid, rid) =>
              emitCmd({ type: 'SELECT_RELEASE', gameId: gid, releaseId: rid, timestamp: Date.now() })
            }
            onToggleInLauncherOverride={(gid) =>
              emitCmd({ type: 'TOGGLE_IN_LAUNCHER', gameId: gid, timestamp: Date.now() })
            }
            onOpenMenuOverride={(gid, tab) =>
              emitCmd({ type: 'OPEN_GAME_MENU', gameId: gid, tab, timestamp: Date.now() })
            }
            onOpenDetailOverride={(gid) =>
              emitCmd({ type: 'OPEN_GAME_DETAIL', gameId: gid, timestamp: Date.now() })
            }
            onSelectGameAndReturnTop={(gid) =>
              emitCmd({ type: 'SELECT_GAME', gameId: gid, timestamp: Date.now() })
            }
          />
        )}
      </div>

      {/* 下屏弹窗宿主容器：双屏模式下搜索 / 设置 / 切换用户 / 灯箱统一渲染于此 */}
      <div id="rpduo-aux-modal-host" className="rpduo-aux-modal-host" />
    </div>
  );
};
