import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { LibraryGameItem, ModelMode } from '@vitrine/core';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover, makeFallbackScreenshot } from '../utils/coverArt';
import type { DualScreenCommand, DualScreenStateSnapshot } from '../utils/dualScreenBridge';
import { AppsPanel } from './AppsPanel';
import { HeroLaunchVersionButton } from './HeroLaunchVersionButton';
import { Icons } from './Icons';
import { LauncherInlineDetail } from './LauncherInlineDetail';
import { ManualModal } from './ManualModal';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';

interface DualAuxShellProps {
  role: 'simulated' | 'auxiliary';
  snapshot: DualScreenStateSnapshot;
  onCommand: (cmd: DualScreenCommand) => void;
  onExitDual?: () => void;
}

const LibraryAuxVideoStage: React.FC<{ game: LibraryGameItem }> = ({ game }) => {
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
        <img className="ds-lib-video-fallback" src={fallbackImg} alt={game.title} />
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
  onExitDual,
}) => {
  const { frontendState, games, getGameConfig, getEffectiveConfig, getMergedGameDisplay } = useVitrine();
  const [libTab, setLibTab] = useState<'metadata' | 'video'>('metadata');
  const [appsOpen, setAppsOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [libVisualMode, setLibVisualMode] = useState<'cover' | 'miximage' | '3d'>('miximage');
  const [localModelOverride, setLocalModelOverride] = useState<ModelMode | null>(null);

  const dragStartYRef = useRef<number | null>(null);
  const drawerDragStartYRef = useRef<number | null>(null);
  const lastAppsNonceRef = useRef<number>(snapshot.dualAppsOpenNonce || 0);
  const bodyScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const nextNonce = snapshot.dualAppsOpenNonce || 0;
    if (nextNonce > lastAppsNonceRef.current) {
      lastAppsNonceRef.current = nextNonce;
      setAppsOpen(true);
    }
  }, [snapshot.dualAppsOpenNonce]);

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

  useEffect(() => {
    setLocalModelOverride(null);
    if (focusedGame) {
      setLibVisualMode(focusedGame.media?.miximage ? 'miximage' : 'cover');
    }
  }, [focusedGame?.id, focusedGame?.media?.miximage]);

  useEffect(() => {
    if (bodyScrollRef.current) bodyScrollRef.current.scrollTop = 0;
  }, [focusedGame?.id, snapshot.route]);

  const handleOpenHandlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    dragStartYRef.current = e.clientY;
  };
  const handleOpenHandlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current == null) return;
    if (e.clientY - dragStartYRef.current < -32) {
      dragStartYRef.current = null;
      setAppsOpen(true);
    }
  };
  const handleOpenHandlePointerUp = () => {
    dragStartYRef.current = null;
  };

  const handleCloseHandlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    drawerDragStartYRef.current = e.clientY;
  };
  const handleCloseHandlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drawerDragStartYRef.current == null) return;
    if (e.clientY - drawerDragStartYRef.current > 36) {
      drawerDragStartYRef.current = null;
      setAppsOpen(false);
    }
  };
  const handleCloseHandlePointerUp = () => {
    drawerDragStartYRef.current = null;
  };

  const emitCmd = (cmd: DualScreenCommand) => onCommand({ ...cmd, timestamp: Date.now() });

  const renderLibraryAux = (game: LibraryGameItem) => {
    const coverUrl = game.media?.cover || makeFallbackCover(game.title, game.titleEn, game.platformShort, game.accent);
    const visualSrc =
      libVisualMode === 'miximage' && game.media?.miximage
        ? game.media.miximage
        : game.media?.screenshot || coverUrl;
    const gfRating = game.ratingGf ?? game.gfStats?.rating;

    return (
      <div className="ds-lib-aux">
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
            <div className="stage-mode-capsule" role="tablist" aria-label="下屏游戏库模式">
              <button
                type="button"
                role="tab"
                aria-selected={libTab === 'metadata'}
                className={`stage-capsule-btn ${libTab === 'metadata' ? 'is-active' : ''}`}
                onClick={() => setLibTab('metadata')}
              >
                <Icons.Info size={12} />
                <span>元数据</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={libTab === 'video'}
                className={`stage-capsule-btn ${libTab === 'video' ? 'is-active' : ''}`}
                onClick={() => setLibTab('video')}
              >
                <Icons.Film size={12} />
                <span>演示视频</span>
              </button>
            </div>

            <HeroLaunchVersionButton
              game={game}
              dropdownPlacement="down"
              compact={true}
              gameConfigOverride={gameCfg}
              onLaunchOverride={(gid, rid) => emitCmd({ type: 'LAUNCH_GAME', gameId: gid, releaseId: rid, timestamp: Date.now() })}
              onSelectReleaseOverride={(gid, rid) => emitCmd({ type: 'SELECT_RELEASE', gameId: gid, releaseId: rid, timestamp: Date.now() })}
            />
          </div>
        </div>

        <div className="ds-lib-aux-body vitrine-scroll" ref={bodyScrollRef}>
          {libTab === 'video' ? (
            <LibraryAuxVideoStage game={game} />
          ) : (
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
                <div className="ds-lib-media-box">
                  {libVisualMode === '3d' ? (
                    <Showcase3D
                      game={game}
                      modelMode={modelMode}
                      interactive={true}
                      frameless={true}
                      showRing={false}
                      spatialBg={false}
                      height={180}
                      onToggleMode={() =>
                        setLocalModelOverride(modelMode === 'box' ? 'cart' : modelMode === 'cart' ? 'vc' : 'box')
                      }
                    />
                  ) : (
                    <img src={visualSrc} alt={game.title} />
                  )}
                </div>
              </div>

              <div className="detail-card ds-lib-meta-info">
                <div className="detail-card-head">
                  <span className="detail-card-label">作品档案与评分</span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {game.media?.manual && (
                      <button type="button" className="btn-ghost btn-sm" onClick={() => setManualOpen(true)}>
                        <Icons.BookOpen size={12} />
                        <span>说明书</span>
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
                  {gfRating != null && <span className="meta-fact-chip">GameFAQs {gfRating}/5</span>}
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
          )}
        </div>
        {manualOpen && <ManualModal game={game} onClose={() => setManualOpen(false)} />}
      </div>
    );
  };

  return (
    <div className={`rpduo-aux-shell is-${role}`}>
      <div
        className="rpduo-aux-scroll vitrine-scroll"
        ref={!isLibraryRoute ? bodyScrollRef : undefined}
        onWheel={(e) => {
          const el = bodyScrollRef.current;
          if (!el || appsOpen) return;
          const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 4;
          if (atBottom && e.deltaY > 40) {
            setAppsOpen(true);
          }
        }}
      >
        {!focusedGame ? (
          <div className="rpduo-aux-empty">
            <Icons.Gamepad size={26} />
            <strong>等待上屏同步游戏数据…</strong>
          </div>
        ) : isLibraryRoute ? (
          renderLibraryAux(focusedGame)
        ) : (
          <div className="rpduo-launcher-aux-wrap">
            <LauncherInlineDetail
              game={focusedGame}
              active={true}
              variant="dual-aux"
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
          </div>
        )}
      </div>

      {/* 底部上滑唤起「应用页」热区与把手 */}
      <div
        className="rpduo-apps-handle"
        role="button"
        tabIndex={0}
        onClick={() => setAppsOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setAppsOpen(true);
          }
        }}
        onPointerDown={handleOpenHandlePointerDown}
        onPointerMove={handleOpenHandlePointerMove}
        onPointerUp={handleOpenHandlePointerUp}
        onPointerCancel={handleOpenHandlePointerUp}
        title="向上滑动或点击展开应用页"
      >
        <span className="rpduo-apps-pill" />
        <span className="rpduo-apps-label">
          <Icons.ChevronUp size={12} />
          <span>上滑打开应用 ({appsList.length})</span>
        </span>
        {onExitDual && role === 'simulated' && (
          <button
            type="button"
            className="btn-ghost btn-sm"
            style={{ position: 'absolute', right: 12, padding: '2px 8px', fontSize: 11 }}
            onClick={(e) => {
              e.stopPropagation();
              onExitDual();
            }}
          >
            退出 F10
          </button>
        )}
      </div>

      {/* 仅在下屏显示的应用抽屉层 */}
      <div className={`rpduo-apps-drawer ${appsOpen ? 'is-open' : ''}`} aria-hidden={!appsOpen}>
        <div
          className="rpduo-apps-drawer-bar"
          onPointerDown={handleCloseHandlePointerDown}
          onPointerMove={handleCloseHandlePointerMove}
          onPointerUp={handleCloseHandlePointerUp}
          onPointerCancel={handleCloseHandlePointerUp}
          onClick={() => setAppsOpen(false)}
          title="下滑或点击收起应用页"
        >
          <span className="rpduo-apps-pill" />
        </div>
        <div className="rpduo-apps-drawer-body vitrine-scroll">
          <AppsPanel
            apps={appsList}
            compact={true}
            onClose={() => setAppsOpen(false)}
            onLaunchApp={(app) => emitCmd({ type: 'LAUNCH_APP', app, timestamp: Date.now() })}
            onAddApp={(app) => emitCmd({ type: 'ADD_APP', app, timestamp: Date.now() })}
            onRemoveApp={(appId) => emitCmd({ type: 'REMOVE_APP', appId, timestamp: Date.now() })}
          />
        </div>
      </div>
    </div>
  );
};
