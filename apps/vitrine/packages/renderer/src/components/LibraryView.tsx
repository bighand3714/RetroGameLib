import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { LibraryGameItem, LibraryGridDensity } from '@vitrine/core';
import { vitrineClient } from '../api/vitrineClient';
import { useVitrine } from '../store/VitrineContext';
import { makeFallbackCover, makeFallbackFanart } from '../utils/coverArt';
import { Showcase3D } from './Showcase3D';
import { SyncBadge } from './SyncBadge';
import { RETRO_WASM_CORES } from './WebRetroPlayer';

const ALPHABET_KEYS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')];

const SQUARE_PLATFORMS = new Set([
  'psx',
  'dreamcast',
  'saturn',
  'neogeo',
  'ngpc',
  'pcenginecd',
  'msx',
  'pc88',
]);
const LANDSCAPE_PLATFORMS = new Set(['sfc', 'n64']);

function getDefaultCoverRatio(platformId: string): number {
  if (SQUARE_PLATFORMS.has(platformId)) return 1;
  if (LANDSCAPE_PLATFORMS.has(platformId)) return 1.32;
  return 0.74;
}

function getGameLetter(g: LibraryGameItem): string {
  const ch = (g.pinyinInitial || g.titleEn?.slice(0, 1) || g.title?.slice(0, 1) || '#').toUpperCase();
  return /[A-Z]/.test(ch) ? ch : '#';
}

function getDensityTarget(density: LibraryGridDensity): { targetW: number; gap: number } {
  if (density === 'large') return { targetW: 230, gap: 20 };
  if (density === 'small') return { targetW: 124, gap: 12 };
  return { targetW: 168, gap: 16 };
}

export const LibraryView: React.FC = () => {
  const {
    backendOnline,
    platforms,
    games,
    frontendState,
    selectedPlatformId,
    setSelectedPlatformId,
    selectedGameId,
    setSelectedGameId,
    updateGlobalSettings,
    getEffectiveConfig,
    getMergedGameDisplay,
    openGameDetail,
    openGameMenu,
    launchGame,
    pullGamesToLocal,
    removeLocalCopy,
    scrapeGame,
    refreshAll,
  } = useVitrine();

  const [bindFilter, setBindFilter] = useState<'all' | 'bound' | 'unbound'>('all');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [activeLetter, setActiveLetter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [showEmptyPlatforms, setShowEmptyPlatforms] = useState(false);
  const [platformDropdownOpen, setPlatformDropdownOpen] = useState(false);
  const [stageMode, setStageMode] = useState<'miximage' | '3d' | 'video'>('miximage');
  const [stageHeight, setStageHeight] = useState(320);
  const [gridCols, setGridCols] = useState(6);
  const [gridGap, setGridGap] = useState(16);
  const [coverRatios, setCoverRatios] = useState<Record<string, number>>({});
  const [platOverflowCount, setPlatOverflowCount] = useState(0);

  const listRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const platStripRef = useRef<HTMLDivElement>(null);
  const dropdownWrapRef = useRef<HTMLDivElement>(null);

  const viewMode = frontendState.global.libraryViewMode || 'list';
  const gridDensity: LibraryGridDensity = frontendState.global.libraryGridDensity || 'medium';

  const visiblePlatforms = useMemo(() => {
    return showEmptyPlatforms ? platforms : platforms.filter((p) => p.count > 0);
  }, [platforms, showEmptyPlatforms]);

  const activePlatformId = useMemo(() => {
    if (visiblePlatforms.some((p) => p.id === selectedPlatformId)) return selectedPlatformId;
    return visiblePlatforms[0]?.id || platforms[0]?.id || selectedPlatformId;
  }, [visiblePlatforms, platforms, selectedPlatformId]);

  useEffect(() => {
    if (activePlatformId && activePlatformId !== selectedPlatformId) {
      setSelectedPlatformId(activePlatformId);
    }
  }, [activePlatformId, selectedPlatformId, setSelectedPlatformId]);

  const currentPlatform = useMemo(
    () => platforms.find((p) => p.id === activePlatformId) || visiblePlatforms[0] || platforms[0],
    [platforms, visiblePlatforms, activePlatformId]
  );

  const allPlatformGames = useMemo(
    () => games.filter((g) => g.platformId === activePlatformId),
    [games, activePlatformId]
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

  const boundCount = useMemo(() => allPlatformGames.filter((g) => g.scraped).length, [allPlatformGames]);
  const unboundCount = allPlatformGames.length - boundCount;

  const platformGames = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = allPlatformGames.filter((g) => {
      if (bindFilter === 'bound' && !g.scraped) return false;
      if (bindFilter === 'unbound' && g.scraped) return false;
      if (q) {
        const m = getMergedGameDisplay(g);
        return `${m.title} ${m.titleEn} ${m.developer} ${m.publisher}`.toLowerCase().includes(q);
      }
      return true;
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    return filtered.slice().sort((a, b) => {
      const la = getGameLetter(a);
      const lb = getGameLetter(b);
      if (la !== lb) {
        if (la === '#') return -1 * dir;
        if (lb === '#') return 1 * dir;
        return la.localeCompare(lb) * dir;
      }
      const ka = (a.sortTitle || a.titleEn || a.title || '').toLowerCase();
      const kb = (b.sortTitle || b.titleEn || b.title || '').toLowerCase();
      return ka.localeCompare(kb) * dir;
    });
  }, [allPlatformGames, bindFilter, searchQuery, sortDir, getMergedGameDisplay]);

  const availableLetterCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    platformGames.forEach((g) => {
      const lt = getGameLetter(g);
      counts[lt] = (counts[lt] || 0) + 1;
    });
    return counts;
  }, [platformGames]);

  const alphaOrder = useMemo(
    () => (sortDir === 'asc' ? ALPHABET_KEYS : [...ALPHABET_KEYS].reverse()),
    [sortDir]
  );

  const previewGameRaw = platformGames.find((g) => g.id === selectedGameId) || platformGames[0];
  const previewGame = previewGameRaw ? getMergedGameDisplay(previewGameRaw) : null;
  const previewEff = previewGame ? getEffectiveConfig(previewGame) : null;
  const currentLetter = previewGame ? getGameLetter(previewGame) : activeLetter;

  // 切换游戏时若原舞台为 video 且新游戏无视频，则平滑回到 miximage
  useEffect(() => {
    if (stageMode === 'video' && !previewGame?.media?.video) {
      setStageMode('miximage');
    }
  }, [previewGame?.id, previewGame?.media?.video, stageMode]);

  // 平台下拉关闭逻辑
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

  // 保持当前选中平台标签在横向栏中可见，同时计算右侧折叠/堆叠数
  useLayoutEffect(() => {
    const strip = platStripRef.current;
    if (!strip) return;

    const activeTab = strip.querySelector<HTMLElement>('.lib-plat-tab.is-active');
    if (activeTab) {
      activeTab.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }

    const calcOverflow = () => {
      const stripRight = strip.getBoundingClientRect().right;
      const tabs = Array.from(strip.querySelectorAll<HTMLElement>('.lib-plat-tab'));
      let hidden = 0;
      tabs.forEach((t) => {
        const rect = t.getBoundingClientRect();
        if (rect.left >= stripRight - 28 || rect.right > stripRight + 10) {
          hidden += 1;
        }
      });
      setPlatOverflowCount(hidden);
    };

    calcOverflow();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(calcOverflow) : null;
    ro?.observe(strip);
    strip.addEventListener('scroll', calcOverflow, { passive: true });
    return () => {
      ro?.disconnect();
      strip.removeEventListener('scroll', calcOverflow);
    };
  }, [visiblePlatforms.length, activePlatformId]);

  // 右侧媒体舞台自适应高度（列表式）
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || viewMode !== 'list') return;
    const measure = () => {
      setStageHeight(Math.max(220, Math.floor(el.clientHeight - 24)));
    };
    measure();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [viewMode, previewGame?.id]);

  // 图块式动态列数与间距计算：通过等比拉伸列与间距保证横向最右侧绝不留白
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el || viewMode !== 'grid') return;

    const recalcGrid = () => {
      const style = getComputedStyle(el);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const availW = Math.max(260, el.clientWidth - padX);
      const { targetW, gap } = getDensityTarget(gridDensity);
      const cols = Math.max(2, Math.round((availW + gap) / (targetW + gap)));
      setGridCols(cols);
      setGridGap(gap);
    };

    recalcGrid();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recalcGrid) : null;
    ro?.observe(el);
    window.addEventListener('resize', recalcGrid);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', recalcGrid);
    };
  }, [viewMode, gridDensity, platformGames.length]);

  const jumpToLetter = (lt: string) => {
    setActiveLetter(lt);
    const targetGame = platformGames.find((g) => getGameLetter(g) === lt);
    if (targetGame) setSelectedGameId(targetGame.id);
    const container = viewMode === 'grid' ? gridRef.current : listRef.current;
    if (!container) return;
    const itemEl = container.querySelector<HTMLElement>(`[data-letter="${lt}"]`);
    if (itemEl) {
      itemEl.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  };

  const selectPlatform = (pid: string) => {
    setSelectedPlatformId(pid);
    setActiveLetter('');
    setPlatformDropdownOpen(false);
  };

  const previewVisual =
    previewGame?.media?.miximage ||
    previewGame?.media?.cover ||
    (previewGame ? makeFallbackCover(previewGame.title, previewGame.titleEn, previewGame.platformShort, previewGame.accent) : '');

  const previewFanartBg = previewGame
    ? previewGame.media?.fanart ||
      previewGame.media?.screenshot ||
      previewGame.media?.miximage ||
      makeFallbackFanart(previewGame.title, previewGame.platformShort, previewGame.accent)
    : '';

  const isWebPlayable = activePlatformId === 'famicom' || Boolean(RETRO_WASM_CORES[activePlatformId]);

  return (
    <div className="library-shell">
      {/* 顶部天马式横向平台栏：最左侧平台下拉按钮 + 全称横向标签（溢出平台右侧堆叠呈现） */}
      <div className="library-platform-bar">
        <div className="lib-plat-dropdown-wrap" ref={dropdownWrapRef}>
          <button
            type="button"
            className={`lib-plat-dropdown-btn ${platformDropdownOpen ? 'is-open' : ''}`}
            onClick={() => setPlatformDropdownOpen((v) => !v)}
            title="下拉选择所有平台"
            aria-expanded={platformDropdownOpen}
          >
            <span className="lib-plat-menu-icon">☰</span>
            <span>{currentPlatform?.name || activePlatformId}</span>
            <span className="lib-plat-caret">▾</span>
          </button>

          {platformDropdownOpen && (
            <div className="lib-plat-dropdown-menu" role="menu">
              <div className="lib-plat-dropdown-head">
                <span>选择游戏平台 ({visiblePlatforms.length})</span>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 12, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={showEmptyPlatforms}
                      onChange={(e) => setShowEmptyPlatforms(e.target.checked)}
                    />
                    <span>空平台</span>
                  </label>
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => refreshAll(false)}
                    title="刷新服务端目录"
                  >
                    🔄
                  </button>
                </div>
              </div>
              <div className="lib-plat-dropdown-list">
                {visiblePlatforms.map((p) => {
                  const active = p.id === activePlatformId;
                  const webOk = p.id === 'famicom' || Boolean(RETRO_WASM_CORES[p.id]);
                  const stats = boundStatsByPlatform[p.id];
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className={`lib-plat-dropdown-item ${active ? 'is-active' : ''}`}
                      onClick={() => selectPlatform(p.id)}
                    >
                      <span className="lib-plat-dot" style={{ background: p.accent }} />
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

        <div
          className="lib-plat-strip"
          ref={platStripRef}
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              e.currentTarget.scrollLeft += e.deltaY;
            }
          }}
        >
          {visiblePlatforms.map((p) => {
            const active = p.id === activePlatformId;
            return (
              <button
                key={p.id}
                type="button"
                className={`lib-plat-tab ${active ? 'is-active' : ''}`}
                style={{ '--plat-accent': p.accent } as React.CSSProperties}
                onClick={() => selectPlatform(p.id)}
              >
                <span className="lib-plat-dot" style={{ background: p.accent }} />
                <span className="lib-plat-tab-name">{p.name}</span>
                <span className="lib-plat-tab-count">{p.count}</span>
              </button>
            );
          })}
        </div>

        {platOverflowCount > 0 && (
          <button
            type="button"
            className="lib-plat-stack-badge"
            onClick={() => setPlatformDropdownOpen(true)}
            title="点击展开其余堆叠平台"
          >
            <span className="lib-plat-stack-cards" aria-hidden="true">
              <i />
              <i />
            </span>
            <span>+{platOverflowCount} 平台</span>
          </button>
        )}
      </div>

      {/* 下方游戏工作区外壳：集成筛选栏与右侧融合式 列表/图块 切换标签 */}
      <div className="library-workspace">
        <div className="library-subbar">
          <div className="library-subbar-left">
            <span className="library-subbar-title">
              {currentPlatform?.name || activePlatformId} ({platformGames.length})
            </span>
            {isWebPlayable && <span className="pill-badge synced">支持网页直玩</span>}
            <div className="library-filter-tabs">
              <button
                type="button"
                className={`lib-filter-btn ${bindFilter === 'all' ? 'is-active' : ''}`}
                onClick={() => setBindFilter('all')}
              >
                全部 ({allPlatformGames.length})
              </button>
              <button
                type="button"
                className={`lib-filter-btn ${bindFilter === 'bound' ? 'is-active' : ''}`}
                onClick={() => setBindFilter('bound')}
              >
                已匹配元数据 ({boundCount})
              </button>
              <button
                type="button"
                className={`lib-filter-btn ${bindFilter === 'unbound' ? 'is-active' : ''}`}
                onClick={() => setBindFilter('unbound')}
              >
                未绑定 ({unboundCount})
              </button>
            </div>
            <input
              className="input-field library-filter-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="过滤当前平台游戏..."
            />
          </div>

          <div className="library-subbar-right">
            <div className="lib-mode-dock" role="tablist" aria-label="游戏库视图模式">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'list'}
                className={`lib-mode-tab ${viewMode === 'list' ? 'is-active' : ''}`}
                onClick={() => updateGlobalSettings({ libraryViewMode: 'list' })}
              >
                ☰ 列表式
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'grid'}
                className={`lib-mode-tab ${viewMode === 'grid' ? 'is-active' : ''}`}
                onClick={() => updateGlobalSettings({ libraryViewMode: 'grid' })}
              >
                ⊞ 图块式
              </button>
            </div>
          </div>
        </div>

        {/* 1. 列表式（左侧竖向字母栏 + 列表 | 右侧 Server 风大舞台 + 元数据卡片） */}
        {viewMode === 'list' ? (
          <div className="artbook-split">
            <div className="artbook-list-body">
              <div className="artbook-alpha-bar" aria-label="排序与按字母快速跳转">
                <button
                  type="button"
                  className="artbook-alpha-btn is-dir"
                  title={sortDir === 'asc' ? '当前正序（点击切换倒序）' : '当前倒序（点击切换正序）'}
                  onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                >
                  {sortDir === 'asc' ? '↑' : '↓'}
                </button>
                {alphaOrder.map((lt) => {
                  const count = availableLetterCounts[lt] || 0;
                  const isAct = currentLetter === lt && count > 0;
                  return (
                    <button
                      key={lt}
                      type="button"
                      disabled={count === 0}
                      className={`artbook-alpha-btn ${isAct ? 'is-active' : ''}`}
                      title={count > 0 ? `${lt}（${count} 部）` : `${lt}（0）`}
                      onClick={() => jumpToLetter(lt)}
                    >
                      {lt}
                    </button>
                  );
                })}
              </div>

              <div ref={listRef} className="artbook-list">
                {platformGames.length === 0 && (
                  <div style={{ padding: 24, color: 'var(--text-muted)', textAlign: 'center' }}>
                    当前筛选条件下暂无游戏
                  </div>
                )}
                {platformGames.map((raw) => {
                  const g = getMergedGameDisplay(raw);
                  const active = previewGame?.id === g.id;
                  const lt = getGameLetter(raw);
                  return (
                    <div
                      key={g.id}
                      data-letter={lt}
                      className={`artbook-row ${active ? 'is-active' : ''}`}
                      onClick={() => {
                        setActiveLetter(lt);
                        setSelectedGameId(g.id);
                      }}
                      onDoubleClick={() => launchGame(g.id)}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 700, fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {g.title}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {[g.developer, g.releaseDate || (g.year ? String(g.year) : ''), g.genre]
                            .filter(Boolean)
                            .join(' · ') || `${g.titleEn} · 未绑定元数据`}{' '}
                          · {g.releases.length} 个版本
                        </div>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                        <SyncBadge state={g.syncState} compact />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {previewGame && previewEff ? (
              <div className="artbook-preview">
                {previewFanartBg && (
                  <div
                    className="artbook-preview-fanart"
                    style={{ backgroundImage: `url("${previewFanartBg}")` }}
                  />
                )}

                {/* 上部：对齐 Server 端的大尺寸媒体舞台（Miximage / 3D / 视频切换） */}
                <div className="artbook-stage" ref={stageRef}>
                  {previewGame.media?.wheel && (stageMode !== 'miximage' || !previewGame.media?.miximage) && (
                    <img
                      className="artbook-stage-wheel"
                      src={previewGame.media.wheel}
                      alt={previewGame.title}
                    />
                  )}
                  <div className="artbook-stage-controls">
                    <div className="stage-mode-capsule" role="group" aria-label="右侧媒体模式切换">
                      <button
                        type="button"
                        className={`stage-capsule-btn ${stageMode === 'miximage' ? 'is-active' : ''}`}
                        onClick={() => setStageMode('miximage')}
                      >
                        🖼 Miximages
                      </button>
                      <button
                        type="button"
                        className={`stage-capsule-btn ${stageMode === '3d' ? 'is-active' : ''}`}
                        onClick={() => setStageMode('3d')}
                      >
                        🧊 3D 展示
                      </button>
                      {previewGame.media?.video && (
                        <button
                          type="button"
                          className={`stage-capsule-btn ${stageMode === 'video' ? 'is-active' : ''}`}
                          onClick={() => setStageMode((m) => (m === 'video' ? 'miximage' : 'video'))}
                        >
                          🎬 演示视频
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="artbook-stage-canvas">
                    {stageMode === 'miximage' ? (
                      <img
                        className="artbook-stage-miximage"
                        src={previewVisual}
                        alt={previewGame.title}
                      />
                    ) : stageMode === 'video' && previewGame.media?.video ? (
                      <video
                        key={previewGame.media.video}
                        className="artbook-stage-video"
                        src={previewGame.media.video}
                        controls
                        autoPlay
                        playsInline
                        loop
                      />
                    ) : (
                      <Showcase3D
                        game={previewGame}
                        modelMode={previewEff.modelMode}
                        interactive={true}
                        frameless={true}
                        showRing={false}
                        height={stageHeight}
                      />
                    )}
                  </div>
                </div>

                {/* 下部：对齐 Server 端的质感元数据卡片 */}
                <div className="artbook-meta-card">
                  <div className="artbook-meta-head">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                        <h3 style={{ fontSize: 19, fontWeight: 800 }}>{previewGame.title}</h3>
                        <SyncBadge state={previewGame.syncState} compact />
                      </div>
                      {previewGame.titleEn && previewGame.titleEn !== previewGame.title && (
                        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>
                          {previewGame.titleEn}
                        </div>
                      )}
                    </div>

                    <div className="artbook-meta-actions">
                      <button className="btn-primary btn-sm" onClick={() => launchGame(previewGame.id)}>
                        ▶ 启动游戏
                      </button>
                      <button className="btn-secondary btn-sm" onClick={() => openGameDetail(previewGame.id, 'library-list')}>
                        📖 详情
                      </button>
                      <button className="btn-ghost btn-sm" onClick={() => openGameMenu(previewGame.id, 'menu')}>
                        + 设置
                      </button>
                      {backendOnline && previewGame.syncState !== 'synced' && (
                        <button className="btn-secondary btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [previewGame.id] })}>
                          📥 缓存
                        </button>
                      )}
                      {previewGame.syncState === 'synced' && (
                        <button className="btn-danger btn-sm" onClick={() => removeLocalCopy(previewGame.id)}>
                          🧹 释放
                        </button>
                      )}
                      {backendOnline && !previewGame.scraped && (
                        <button className="btn-ghost btn-sm" onClick={() => scrapeGame(previewGame.id)}>
                          ⚡ 刮削
                        </button>
                      )}
                      {backendOnline && previewGame.releases[0] && (
                        <a
                          className="btn-ghost btn-sm"
                          style={{ textDecoration: 'none' }}
                          href={vitrineClient.getRomDownloadUrl(
                            previewGame.releases[0].id,
                            Boolean(previewGame.releases[0].companionFiles?.length)
                          )}
                          download
                        >
                          ⬇ ROM
                        </a>
                      )}
                    </div>
                  </div>

                  <div className="meta-facts">
                    <span className={`meta-fact-chip ${previewGame.scraped ? 'is-bound' : 'is-unbound'}`}>
                      {previewGame.scraped ? '已绑定元数据' : '未绑定元数据'}
                    </span>
                    {previewGame.developer && <span className="meta-fact-chip">开发: {previewGame.developer}</span>}
                    {previewGame.publisher && <span className="meta-fact-chip">发行: {previewGame.publisher}</span>}
                    {previewGame.releaseDate && <span className="meta-fact-chip">发售: {previewGame.releaseDate}</span>}
                    {previewGame.genre && <span className="meta-fact-chip">类型: {previewGame.genre}</span>}
                    {previewGame.players && <span className="meta-fact-chip">人数: {previewGame.players}</span>}
                    {previewGame.ratingSs && <span className="meta-fact-chip">SS 评分: {previewGame.ratingSs}</span>}
                    {previewGame.ratingGf != null && <span className="meta-fact-chip">GF 评分: {previewGame.ratingGf}</span>}
                    {previewGame.hasSave && <span className="meta-fact-chip">💾 服务端云存档</span>}
                  </div>

                  <p className="artbook-meta-synopsis">
                    {previewGame.synopsis ||
                      (previewGame.scraped
                        ? '该作品已绑定，但服务端暂无文字简介，可点击「+ 设置」手动补充。'
                        : '该作品在服务端处于未绑定状态（尚未匹配 ScreenScraper / GameFAQs），故暂无开发商、发售日与简介；可点击「⚡ 刮削」或在服务端管理台绑定。')}
                  </p>
                </div>
              </div>
            ) : (
              <div className="artbook-preview" style={{ justifyContent: 'center', alignItems: 'center', color: 'var(--text-muted)' }}>
                请在左侧选择一款游戏预览
              </div>
            )}
          </div>
        ) : (
          /* 2. 图块式（左侧竖向字母栏 + 封面比例自适应网格，无右侧大片留白） */
          <div className="library-grid-body">
            <div className="artbook-alpha-bar" aria-label="排序与按字母快速跳转">
              <button
                type="button"
                className="artbook-alpha-btn is-dir"
                title={sortDir === 'asc' ? '当前正序（点击切换倒序）' : '当前倒序（点击切换正序）'}
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              >
                {sortDir === 'asc' ? '↑' : '↓'}
              </button>
              {alphaOrder.map((lt) => {
                const count = availableLetterCounts[lt] || 0;
                const isAct = currentLetter === lt && count > 0;
                return (
                  <button
                    key={lt}
                    type="button"
                    disabled={count === 0}
                    className={`artbook-alpha-btn ${isAct ? 'is-active' : ''}`}
                    title={count > 0 ? `${lt}（${count} 部）` : `${lt}（0）`}
                    onClick={() => jumpToLetter(lt)}
                  >
                    {lt}
                  </button>
                );
              })}
            </div>

            <div className="library-grid-scroll" ref={gridRef}>
              {platformGames.length === 0 ? (
                <div style={{ padding: 36, color: 'var(--text-muted)', textAlign: 'center' }}>
                  当前筛选条件下暂无游戏
                </div>
              ) : (
                <div
                  className={`library-grid-wall density-${gridDensity}`}
                  style={{
                    gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
                    gap: `${gridGap + 4}px ${gridGap}px`,
                  }}
                >
                  {platformGames.map((raw) => {
                    const g = getMergedGameDisplay(raw);
                    const lt = getGameLetter(raw);
                    const cover =
                      g.media?.cover ||
                      g.media?.miximage ||
                      makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
                    const ratio = coverRatios[g.id] ?? getDefaultCoverRatio(g.platformId);
                    const focused = previewGame?.id === g.id;
                    return (
                      <div
                        key={g.id}
                        data-letter={lt}
                        className={`lib-grid-card ${focused ? 'is-active' : ''}`}
                        onClick={() => {
                          setActiveLetter(lt);
                          setSelectedGameId(g.id);
                          openGameDetail(g.id, 'library-list');
                        }}
                      >
                        <div className="lib-grid-cover" style={{ aspectRatio: String(ratio) }}>
                          <img
                            src={cover}
                            alt={g.title}
                            loading="lazy"
                            onLoad={(e) => {
                              const img = e.currentTarget;
                              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                                const ar = Number(
                                  Math.max(0.62, Math.min(1.55, img.naturalWidth / img.naturalHeight)).toFixed(3)
                                );
                                setCoverRatios((prev) =>
                                  prev[g.id] && Math.abs(prev[g.id] - ar) < 0.02 ? prev : { ...prev, [g.id]: ar }
                                );
                              }
                            }}
                          />
                          <div className="lib-grid-hover-bar">
                            <button
                              type="button"
                              className="lib-grid-quick-btn is-play"
                              title="启动游戏"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedGameId(g.id);
                                launchGame(g.id);
                              }}
                            >
                              ▶
                            </button>
                            <button
                              type="button"
                              className="lib-grid-quick-btn"
                              title="独立设置与菜单 (+)"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedGameId(g.id);
                                openGameMenu(g.id, 'menu');
                              }}
                            >
                              ⋯
                            </button>
                          </div>
                        </div>
                        <div className="lib-grid-title" title={g.title}>
                          {g.title}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
