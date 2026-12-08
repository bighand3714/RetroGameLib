import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LibraryGameItem } from '@vitrine/core';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover } from '../utils/coverArt';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';

export const LauncherView: React.FC = () => {
  const {
    launcherTab,
    games,
    launcherGames,
    selectedGameId,
    setSelectedGameId,
    setRoute,
    frontendState,
    getGameConfig,
    getEffectiveConfig,
    getMergedGameDisplay,
    openGameDetail,
    openVersionModal,
    openGameMenu,
    openSettings,
    launchGame,
    launchApp,
    addAppTile,
    removeAppTile,
    pullGamesToLocal,
    updateGameConfig,
    updateGlobalSettings,
  } = useVitrine();

  const [videoState, setVideoState] = useState<'waiting' | 'playing' | 'disabled'>('waiting');
  const [countdown, setCountdown] = useState(5);
  const [ps4SubTab, setPs4SubTab] = useState<'overview' | 'versions'>('overview');
  const [addAppOpen, setAddAppOpen] = useState(false);
  const [newAppName, setNewAppName] = useState('');
  const [newAppPkg, setNewAppPkg] = useState('');
  const [newAppColor, setNewAppColor] = useState('#0284c7');
  const [railOffset, setRailOffset] = useState(0);
  const [isCompactLandscape, setIsCompactLandscape] = useState(() =>
    typeof window !== 'undefined' ? window.innerHeight <= 540 : false
  );
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const longPressRef = useRef<number | null>(null);
  const railViewportRef = useRef<HTMLDivElement>(null);
  const railTrackRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setIsCompactLandscape(window.innerHeight <= 540);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const preset = frontendState.theme || 'ps5-3d';
  const limit = frontendState.global.launcherLimit || 10;
  const visibleGames = launcherGames.slice(0, limit);
  const focusedRaw: LibraryGameItem | undefined =
    visibleGames.find((g) => g.id === selectedGameId) || visibleGames[0] || games[0];
  const focusedGame = focusedRaw ? getMergedGameDisplay(focusedRaw) : undefined;
  const eff = focusedGame ? getEffectiveConfig(focusedGame) : null;
  const isCenter = frontendState.global.queuePos === 'center';
  const effectiveSize = isCenter ? 'large' : frontendState.global.iconSize;
  const tileSizeClass = `size-${effectiveSize}`;

  // PS5 / PS4 / NS 自动焦点轨道对齐：禁用触屏任意拖拽，由十字键/选卡驱动 GPU translate3d 丝滑滚动
  useLayoutEffect(() => {
    const viewport = railViewportRef.current;
    const track = railTrackRef.current;
    if (!viewport || !track) return;

    const recalc = () => {
      const vw = viewport.clientWidth;
      const tw = track.scrollWidth;
      if (tw <= vw) {
        setRailOffset(0);
        return;
      }
      const focusedEl = track.querySelector('.is-focused') as HTMLElement | null;
      if (!focusedEl) {
        setRailOffset(0);
        return;
      }
      const elLeft = focusedEl.offsetLeft;
      const elWidth = focusedEl.offsetWidth;
      const maxOffset = Math.max(0, tw - vw);
      const target = isCenter
        ? elLeft + elWidth / 2 - vw / 2
        : elLeft - Math.min(130, vw * 0.16);
      setRailOffset(Math.max(0, Math.min(maxOffset, Math.round(target))));
    };

    recalc();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recalc) : null;
    ro?.observe(viewport);
    return () => ro?.disconnect();
  }, [focusedGame?.id, preset, isCenter, tileSizeClass, visibleGames.length]);

  // 视频延迟倒计时（5s ~ 60s）
  useEffect(() => {
    if (launcherTab !== 'games' || !focusedGame || !eff || eff.metaTier !== '3' || isCenter) {
      setVideoState('disabled');
      return;
    }
    const delay = Math.max(5, Math.min(60, eff.videoDelaySec || 5));
    setVideoState('waiting');
    setCountdown(delay);
    const timer = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          window.clearInterval(timer);
          setVideoState('playing');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [launcherTab, focusedGame?.id, eff?.metaTier, eff?.videoDelaySec, isCenter]);

  // 无实机 mp4 时的复古演示 Canvas 降级动画
  useEffect(() => {
    if (videoState !== 'playing' || !focusedGame || focusedGame.media?.video) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId = 0;
    let t = 0;
    const renderFrame = () => {
      t += 0.04;
      const w = canvas.width;
      const h = canvas.height;
      ctx.fillStyle = '#080b12';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = `${focusedGame.accent || '#38bdf8'}33`;
      ctx.lineWidth = 1;
      for (let x = 0; x < w; x += 24) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
      }
      for (let y = (t * 20) % 24; y < h; y += 24) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      const px = w * 0.5 + Math.cos(t * 1.4) * (w * 0.25);
      const py = h * 0.5 + Math.sin(t * 2.2) * (h * 0.16);
      ctx.fillStyle = focusedGame.accent || '#38bdf8';
      ctx.beginPath();
      ctx.arc(px, py, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 12px monospace';
      ctx.fillText(`DEMO PLAYBACK · ${focusedGame.platformShort}`, 12, 22);
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.font = '11px sans-serif';
      ctx.fillText(focusedGame.title, 12, h - 12);
      animId = requestAnimationFrame(renderFrame);
    };
    renderFrame();
    return () => cancelAnimationFrame(animId);
  }, [videoState, focusedGame]);

  const handleCardPointerDown = (gid: string) => {
    longPressRef.current = window.setTimeout(() => openGameMenu(gid, 'menu'), 520);
  };
  const cancelLongPress = () => {
    if (longPressRef.current) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const toggle3DModelMode = () => {
    if (!focusedGame || !eff) return;
    const gcfg = getGameConfig(focusedGame.id);
    const nextMode: 'box' | 'cart' | 'vc' =
      eff.modelMode === 'box' ? 'cart' : eff.modelMode === 'cart' ? 'vc' : 'box';
    if (!gcfg.configLocked) {
      updateGameConfig(focusedGame.id, {
        overrides: { ...(gcfg.overrides || {}), modelMode: nextMode },
      });
    }
  };

  // ---------------- 应用页（Windows 式磁贴模式） ----------------
  if (launcherTab === 'apps') {
    return (
      <div className="apps-view">
        <div className="page-toolbar">
          <div>
            <h2 style={{ fontSize: 22, fontWeight: 800 }}>应用与工具</h2>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
              Windows 磁贴布局 · 默认预置 Kodi，支持手动添加 Android App / Windows .exe
            </p>
          </div>
          <button className="btn-primary" onClick={() => setAddAppOpen(true)}>
            ➕ 手动添加应用
          </button>
        </div>

        <div className="metro-grid">
          {frontendState.apps.map((app) => (
            <div
              key={app.id}
              className="metro-tile"
              style={{ background: `linear-gradient(135deg, ${app.color}, #0f172a)` }}
              onClick={() => launchApp(app)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="metro-glyph">{app.glyph}</span>
                {!app.preset && (
                  <button
                    className="btn-ghost btn-sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeAppTile(app.id);
                    }}
                  >
                    移除
                  </button>
                )}
              </div>
              <div>
                <div className="metro-name">{app.name}</div>
                <div className="metro-sub">{app.packageName}</div>
              </div>
            </div>
          ))}
        </div>

        {addAppOpen && (
          <div className="modal-backdrop" onClick={() => setAddAppOpen(false)}>
            <div className="modal-panel" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
              <div className="modal-head">
                <h3>手动添加应用磁贴</h3>
                <button className="btn-ghost btn-sm" onClick={() => setAddAppOpen(false)}>关闭</button>
              </div>
              <div className="modal-body">
                <label>
                  应用名称
                  <input className="input-field" value={newAppName} onChange={(e) => setNewAppName(e.target.value)} placeholder="如 Moonlight / PPSSPP" />
                </label>
                <label>
                  Android 包名 或 Windows 可执行路径
                  <input className="input-field" value={newAppPkg} onChange={(e) => setNewAppPkg(e.target.value)} placeholder="如 com.limelight / C:\Apps\Moonlight.exe" />
                </label>
                <label>
                  磁贴主题色
                  <input type="color" value={newAppColor} onChange={(e) => setNewAppColor(e.target.value)} style={{ display: 'block', marginTop: 6, width: 64, height: 32, border: 'none' }} />
                </label>
              </div>
              <div className="modal-foot">
                <button className="btn-ghost" onClick={() => setAddAppOpen(false)}>取消</button>
                <button
                  className="btn-primary"
                  onClick={() => {
                    if (!newAppName.trim()) return;
                    addAppTile({
                      name: newAppName.trim(),
                      subtitle: '自定义应用',
                      packageName: newAppPkg.trim() || 'custom.app',
                      color: newAppColor,
                      glyph: newAppName.trim().slice(0, 4).toUpperCase(),
                    });
                    setNewAppName('');
                    setNewAppPkg('');
                    setAddAppOpen(false);
                  }}
                >
                  确认添加
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------------- 空状态 ----------------
  if (visibleGames.length === 0 || !focusedGame || !eff) {
    return (
      <div className="stage-ps5-3d pos-center" style={{ alignItems: 'center', textAlign: 'center' }}>
        <button className="c-tile-more size-large" onClick={() => setRoute('library-platforms')}>
          <span style={{ fontSize: 32 }}>⋯</span>
          <span>添加游戏</span>
        </button>
        <h2 style={{ fontSize: 22, marginTop: 12 }}>启动页暂无游戏</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: 13.5, maxWidth: 420 }}>
          点击上方 ⋯ 进入游戏库挑选添加，或直接启动任意游戏进入历史队列。
        </p>
      </div>
    );
  }

  const gcfg = getGameConfig(focusedGame.id);
  const currentRel = focusedGame.releases.find((r) => r.id === gcfg.selectedReleaseId) || focusedGame.releases[0];
  const videoWidget = eff.metaTier === '3' && !isCenter && (
    <div className="floating-video-chip">
      {videoState === 'playing' ? (
        focusedGame.media?.video ? (
          <video src={focusedGame.media.video} autoPlay loop muted playsInline />
        ) : (
          <canvas ref={canvasRef} width={320} height={180} />
        )
      ) : (
        <img
          src={
            focusedGame.media?.screenshot ||
            focusedGame.media?.cover ||
            makeFallbackCover(focusedGame.title, focusedGame.titleEn, focusedGame.platformShort, focusedGame.accent)
          }
          alt={focusedGame.title}
        />
      )}
      <span className={`v-badge ${videoState === 'playing' ? 'is-playing' : ''}`} onClick={() => setVideoState('playing')}>
        {videoState === 'playing' ? '演示播放中' : `${countdown}s 后播放演示`}
      </span>
    </div>
  );

  // ==================== 方案 1：Nintendo Switch Horizon OS ====================
  if (preset === 'ns') {
    return (
      <div className={`stage-ns pos-${frontendState.global.queuePos}`}>
        <div className="ns-focused-header">
          <div className="ns-focused-title">{focusedGame.title}</div>
          <span className="pill-badge">{focusedGame.platformShort}</span>
          <SyncBadge state={focusedGame.syncState} compact />
          {gcfg.configLocked && <span className="pill-badge">🔒</span>}
        </div>

        <div className="console-queue-strip" ref={railViewportRef}>
          <div
            className="focus-rail-track"
            ref={railTrackRef}
            style={{ transform: `translate3d(${-railOffset}px, 0, 0)` }}
          >
            {visibleGames.map((raw) => {
              const g = getMergedGameDisplay(raw);
              const focused = g.id === focusedGame.id;
              const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
              return (
                <div
                  key={g.id}
                  className={`ns-tile-card ${tileSizeClass} ${focused ? 'is-focused' : ''}`}
                  onClick={() => (focused ? openGameDetail(g.id, 'launcher') : setSelectedGameId(g.id))}
                  onDoubleClick={() => launchGame(g.id)}
                  onPointerDown={() => handleCardPointerDown(g.id)}
                  onPointerUp={cancelLongPress}
                  onPointerLeave={cancelLongPress}
                >
                  <img src={cover} alt={g.title} loading="lazy" />
                </div>
              );
            })}
            <button
              className={`c-tile-more ${tileSizeClass}`}
              style={{ borderRadius: '50%' }}
              onClick={() => setRoute('launcher-all')}
              title="全部软件"
            >
              <span style={{ fontSize: 22 }}>⋮⋮</span>
              <span style={{ fontSize: 11.5 }}>全部 ({launcherGames.length})</span>
            </button>
          </div>
        </div>

        <div className="ns-circle-dock">
          <button className="ns-circle-btn" title="启动选中游戏" onClick={() => launchGame(focusedGame.id)}>▶</button>
          <button className="ns-circle-btn" title="3D 详情" onClick={() => openGameDetail(focusedGame.id, 'launcher')}>🧊</button>
          <button className="ns-circle-btn" title="全部游戏库" onClick={() => setRoute('library-platforms')}>⊞</button>
          <button className="ns-circle-btn" title="独立设置菜单 (+)" onClick={() => openGameMenu(focusedGame.id, 'menu')}>⊕</button>
          {focusedGame.hasNas && !focusedGame.hasLocal && (
            <button className="ns-circle-btn" title="从 NAS 拉取到本地" onClick={() => pullGamesToLocal({ gameKeys: [focusedGame.id] })}>📥</button>
          )}
          <button
            className="ns-circle-btn"
            title="切换 Switch 深色 / 浅色"
            onClick={() => updateGlobalSettings({ nsLight: !frontendState.global.nsLight })}
          >
            ◐
          </button>
          <button className="ns-circle-btn" title="系统设置" onClick={() => openSettings('global')}>⚙</button>
        </div>
      </div>
    );
  }

  // ==================== 方案 2：PlayStation 5 Home OS ====================
  if (preset === 'ps5') {
    return (
      <div className="stage-ps5">
        <div className="ps5-hub-row" ref={railViewportRef}>
          <div
            className="focus-rail-track"
            ref={railTrackRef}
            style={{ alignItems: 'flex-start', transform: `translate3d(${-railOffset}px, 0, 0)` }}
          >
            {visibleGames.map((raw) => {
              const g = getMergedGameDisplay(raw);
              const focused = g.id === focusedGame.id;
              const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
              return (
                <div
                  key={g.id}
                  className={`ps5-tile ${focused ? 'is-focused' : ''}`}
                  onClick={() => (focused ? openGameDetail(g.id, 'launcher') : setSelectedGameId(g.id))}
                  onDoubleClick={() => launchGame(g.id)}
                  onPointerDown={() => handleCardPointerDown(g.id)}
                  onPointerUp={cancelLongPress}
                  onPointerLeave={cancelLongPress}
                >
                  <img src={cover} alt={g.title} loading="lazy" />
                </div>
              );
            })}
            <button
              className="ps5-tile"
              style={{ display: 'grid', placeItems: 'center', background: 'rgba(255,255,255,0.08)', color: '#fff', fontSize: 20 }}
              onClick={() => setRoute('launcher-all')}
              title="展开启动页全部库"
            >
              ⊞
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 28, marginTop: 'auto' }}>
          <div className="frameless-left">
            <div className="hero-kicker">
              <span>{focusedGame.platformName.toUpperCase()}</span>
              <span>·</span>
              <span>{focusedGame.releaseDate || '—'}</span>
              <SyncBadge state={focusedGame.syncState} compact />
            </div>
            {eff.showText ? (
              <>
                <h1 className="hero-title-lg">{focusedGame.title}</h1>
                <p className="hero-sub">
                  {focusedGame.synopsis || '暂无简介，可在「⋯ 菜单」中补充或通过 ScreenScraper 刮削。'}
                </p>
              </>
            ) : (
              <h1 className="hero-title-lg">{focusedGame.title}</h1>
            )}
            <div className="hero-cta-row">
              <button className="btn-primary" onClick={() => launchGame(focusedGame.id)}>▶ 游玩游戏</button>
              <button className="btn-secondary" onClick={() => openGameDetail(focusedGame.id, 'launcher')}>
                📖 详情 ({focusedGame.releases.length})
              </button>
              {focusedGame.hasNas && !focusedGame.hasLocal && (
                <button className="btn-secondary" onClick={() => pullGamesToLocal({ gameKeys: [focusedGame.id] })}>
                  📥 拉取到本地
                </button>
              )}
              <button className="btn-secondary" onClick={() => openGameMenu(focusedGame.id, 'menu')}>⋯</button>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 12 }}>
            {eff.metaTier !== '1' && !isCenter && (
              <Showcase3D
                game={focusedGame}
                modelMode={eff.modelMode}
                interactive={true}
                frameless={true}
                showRing={false}
                spatialBg={false}
                height={230}
                onToggleMode={toggle3DModelMode}
              />
            )}
            {videoWidget}
            <div className="ps5-stats-pill">
              <div><span>游玩时长</span><strong>{gcfg.playMinutes || 0} 分钟</strong></div>
              <div><span>开发商</span><strong>{focusedGame.developer || '—'}</strong></div>
              <div><span>默认版本</span><strong>{currentRel?.region || 'WOR'}</strong></div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // ==================== 方案 3：PlayStation 4 Dynamic Menu ====================
  if (preset === 'ps4') {
    return (
      <div className="stage-ps4">
        <div className="ps4-row" ref={railViewportRef}>
          <div
            className="focus-rail-track"
            ref={railTrackRef}
            style={{ transform: `translate3d(${-railOffset}px, 0, 0)` }}
          >
            {visibleGames.map((raw) => {
              const g = getMergedGameDisplay(raw);
              const focused = g.id === focusedGame.id;
              const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
              return (
                <div
                  key={g.id}
                  className={`ps4-card ${focused ? 'is-focused' : ''}`}
                  onClick={() => setSelectedGameId(g.id)}
                  onDoubleClick={() => launchGame(g.id)}
                  onPointerDown={() => handleCardPointerDown(g.id)}
                  onPointerUp={cancelLongPress}
                  onPointerLeave={cancelLongPress}
                >
                  <img src={cover} alt={g.title} loading="lazy" />
                </div>
              );
            })}
            <button
              className="ps4-card"
              style={{ display: 'grid', placeItems: 'center', background: 'rgba(255,255,255,0.1)', color: '#fff', fontWeight: 700 }}
              onClick={() => setRoute('launcher-all')}
            >
              全部 ({launcherGames.length})
            </button>
          </div>
        </div>

        <div className="ps4-lower">
          <div className="ps4-start-col">
            <button
              className="btn-primary"
              style={{ borderRadius: 4, width: '100%' }}
              onClick={() => launchGame(focusedGame.id)}
            >
              开始
            </button>
            <button className={`ps4-side-btn ${ps4SubTab === 'overview' ? 'active' : ''}`} onClick={() => setPs4SubTab('overview')}>
              概览与简介
            </button>
            <button className={`ps4-side-btn ${ps4SubTab === 'versions' ? 'active' : ''}`} onClick={() => setPs4SubTab('versions')}>
              版本 ({focusedGame.releases.length})
            </button>
            <button className="ps4-side-btn" onClick={() => openGameDetail(focusedGame.id, 'launcher')}>
              进入详情页
            </button>
            <button className="ps4-side-btn" onClick={() => openGameMenu(focusedGame.id, 'menu')}>
              ⊕ 独立设置 (+)
            </button>
          </div>

          <div className="ps4-overview">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: '#7dd3fc', fontWeight: 700 }}>
                {focusedGame.platformName} · {focusedGame.releaseDate || '—'} · {focusedGame.developer || '—'}
              </span>
              <SyncBadge state={focusedGame.syncState} compact />
            </div>
            <h2 style={{ fontSize: 24 }}>{focusedGame.title}</h2>
            {ps4SubTab === 'overview' ? (
              <>
                <p style={{ fontSize: 13.5, lineHeight: 1.6, color: 'rgba(255,255,255,0.86)' }}>
                  {focusedGame.synopsis || '暂无剧情简介。'}
                </p>
                {focusedGame.hasNas && !focusedGame.hasLocal && (
                  <div>
                    <button className="btn-secondary btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [focusedGame.id] })}>
                      📥 从 NAS 拉取到本地
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {focusedGame.releases.map((r) => (
                  <div key={r.id} className="release-row" style={{ padding: '7px 10px' }}>
                    <span style={{ fontSize: 12.5 }}>{r.label}</span>
                    <button className="btn-primary btn-sm" onClick={() => launchGame(focusedGame.id, r.id)}>启动</button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {eff.metaTier !== '1' && (
            <Showcase3D
              game={focusedGame}
              modelMode={eff.modelMode}
              interactive={true}
              frameless={true}
              spatialBg={false}
              height={240}
              onToggleMode={toggle3DModelMode}
            />
          )}
        </div>
      </div>
    );
  }

  // ==================== 方案 4（默认）：PS5 × 无框 3D 展柜签名版（中号图标默认） ====================
  return (
    <div className={`stage-ps5-3d pos-${frontendState.global.queuePos}`}>
      {!isCenter && (
        <section className="frameless-hero">
          <div className="frameless-left">
            <div className="hero-kicker">
              <span>{focusedGame.platformShort}</span>
              <span>·</span>
              <span>{focusedGame.platformName}</span>
              <span>·</span>
              <span>{focusedGame.releaseDate || '—'}</span>
              <SyncBadge state={focusedGame.syncState} compact />
              {gcfg.configLocked && <span className="pill-badge">🔒 已锁定</span>}
            </div>

            {eff.showText ? (
              <>
                <h1 className="hero-title-lg">{focusedGame.title}</h1>
                <p className="hero-sub">
                  {focusedGame.synopsis || '暂无简介，可按 + 或点击下方菜单补充，或使用 ScreenScraper 自动刮削完整档案。'}
                </p>
              </>
            ) : (
              <h1 className="hero-title-lg">{focusedGame.title}</h1>
            )}

            <div className="hero-cta-row">
              <button className="btn-primary" onClick={() => launchGame(focusedGame.id)}>
                ▶ 开始游玩
              </button>
              <button className="btn-secondary" onClick={() => openGameDetail(focusedGame.id, 'launcher')}>
                📖 详情 ({focusedGame.releases.length} 版本)
              </button>
              <button className="btn-secondary" onClick={() => openVersionModal(focusedGame.id, false)} title="切换版本">
                {currentRel?.region || '版本'} ▾
              </button>
              {focusedGame.hasNas && !focusedGame.hasLocal && (
                <button className="btn-secondary" onClick={() => pullGamesToLocal({ gameKeys: [focusedGame.id] })}>
                  📥 拉取到本地
                </button>
              )}
              <button className="btn-secondary" onClick={() => openGameMenu(focusedGame.id, 'menu')} title="独立设置与菜单 (+)">
                ⋯
              </button>
            </div>
          </div>

          {eff.metaTier !== '1' && (
            <div className="frameless-right">
              <Showcase3D
                game={focusedGame}
                modelMode={eff.modelMode}
                interactive={true}
                frameless={true}
                showRing={true}
                spatialBg={false}
                height={isCompactLandscape ? 185 : eff.metaTier === '3' ? 255 : 300}
                onToggleMode={toggle3DModelMode}
              />
              {videoWidget}
            </div>
          )}
        </section>
      )}

      <div className="console-queue-wrap">
        {isCenter && (
          <div style={{ alignSelf: 'center', display: 'flex', alignItems: 'center', gap: 12, padding: '8px 20px', borderRadius: 999, background: 'rgba(12,16,26,0.85)', border: '1px solid var(--accent)' }}>
            <strong style={{ fontSize: 16, color: '#67e8f9' }}>{focusedGame.title}</strong>
            <button className="btn-primary btn-sm" onClick={() => launchGame(focusedGame.id)}>▶ 启动</button>
            <button className="btn-secondary btn-sm" onClick={() => openGameDetail(focusedGame.id, 'launcher')}>详情</button>
          </div>
        )}

        <div className="console-queue-strip" ref={railViewportRef}>
          <div
            className="focus-rail-track"
            ref={railTrackRef}
            style={{ transform: `translate3d(${-railOffset}px, 0, 0)` }}
          >
            {visibleGames.map((raw) => {
              const g = getMergedGameDisplay(raw);
              const focused = g.id === focusedGame.id;
              const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
              return (
                <div
                  key={g.id}
                  className={`c-tile ${tileSizeClass} ${focused ? 'is-focused' : ''}`}
                  onClick={() => (focused ? openGameDetail(g.id, 'launcher') : setSelectedGameId(g.id))}
                  onDoubleClick={() => launchGame(g.id)}
                  onPointerDown={() => handleCardPointerDown(g.id)}
                  onPointerUp={cancelLongPress}
                  onPointerLeave={cancelLongPress}
                >
                  <div className="c-tile-art">
                    <img src={cover} alt={g.title} loading="lazy" />
                  </div>
                  {eff.showText && <div className="c-tile-title">{g.title}</div>}
                </div>
              );
            })}

            <button
              className={`c-tile-more ${tileSizeClass}`}
              onClick={() => setRoute('launcher-all')}
              title="打开启动页全部库"
            >
              <span style={{ fontSize: 22 }}>⋯</span>
              <span style={{ fontSize: 11.5 }}>全部 ({launcherGames.length})</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
