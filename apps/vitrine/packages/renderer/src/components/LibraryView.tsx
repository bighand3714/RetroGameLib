import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { IconSizeTier, LibraryGameItem } from '@vitrine/core';
import { getImageVariantUrl, vitrineClient } from '../api/vitrineClient';
import { useVitrine } from '../store/VitrineContext';
import { sound } from '../utils/audioEngine';
import { makeFallbackCover, makeFallbackFanart } from '../utils/coverArt';
import {
  type VitrineNavEventDetail,
  clearNavFocus,
  focusFirstInScope,
  getCurrentNavFocus,
  getFocusableElements,
  getTopNavScope,
  moveSpatialFocus,
  setNavFocus,
} from '../utils/spatialNav';
import { Icons } from './Icons';
import { MarqueeTitle } from './MarqueeTitle';
import { SyncBadge } from './SyncBadge';
import { RETRO_WASM_CORES } from '../utils/retroWasmCores';
import { triggerBlobDownload } from '../utils/download';
import { useHorizontalDragScroll } from '../utils/horizontalDragScroll';

const Showcase3D = React.lazy(() =>
  import('./Showcase3D').then((m) => ({ default: m.Showcase3D }))
);

/**
 * 游戏库图标墙等面积基准计算：
 * 以 100%（1920px）为锚点，按 100% / 150% / 200% 分段线性平滑提升物理尺寸（1.00× → 1.14× → 1.28×），
 * 避免随浏览器矮屏缩水，也不在 100% 或 200% 时暴涨。
 */
function resolveLibraryGridBase(size: IconSizeTier, viewportWidth: number): { baseEdge: number; gap: number } {
  const b100 = size === 'large' ? 204 : size === 'small' ? 128 : 164;
  const vw = Math.max(320, viewportWidth);
  const zoom = Math.max(1, Math.min(2.2, 1920 / vw));
  const physMul =
    zoom <= 1.5
      ? 1 + (zoom - 1) * 0.28 // 1.00 -> 1.14 (100% -> 150%)
      : 1.14 + (zoom - 1.5) * 0.28; // 1.14 -> 1.28 (150% -> 200%)
  const baseEdge = Math.max(64, Math.round((b100 * physMul) / zoom));
  const gap =
    zoom >= 1.85
      ? size === 'large'
        ? 11
        : size === 'small'
          ? 8
          : 10
      : zoom >= 1.35
        ? size === 'large'
          ? 12
          : size === 'small'
            ? 9
            : 11
        : size === 'large'
          ? 14
          : size === 'small'
            ? 10
            : 12;
  return { baseEdge, gap };
}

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
const LANDSCAPE_PLATFORMS = new Set(['gba', 'n64']);
const TALL_PORTRAIT_PLATFORMS = new Set(['sfc']);

function getDefaultCoverRatio(platformId: string): number {
  if (SQUARE_PLATFORMS.has(platformId)) return 1;
  if (TALL_PORTRAIT_PLATFORMS.has(platformId)) return 0.62;
  if (platformId === 'gba') return 1.45;
  if (LANDSCAPE_PLATFORMS.has(platformId)) return 1.32;
  return 0.72;
}

/** 少数服从多数：从当前平台已加载的真实封面中按 竖/方/横 三桶取主流桶中位数比例。 */
function computeDominantRatio(samples: number[], fallback: number): number {
  if (samples.length < 2) return fallback;
  const portrait: number[] = [];
  const square: number[] = [];
  const landscape: number[] = [];
  for (const r of samples) {
    if (r < 0.88) portrait.push(r);
    else if (r <= 1.12) square.push(r);
    else landscape.push(r);
  }
  let best = portrait;
  if (square.length > best.length) best = square;
  if (landscape.length > best.length) best = landscape;
  if (best.length === 0) return fallback;
  best.sort((a, b) => a - b);
  return best[Math.floor(best.length / 2)];
}

function getGameLetter(g: LibraryGameItem): string {
  const ch = (g.pinyinInitial || g.titleEn?.slice(0, 1) || g.title?.slice(0, 1) || '#').toUpperCase();
  return /[A-Z]/.test(ch) ? ch : '#';
}

/** 图标墙内按实际排版行（而非固定列数）定位上下相邻格子，兼容封面比例不同导致的宽度差异。 */
function findAdjacentGridRowIndex(
  cards: HTMLElement[],
  curIdx: number,
  dir: 'up' | 'down'
): number {
  const curEl = cards[curIdx];
  if (!curEl) return curIdx;
  const curRect = curEl.getBoundingClientRect();
  const curCenter = curRect.left + curRect.width / 2;
  // 图标墙按底部基线对齐（align-items: flex-end），同一排版行的卡片 bottom 相同，
  // 不能按 top 判断（不同比例的封面高度不同、顶部不齐）。
  let targetBottom: number | null = null;
  for (let i = 0; i < cards.length; i++) {
    if (i === curIdx) continue;
    const bottom = cards[i].getBoundingClientRect().bottom;
    if (dir === 'up' ? bottom < curRect.bottom - 8 : bottom > curRect.bottom + 8) {
      if (targetBottom === null || (dir === 'up' ? bottom > targetBottom : bottom < targetBottom)) {
        targetBottom = bottom;
      }
    }
  }
  if (targetBottom === null) return curIdx;
  let bestIdx = curIdx;
  let bestDist = Infinity;
  for (let i = 0; i < cards.length; i++) {
    const r = cards[i].getBoundingClientRect();
    if (Math.abs(r.bottom - targetBottom) > 8) continue;
    const dist = Math.abs(r.left + r.width / 2 - curCenter);
    if (dist < bestDist) {
      bestDist = dist;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function intersectsScrollViewport(rect: DOMRect, viewport: DOMRect): boolean {
  return (
    rect.bottom > viewport.top + 1 &&
    rect.top < viewport.bottom - 1 &&
    rect.right > viewport.left + 1 &&
    rect.left < viewport.right - 1
  );
}

/**
 * 右摇杆只滚动容器、不移动选中项。滚动后如果当前选中格已经完全离开可视区，
 * 下一次方向键应先把光标定位到屏幕上的第一行（按 bottom 找最靠上的一行；
 * 列表模式则是最靠上的可见行），而不是跳回已滚出屏幕的旧选中项。
 */
function findFirstVisibleItemIndex(cards: HTMLElement[], viewport: HTMLElement): number | null {
  const viewportRect = viewport.getBoundingClientRect();
  let firstVisibleRowBottom = Number.POSITIVE_INFINITY;
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (intersectsScrollViewport(rect, viewportRect)) {
      firstVisibleRowBottom = Math.min(firstVisibleRowBottom, rect.bottom);
    }
  }
  if (!Number.isFinite(firstVisibleRowBottom)) return null;
  for (let i = 0; i < cards.length; i++) {
    const rect = cards[i].getBoundingClientRect();
    if (
      Math.abs(rect.bottom - firstVisibleRowBottom) <= 8 &&
      intersectsScrollViewport(rect, viewportRect)
    ) {
      return i;
    }
  }
  return null;
}

export const LibraryView: React.FC = () => {
  const {
    backendOnline,
    dualActive,
    platforms,
    games,
    frontendState,
    selectedPlatformId,
    setSelectedPlatformId,
    libraryBindFilter: bindFilter,
    setLibraryBindFilter: setBindFilter,
    librarySearchQuery: searchQuery,
    setLibrarySearchQuery: setSearchQuery,
    showEmptyPlatforms,
    setShowEmptyPlatforms,
    dualLibraryViewMode,
    setDualLibraryViewMode,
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
    showToast,
  } = useVitrine();

  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [activeLetter, setActiveLetter] = useState<string>('');

  const handleDownloadRom = async (rel: LibraryGameItem['releases'][number]) => {
    const archive = Boolean(rel.companionFiles?.length);
    try {
      showToast('正在准备 ROM 下载...');
      const blob = await vitrineClient.downloadRomArchive(rel.id, archive);
      const baseName = rel.filename || rel.label || rel.id;
      triggerBlobDownload(blob, archive ? `${baseName.replace(/\.[^.]+$/, '')}.zip` : baseName);
    } catch (err: unknown) {
      showToast(`下载 ROM 失败: ${(err as Error).message}`);
    }
  };
  const [libSearchExpanded, setLibSearchExpanded] = useState(false);
  const [platformDropdownOpen, setPlatformDropdownOpen] = useState(false);
  const [stageMode, setStageMode] = useState<'miximage' | '3d' | 'video'>('miximage');
  const [stageHeight, setStageHeight] = useState(320);
  const [gridMetrics, setGridMetrics] = useState<{ shortEdge: number; gap: number; availWidth: number }>({
    shortEdge: 165,
    gap: 14,
    availWidth: 0,
  });
  const [coverRatios, setCoverRatios] = useState<Record<string, number>>({});
  const pendingRatiosRef = useRef<Record<string, number>>({});
  const ratioRafRef = useRef<number | null>(null);

  const queueCoverRatio = useCallback((gameId: string, ar: number) => {
    const prevPending = pendingRatiosRef.current[gameId];
    if (prevPending !== undefined && Math.abs(prevPending - ar) < 0.01) return;
    pendingRatiosRef.current[gameId] = ar;
    if (ratioRafRef.current !== null) return;
    ratioRafRef.current = requestAnimationFrame(() => {
      ratioRafRef.current = null;
      const batch = pendingRatiosRef.current;
      pendingRatiosRef.current = {};
      const keys = Object.keys(batch);
      if (keys.length === 0) return;
      setCoverRatios((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const id of keys) {
          const v = batch[id];
          if (next[id] === undefined || Math.abs(next[id] - v) >= 0.01) {
            next[id] = v;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
  }, []);

  useEffect(() => {
    return () => {
      if (ratioRafRef.current !== null) {
        cancelAnimationFrame(ratioRafRef.current);
        ratioRafRef.current = null;
      }
    };
  }, []);

  const listRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const platStripRef = useRef<HTMLDivElement>(null);
  const dropdownWrapRef = useRef<HTMLDivElement>(null);
  const dropdownMenuRef = useRef<HTMLDivElement>(null);
  const dropdownBtnRef = useRef<HTMLButtonElement>(null);
  const subbarRef = useRef<HTMLDivElement>(null);
  const previewPaneRef = useRef<HTMLDivElement>(null);
  const alphaBarListRef = useRef<HTMLDivElement>(null);
  const alphaBarGridRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const { dragScrollProps: platStripDragProps } = useHorizontalDragScroll<HTMLDivElement>();

  const viewMode = dualActive
    ? dualLibraryViewMode || 'grid'
    : frontendState.global.libraryViewMode || 'list';
  const iconSize = frontendState.global.iconSize;
  const setLibraryViewMode = useCallback(
    (nextMode: 'list' | 'grid') => {
      if (dualActive) {
        setDualLibraryViewMode(nextMode);
      } else {
        updateGlobalSettings({ libraryViewMode: nextMode });
      }
    },
    [dualActive, setDualLibraryViewMode, updateGlobalSettings]
  );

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

  // 紧凑工具栏（放大 ≥140%）下，搜索框折叠为方形图标；点击后在下方弹出搜索框。
  useEffect(() => {
    if (!libSearchExpanded) return;
    const raf = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    const onPointerDown = (ev: PointerEvent) => {
      const targetNode = ev.target as HTMLElement | null;
      if (targetNode?.closest('.lib-search-popover') || targetNode?.closest('.lib-search-toggle')) return;
      setLibSearchExpanded(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [libSearchExpanded]);

  // 切换平台时尽量不滚动平台条：只有选中标签接近左右边缘时才滚动，
  // 并在该侧留出约 1–2 个平台标签的余量，避免每一步都整条平移造成抖动。
  useEffect(() => {
    const strip = platStripRef.current;
    if (!strip) return;
    const activeTab = strip.querySelector<HTMLElement>('.lib-plat-tab.is-active');
    if (!activeTab) return;
    const tabs = Array.from(strip.querySelectorAll<HTMLElement>('.lib-plat-tab'));
    const idx = tabs.indexOf(activeTab);
    const stripRect = strip.getBoundingClientRect();
    const tabRect = activeTab.getBoundingClientRect();
    const neighbor = tabs[idx + 1] || tabs[idx - 1];
    const neighborWidth = neighbor?.getBoundingClientRect().width || tabRect.width;
    // 约一个半标签的余量（上下限避免极小/极大平台名把滚动阈值拉歪）
    const margin = Math.max(22, Math.min(90, neighborWidth + 8));
    const leftEdge = stripRect.left + margin;
    const rightEdge = stripRect.right - margin;
    let targetLeft = strip.scrollLeft;
    if (tabRect.left < leftEdge) {
      targetLeft = strip.scrollLeft - (leftEdge - tabRect.left);
    } else if (tabRect.right > rightEdge) {
      targetLeft = strip.scrollLeft + (tabRect.right - rightEdge);
    }
    if (Math.abs(targetLeft - strip.scrollLeft) > 1) {
      strip.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
    }
  }, [visiblePlatforms, activePlatformId]);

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

  // 图标模式格子尺寸：封面短边遵循设置里的「方块图标大小」，与启动页队列共用同一尺寸口径。
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el || viewMode !== 'grid') return;

    const recalcGrid = () => {
      const vw = window.innerWidth || el.clientWidth;
      const { baseEdge, gap } = resolveLibraryGridBase(iconSize, vw);
      // 左侧（字母快速跳转栏 → 封面）与右侧（封面 → 滚动条）使用严格相同的对称间距，并随封面间隔协调缩放
      const sidePad = Math.max(8, Math.min(14, Math.round(gap * 0.85)));
      el.style.setProperty('--lib-grid-side-pad', `${sidePad}px`);
      const nextAvail = Math.max(240, Math.floor(el.clientWidth - sidePad * 2));
      setGridMetrics((prev) =>
        prev.shortEdge === baseEdge && prev.gap === gap && prev.availWidth === nextAvail
          ? prev
          : { shortEdge: baseEdge, gap, availWidth: nextAvail }
      );
    };

    recalcGrid();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recalcGrid) : null;
    ro?.observe(el);
    window.addEventListener('resize', recalcGrid);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', recalcGrid);
    };
  }, [viewMode, iconSize, platformGames.length]);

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

  // 打开平台下拉菜单时聚焦首个项
  useEffect(() => {
    if (platformDropdownOpen && dropdownMenuRef.current) {
      const raf = requestAnimationFrame(() => {
        if (dropdownMenuRef.current) focusFirstInScope(dropdownMenuRef.current);
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [platformDropdownOpen]);

  // 切换平台或筛选列表变化时，若当前选中游戏不在当前平台内，则自动聚焦当前列表首项
  useEffect(() => {
    if (platformGames.length > 0 && !platformGames.some((g) => g.id === selectedGameId)) {
      setSelectedGameId(platformGames[0].id);
    }
  }, [platformGames, selectedGameId, setSelectedGameId]);

  // 游戏库全键盘与手柄交互：平台切换、列表/图标网格导航、字母栏、右侧舞台操作、视图模式切换
  useEffect(() => {
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail) return;

      if (platformDropdownOpen) {
        if (detail.kind === 'back') {
          ev.preventDefault();
          setPlatformDropdownOpen(false);
          if (dropdownBtnRef.current) setNavFocus(dropdownBtnRef.current, { playSound: false });
        }
        return;
      }

      if (libSearchExpanded && detail.kind === 'back') {
        ev.preventDefault();
        setLibSearchExpanded(false);
        return;
      }

      if (getTopNavScope()) return;

      // R1/R2 或 [ / ] 快速切换上下平台
      if (detail.kind === 'shoulder' && (detail.shoulder === 'r1' || detail.shoulder === 'r2')) {
        if (visiblePlatforms.length > 1) {
          ev.preventDefault();
          const curPIdx = Math.max(
            0,
            visiblePlatforms.findIndex((p) => p.id === activePlatformId)
          );
          const delta = detail.shoulder === 'r1' ? 1 : -1;
          const nextP = visiblePlatforms[(curPIdx + delta + visiblePlatforms.length) % visiblePlatforms.length];
          if (nextP) {
            sound.playSelect();
            setSelectedPlatformId(nextP.id);
            setActiveLetter('');
          }
        }
        return;
      }

      // M / 手柄 X 快速切换 列表 ↔ 图标
      if (detail.kind === 'more') {
        ev.preventDefault();
        sound.playSelect();
        clearNavFocus();
        setLibraryViewMode(viewMode === 'list' ? 'grid' : 'list');
        return;
      }

      // V / R3 切换右侧演示视频 / Miximages
      if (detail.kind === 'video' && viewMode === 'list' && previewGame) {
        ev.preventDefault();
        sound.playSelect();
        if (previewGame.media?.video) {
          setStageMode((m) => (m === 'video' ? 'miximage' : 'video'));
        } else {
          setStageMode((m) => (m === '3d' ? 'miximage' : '3d'));
        }
        return;
      }

      const cur = getCurrentNavFocus();
      const inTopNav = Boolean(cur?.closest('.top-nav'));
      const inPlatBar = Boolean(cur?.closest('.library-platform-bar'));
      const inSubbar = Boolean(cur && subbarRef.current?.contains(cur));
      const inAlpha = Boolean(cur?.closest('.artbook-alpha-bar'));
      const inPreview = Boolean(cur && previewPaneRef.current?.contains(cur));

      const activeAlphaBar = viewMode === 'grid' ? alphaBarGridRef.current : alphaBarListRef.current;

      const focusActiveAlpha = () => {
        if (!activeAlphaBar) return false;
        const target =
          activeAlphaBar.querySelector<HTMLElement>('.artbook-alpha-btn.is-active') ||
          activeAlphaBar.querySelector<HTMLElement>('button:not(:disabled)');
        if (target) {
          setNavFocus(target);
          return true;
        }
        return false;
      };

      const returnToItems = (indexOverride?: number) => {
        clearNavFocus();
        const itemContainer = viewMode === 'grid' ? gridRef.current : listRef.current;
        if (!itemContainer) return;
        const targetId =
          typeof indexOverride === 'number'
            ? platformGames[Math.max(0, Math.min(platformGames.length - 1, indexOverride))]?.id
            : previewGame?.id || platformGames[0]?.id;
        if (targetId) {
          setSelectedGameId(targetId);
          const itemEl = itemContainer.querySelector<HTMLElement>(`[data-game-id="${CSS.escape(targetId)}"]`);
          itemEl?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      };

      if (detail.kind === 'back') {
        if (inAlpha || inPreview || inSubbar || inPlatBar || inTopNav) {
          ev.preventDefault();
          returnToItems();
        }
        return;
      }

      if (detail.kind === 'dir' && detail.dir) {
        if (inTopNav) {
          if (detail.dir === 'down') {
            ev.preventDefault();
            const firstPlat =
              platStripRef.current?.querySelector<HTMLElement>('.lib-plat-tab.is-active') ||
              dropdownBtnRef.current;
            if (firstPlat) setNavFocus(firstPlat);
          }
          return;
        }

        if (inPlatBar) {
          if (detail.dir === 'down') {
            ev.preventDefault();
            const firstSub = subbarRef.current ? getFocusableElements(subbarRef.current)[0] : null;
            if (firstSub) setNavFocus(firstSub);
          } else if (detail.dir === 'left' || detail.dir === 'right') {
            // 与启动页游戏队列一致：左右键直接切换选中项并循环，选中后平台条自动滚动跟随
            if (visiblePlatforms.length > 0) {
              ev.preventDefault();
              const curPIdx = Math.max(
                0,
                visiblePlatforms.findIndex((p) => p.id === activePlatformId)
              );
              const delta = detail.dir === 'right' ? 1 : -1;
              const nextP =
                visiblePlatforms[(curPIdx + delta + visiblePlatforms.length) % visiblePlatforms.length];
              if (nextP) {
                sound.playSelect();
                setSelectedPlatformId(nextP.id);
                setActiveLetter('');
                const nextTab = platStripRef.current?.querySelector<HTMLElement>(
                  `.lib-plat-tab[data-platform-id="${CSS.escape(nextP.id)}"]`
                );
                if (nextTab) setNavFocus(nextTab, { playSound: false, scroll: false });
              }
            }
          } else {
            const moved = moveSpatialFocus(detail.dir);
            if (moved) ev.preventDefault();
          }
          return;
        }

        if (inSubbar) {
          if (detail.dir === 'down' && platformGames.length > 0) {
            ev.preventDefault();
            returnToItems();
          } else if (detail.dir === 'up') {
            ev.preventDefault();
            const platBtn =
              platStripRef.current?.querySelector<HTMLElement>('.lib-plat-tab.is-active') ||
              dropdownBtnRef.current;
            if (platBtn) setNavFocus(platBtn);
          } else {
            const moved = moveSpatialFocus(detail.dir);
            if (moved) ev.preventDefault();
          }
          return;
        }

        if (inAlpha) {
          if (detail.dir === 'right') {
            ev.preventDefault();
            returnToItems();
          } else if (detail.dir === 'up' || detail.dir === 'down') {
            ev.preventDefault();
            moveSpatialFocus(detail.dir, activeAlphaBar);
          }
          return;
        }

        if (inPreview && previewPaneRef.current) {
          if (detail.dir === 'left') {
            const movedLeft = moveSpatialFocus('left', previewPaneRef.current);
            if (!movedLeft) {
              ev.preventDefault();
              returnToItems();
            } else {
              ev.preventDefault();
            }
          } else if (detail.dir === 'up') {
            const movedUp = moveSpatialFocus('up', previewPaneRef.current);
            if (!movedUp) {
              ev.preventDefault();
              const modeBtn = subbarRef.current?.querySelector<HTMLElement>('.lib-mode-btn');
              if (modeBtn) setNavFocus(modeBtn);
            } else {
              ev.preventDefault();
            }
          } else {
            const moved = moveSpatialFocus(detail.dir, previewPaneRef.current);
            if (moved) ev.preventDefault();
          }
          return;
        }

        // 当前位于主列表 / 主图标区域
        if (platformGames.length === 0) {
          if (detail.dir === 'up') {
            ev.preventDefault();
            const firstSub = subbarRef.current ? getFocusableElements(subbarRef.current)[0] : null;
            if (firstSub) setNavFocus(firstSub);
          }
          return;
        }

        const curIdx = Math.max(
          0,
          platformGames.findIndex((g) => g.id === (previewGame?.id || selectedGameId))
        );

        // 右摇杆滚动不改变 selectedGameId。如果选中卡片已经滚出可视区，
        // 第一次方向键先把光标落到“屏幕上的第一行”，消费掉这次按键；
        // 之后的方向键再从新位置正常上下左右移动。
        const itemScroll = viewMode === 'grid' ? gridRef.current : listRef.current;
        const itemCards = Array.from(
          itemScroll?.querySelectorAll<HTMLElement>(
            viewMode === 'grid'
              ? '.lib-grid-card[data-game-id]'
              : '.artbook-row[data-game-id]'
          ) || []
        );
        const activeDomIdx = itemCards.findIndex((card) => card.dataset.gameId === previewGame?.id);
        if (
          itemScroll &&
          activeDomIdx >= 0 &&
          !intersectsScrollViewport(
            itemCards[activeDomIdx].getBoundingClientRect(),
            itemScroll.getBoundingClientRect()
          )
        ) {
          const firstVisibleIdx = findFirstVisibleItemIndex(itemCards, itemScroll);
          if (firstVisibleIdx !== null && firstVisibleIdx !== activeDomIdx) {
            ev.preventDefault();
            sound.playSelect();
            returnToItems(firstVisibleIdx);
            return;
          }
        }

        if (viewMode === 'list') {
          if (detail.dir === 'up') {
            ev.preventDefault();
            if (curIdx > 0) {
              sound.playSelect();
              returnToItems(curIdx - 1);
            } else {
              const firstSub = subbarRef.current ? getFocusableElements(subbarRef.current)[0] : null;
              if (firstSub) setNavFocus(firstSub);
            }
            return;
          }
          if (detail.dir === 'down') {
            ev.preventDefault();
            if (curIdx < platformGames.length - 1) {
              sound.playSelect();
              returnToItems(curIdx + 1);
            }
            return;
          }
          if (detail.dir === 'left') {
            ev.preventDefault();
            focusActiveAlpha();
            return;
          }
          if (detail.dir === 'right' && previewPaneRef.current) {
            ev.preventDefault();
            const primaryAction =
              previewPaneRef.current.querySelector<HTMLElement>('.artbook-meta-actions button') ||
              previewPaneRef.current.querySelector<HTMLElement>('button, a[href]');
            if (primaryAction) setNavFocus(primaryAction);
            return;
          }
        } else {
          // 图标模式 2D 网格：封面按自身比例展示、各行格子宽度不一，按实际排版行导航
          const cards = Array.from(
            gridRef.current?.querySelectorAll<HTMLElement>('.lib-grid-card[data-game-id]') || []
          );
          const domIdx = cards.findIndex((c) => c.dataset.gameId === previewGame?.id);
          const activeIdx = domIdx >= 0 ? domIdx : curIdx;
          if (detail.dir === 'left') {
            ev.preventDefault();
            const curRect = cards[activeIdx]?.getBoundingClientRect();
            const prevRect = cards[activeIdx - 1]?.getBoundingClientRect();
            const sameRow = Boolean(curRect && prevRect && Math.abs(curRect.bottom - prevRect.bottom) < 8);
            if (!sameRow) {
              focusActiveAlpha();
            } else {
              sound.playSelect();
              returnToItems(activeIdx - 1);
            }
            return;
          }
          if (detail.dir === 'right') {
            ev.preventDefault();
            if (activeIdx < cards.length - 1) {
              sound.playSelect();
              returnToItems(activeIdx + 1);
            }
            return;
          }
          if (detail.dir === 'up') {
            ev.preventDefault();
            const nextIdx = findAdjacentGridRowIndex(cards, activeIdx, 'up');
            if (nextIdx === activeIdx) {
              const firstSub = subbarRef.current ? getFocusableElements(subbarRef.current)[0] : null;
              if (firstSub) setNavFocus(firstSub);
            } else {
              sound.playSelect();
              returnToItems(nextIdx);
            }
            return;
          }
          if (detail.dir === 'down') {
            ev.preventDefault();
            const nextIdx = findAdjacentGridRowIndex(cards, activeIdx, 'down');
            if (nextIdx !== activeIdx) {
              sound.playSelect();
              returnToItems(nextIdx);
            }
            return;
          }
        }
        return;
      }

      if (detail.kind === 'confirm') {
        if (!inTopNav && !inPlatBar && !inSubbar && !inAlpha && !inPreview && previewGame) {
          ev.preventDefault();
          launchGame(previewGame.id);
        }
      }
    };

    window.addEventListener('vitrine:nav', onNav);
    return () => window.removeEventListener('vitrine:nav', onNav);
  }, [
    platformDropdownOpen,
    libSearchExpanded,
    visiblePlatforms,
    activePlatformId,
    setSelectedPlatformId,
    viewMode,
    setLibraryViewMode,
    previewGame,
    platformGames,
    selectedGameId,
    setSelectedGameId,
    launchGame,
  ]);

  const previewVisual =
    previewGame?.media?.miximage ||
    previewGame?.media?.cover ||
    (previewGame ? makeFallbackCover(previewGame.title, previewGame.titleEn, previewGame.platformShort, previewGame.accent) : '');

  // 图标墙等面积 + 少数服从多数 + 全局统一微调排版：
  // 1) 统计当前平台已加载真实封面的主流比例 dominantRatio（无封面/未加载游戏自动跟随主流比例，零闪烁且贴合真实图库）；
  // 2) width = B * sqrt(r), height = B / sqrt(r)，若少数异形封面的高度超过主流高度 H_dom，则等比限高至 H_dom（不裁切、不变形）；
  // 3) 全局 scale 仅在 [0.97, 1.05] 微调，优先靠浮动行内间隔 [minGap, maxGap] 贴满右侧，保证 100%/150%/200% 三档观感准确；
  // 4) 全墙共享同一个 scale，相同长宽比的封面在不同行之间显示宽高完全一致。
  const gridLayout = useMemo(() => {
    const B = gridMetrics.shortEdge;
    const G = gridMetrics.gap;
    const availW = gridMetrics.availWidth;
    const fallbackRatio = getDefaultCoverRatio(activePlatformId);
    const realSamples: number[] = [];
    for (const raw of platformGames) {
      const hasRealCover = Boolean(raw.media?.cover || raw.media?.miximage);
      const r = coverRatios[raw.id];
      if (hasRealCover && r !== undefined) realSamples.push(r);
    }
    const dominantRatio = computeDominantRatio(realSamples, fallbackRatio);
    const dominantHeight = B / Math.sqrt(dominantRatio);

    const cardRatios = platformGames.map((raw) => {
      const hasRealCover = Boolean(raw.media?.cover || raw.media?.miximage);
      return hasRealCover && coverRatios[raw.id] !== undefined ? coverRatios[raw.id] : dominantRatio;
    });
    const baseWidths = cardRatios.map((r) => {
      const naturalH = B / Math.sqrt(r);
      // 少数异形封面高度不得超过多数封面主流高度，超出时按原比例等比缩小
      const cappedH = Math.min(naturalH, dominantHeight);
      return cappedH * r;
    });

    if (!availW || platformGames.length === 0) {
      return {
        cardWidths: baseWidths.map((w) => Math.max(1, Math.round(w))),
        cardRatios,
        rows: platformGames.length
          ? [{ indices: platformGames.map((_, i) => i), gap: G, isFlush: false }]
          : [],
        rowGap: G + 6,
      };
    }

    const minGap = Math.max(6, Math.round(G * 0.6));
    const maxGap = Math.min(30, Math.max(G + 12, Math.round(G * 2.0)));

    const packAtScale = (scale: number) => {
      const widths = baseWidths.map((bw) => Math.max(1, Math.round(bw * scale)));
      const rows: { indices: number[]; sumW: number }[] = [];
      let cur: number[] = [];
      let sumW = 0;
      for (let i = 0; i < widths.length; i++) {
        const w = widths[i];
        const neededW = cur.length === 0 ? w : sumW + w + cur.length * minGap;
        if (cur.length > 0 && neededW > availW) {
          rows.push({ indices: cur, sumW });
          cur = [i];
          sumW = w;
        } else {
          cur.push(i);
          sumW += w;
        }
      }
      if (cur.length > 0) rows.push({ indices: cur, sumW });
      return { widths, rows };
    };

    const initial = packAtScale(1);
    let bestScale = 1;
    if (initial.rows.length > 1) {
      let bestScore = Infinity;
      for (let s = 97; s <= 105; s += 1) {
        const scale = s / 100;
        const { rows } = packAtScale(scale);
        const fullRows = rows.slice(0, -1);
        if (fullRows.length === 0) continue;
        let maxDev = 0;
        let sumDev = 0;
        let overflowPenalty = 0;
        for (const r of fullRows) {
          const k = r.indices.length;
          if (k < 2) {
            overflowPenalty += 60;
            continue;
          }
          const exactGap = (availW - r.sumW) / (k - 1);
          if (exactGap > maxGap) {
            overflowPenalty += (exactGap - maxGap) * 4 + 40;
          } else if (exactGap < minGap) {
            overflowPenalty += (minGap - exactGap) * 6 + 60;
          }
          const dev = Math.abs(exactGap - G);
          if (dev > maxDev) maxDev = dev;
          sumDev += dev;
        }
        const avgDev = sumDev / fullRows.length;
        const score = maxDev + avgDev * 0.4 + Math.abs(scale - 1) * 18 + overflowPenalty;
        if (score < bestScore) {
          bestScore = score;
          bestScale = scale;
        }
      }
    }

    const chosen = packAtScale(bestScale);
    const fullGaps: number[] = [];
    for (let i = 0; i < chosen.rows.length - 1; i++) {
      const r = chosen.rows[i];
      if (r.indices.length >= 2) {
        fullGaps.push((availW - r.sumW) / (r.indices.length - 1));
      }
    }
    const avgGap = fullGaps.length
      ? fullGaps.reduce((acc, v) => acc + v, 0) / fullGaps.length
      : G;

    const rows = chosen.rows.map((r, rowIdx) => {
      const isLast = rowIdx === chosen.rows.length - 1;
      const k = r.indices.length;
      if (k < 2) {
        return { indices: r.indices, gap: G, isFlush: false };
      }
      const exactGap = (availW - r.sumW) / (k - 1);
      if (!isLast) {
        if (exactGap <= maxGap + 4) {
          return { indices: r.indices, gap: exactGap, isFlush: true };
        }
        return { indices: r.indices, gap: Math.min(maxGap, exactGap), isFlush: false };
      }
      // 最后一行若刚好能自然铺满也贴齐右缘，否则按上方平均间隔左对齐
      if (exactGap >= minGap && exactGap <= maxGap) {
        return { indices: r.indices, gap: exactGap, isFlush: true };
      }
      return { indices: r.indices, gap: Math.max(minGap, Math.min(maxGap, Math.round(avgGap))), isFlush: false };
    });

    return {
      cardWidths: chosen.widths,
      cardRatios,
      rows,
      rowGap: Math.round(G * bestScale) + 6,
    };
  }, [activePlatformId, platformGames, coverRatios, gridMetrics]);

  return (
    <div className="library-shell">
      {/* 双屏模式下平台标签栏与工具按钮全部下移到下屏顶部；单屏保留单行筛选条 */}
      {!dualActive && (
      <div className="library-topbar">
        <div className="library-platform-bar">
          <div className="lib-plat-dropdown-wrap" ref={dropdownWrapRef}>
            <button
              ref={dropdownBtnRef}
              type="button"
              className={`lib-plat-dropdown-btn ${platformDropdownOpen ? 'is-open' : ''}`}
              onClick={() => setPlatformDropdownOpen((v) => !v)}
              title={`选择游戏平台（当前：${currentPlatform?.name || activePlatformId}）`}
              aria-expanded={platformDropdownOpen}
            >
              <span
                className="lib-plat-dropdown-name"
                style={
                  {
                    '--plat-name-scale': String(
                      1 / Math.max(1, (currentPlatform?.name || activePlatformId || '').length)
                    ),
                  } as React.CSSProperties
                }
              >
                {currentPlatform?.name || activePlatformId}
              </span>
              <span className="lib-plat-dropdown-count" style={{ color: 'var(--text-muted)', fontWeight: 600 }}>
                ({platformGames.length})
              </span>
              <Icons.ChevronDown size={13} />
            </button>

            {platformDropdownOpen && (
              <div ref={dropdownMenuRef} className="lib-plat-dropdown-menu" role="menu" data-nav-scope="popover">
                <div className="lib-plat-dropdown-head">
                  <span>游戏平台 ({visiblePlatforms.length})</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-muted)', cursor: 'pointer' }}>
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
                      title="刷新目录"
                      aria-label="刷新目录"
                    >
                      <Icons.Refresh size={13} />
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
                        onClick={() => selectPlatform(p.id)}
                      >
                        <span className="lib-plat-dot" style={{ background: active ? '#ffffff' : 'rgba(255,255,255,0.28)' }} />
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
            {...platStripDragProps}
          >
            {visiblePlatforms.map((p) => {
              const active = p.id === activePlatformId;
              return (
                <button
                  key={p.id}
                  type="button"
                  data-platform-id={p.id}
                  className={`lib-plat-tab ${active ? 'is-active' : ''}`}
                  onClick={() => selectPlatform(p.id)}
                  title={`${p.name} (${p.count})`}
                >
                  {p.short || p.name}
                </button>
              );
            })}
          </div>
        </div>

        <div className="library-controls-right" ref={subbarRef}>
          <div className="library-filter-tabs">
            <button
              type="button"
              className={`lib-filter-btn ${bindFilter === 'all' ? 'is-active' : ''}`}
              onClick={() => setBindFilter('all')}
            >
              全部
            </button>
            <button
              type="button"
              className={`lib-filter-btn ${bindFilter === 'bound' ? 'is-active' : ''}`}
              onClick={() => setBindFilter('bound')}
              title={`已匹配元数据 (${boundCount})`}
            >
              已匹配
            </button>
            <button
              type="button"
              className={`lib-filter-btn ${bindFilter === 'unbound' ? 'is-active' : ''}`}
              onClick={() => setBindFilter('unbound')}
              title={`未匹配元数据 (${unboundCount})`}
            >
              未绑定
            </button>
          </div>

          <select
            className="lib-filter-select"
            value={bindFilter}
            onChange={(e) => setBindFilter(e.target.value as 'all' | 'bound' | 'unbound')}
            title="筛选当前平台作品"
            aria-label="筛选当前平台作品"
          >
            <option value="all">全部</option>
            <option value="bound">已匹配</option>
            <option value="unbound">未匹配</option>
          </select>

          <button
            type="button"
            className={`lib-search-toggle ${libSearchExpanded ? 'is-open' : ''} ${searchQuery ? 'has-query' : ''}`}
            onClick={() => setLibSearchExpanded((v) => !v)}
            title="搜索当前平台"
            aria-label="搜索当前平台"
            aria-expanded={libSearchExpanded}
          >
            <Icons.Search size={14} />
          </button>
          {libSearchExpanded && (
            <div className="lib-search-popover" role="search">
              <span className="lib-search-icon">
                <Icons.Search size={13} />
              </span>
              <input
                ref={searchInputRef}
                className="input-field library-filter-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="过滤当前平台..."
                aria-label="过滤当前平台"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="lib-search-clear"
                  onClick={() => setSearchQuery('')}
                  aria-label="清空搜索"
                  title="清空搜索"
                >
                  <Icons.Close size={12} />
                </button>
              )}
            </div>
          )}

          <div className="lib-search-box">
            <span className="lib-search-icon">
              <Icons.Search size={13} />
            </span>
            <input
              className="input-field library-filter-input"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="过滤当前平台..."
            />
          </div>

          <div className="lib-view-toggle" role="tablist" aria-label="游戏库视图模式">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'list'}
              className={`lib-mode-btn ${viewMode === 'list' ? 'is-active' : ''}`}
              onClick={() => setLibraryViewMode('list')}
              title="列表视图"
              aria-label="列表视图"
            >
              <Icons.List size={13} />
              <span>列表</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'grid'}
              className={`lib-mode-btn ${viewMode === 'grid' ? 'is-active' : ''}`}
              onClick={() => setLibraryViewMode('grid')}
              title="图标视图"
              aria-label="图标视图"
            >
              <Icons.Grid size={13} />
              <span>图标</span>
            </button>
          </div>
        </div>
      </div>
      )}

      {/* 下方游戏工作区 */}
      <div className="library-workspace">
        {viewMode === 'list' ? (
          <div className="artbook-split">
            <div className="artbook-list-body">
              <div className="artbook-alpha-bar" ref={alphaBarListRef} aria-label="排序与按字母快速跳转">
                <button
                  type="button"
                  className="artbook-alpha-btn is-dir"
                  title={sortDir === 'asc' ? '当前正序（点击切换倒序）' : '当前倒序（点击切换正序）'}
                  onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                >
                  {sortDir === 'asc' ? <Icons.ArrowUp size={11} /> : <Icons.ArrowDown size={11} />}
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

              <div ref={listRef} className="artbook-list vitrine-scroll">
                {platformGames.length === 0 && (
                  <div style={{ padding: 24, color: 'var(--text-muted)', textAlign: 'center', fontSize: 13 }}>
                    当前筛选条件下暂无游戏
                  </div>
                )}
                {platformGames.map((raw) => {
                  const g = getMergedGameDisplay(raw);
                  const active = previewGame?.id === g.id;
                  const lt = getGameLetter(raw);
                  const yearLabel = g.releaseDate?.slice(0, 4) || (g.year ? String(g.year) : '—');
                  return (
                    <div
                      key={g.id}
                      data-game-id={g.id}
                      data-letter={lt}
                      className={`artbook-row ${active ? 'is-active' : ''}`}
                      onClick={() => {
                        clearNavFocus();
                        setActiveLetter(lt);
                        setSelectedGameId(g.id);
                      }}
                      onDoubleClick={() => launchGame(g.id)}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <MarqueeTitle
                          text={g.title}
                          active={active}
                          className="artbook-row-title"
                        />
                        <div style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 }}>
                          {[g.developer, g.genre].filter(Boolean).join(' · ') || g.titleEn || g.platformShort}
                        </div>
                      </div>
                      <span className="artbook-row-year">{yearLabel}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            {previewGame && previewEff ? (
              <div className="artbook-preview" ref={previewPaneRef}>
                <div className="artbook-stage" ref={stageRef}>
                  {previewGame.media?.wheel && (stageMode !== 'miximage' || !previewGame.media?.miximage) && (
                    <img
                      className="artbook-stage-wheel"
                      src={getImageVariantUrl(previewGame.media.wheel, 'card') || previewGame.media.wheel}
                      alt={previewGame.title}
                      decoding="async"
                    />
                  )}
                  <div className="artbook-stage-controls">
                    <div className="stage-mode-capsule" role="group" aria-label="右侧媒体模式切换">
                      <button
                        type="button"
                        className={`stage-capsule-btn ${stageMode === 'miximage' ? 'is-active' : ''}`}
                        onClick={() => setStageMode('miximage')}
                      >
                        <Icons.Image size={12} />
                        <span>Miximage</span>
                      </button>
                      <button
                        type="button"
                        className={`stage-capsule-btn ${stageMode === '3d' ? 'is-active' : ''}`}
                        onClick={() => setStageMode('3d')}
                      >
                        <Icons.Box size={12} />
                        <span>3D 展台</span>
                      </button>
                      {previewGame.media?.video && (
                        <button
                          type="button"
                          className={`stage-capsule-btn ${stageMode === 'video' ? 'is-active' : ''}`}
                          onClick={() => setStageMode((m) => (m === 'video' ? 'miximage' : 'video'))}
                        >
                          <Icons.Film size={12} />
                          <span>演示视频</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="artbook-stage-canvas">
                    {stageMode === 'miximage' ? (
                      <img
                        className="artbook-stage-miximage"
                        src={getImageVariantUrl(previewVisual, 'card') || previewVisual}
                        alt={previewGame.title}
                        decoding="async"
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
                      <React.Suspense fallback={null}>
                        <Showcase3D
                          game={previewGame}
                          modelMode={previewEff.modelMode}
                          interactive={true}
                          frameless={true}
                          showRing={false}
                          spatialBg={false}
                          height={stageHeight}
                        />
                      </React.Suspense>
                    )}
                  </div>
                </div>

                <div className="artbook-meta-card">
                  <div className="artbook-meta-head">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <h3 style={{ fontSize: 18, fontWeight: 800 }}>{previewGame.title}</h3>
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
                        <Icons.Play size={12} fill="currentColor" />
                        <span>启动游戏</span>
                      </button>
                      <button className="btn-secondary btn-sm" onClick={() => openGameDetail(previewGame.id, 'library-list')}>
                        <Icons.BookOpen size={12} />
                        <span>详情</span>
                      </button>
                      {backendOnline && previewGame.syncState !== 'synced' && (
                        <button className="btn-ghost btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [previewGame.id] })} title="缓存到本地">
                          <Icons.Download size={12} />
                        </button>
                      )}
                      {previewGame.syncState === 'synced' && (
                        <button className="btn-ghost btn-sm" onClick={() => removeLocalCopy(previewGame.id)} title="释放本地缓存">
                          <Icons.Trash size={12} />
                        </button>
                      )}
                      {backendOnline && !previewGame.scraped && (
                        <button className="btn-ghost btn-sm" onClick={() => scrapeGame(previewGame.id)} title="刮削元数据">
                          <Icons.Zap size={12} />
                        </button>
                      )}
                      {backendOnline && previewGame.releases[0] && (
                        <button
                          className="btn-ghost btn-sm"
                          onClick={() => handleDownloadRom(previewGame.releases[0])}
                          title="下载 ROM"
                        >
                          <Icons.HardDrive size={12} />
                        </button>
                      )}
                      <button
                        className="btn-circle-more is-sm"
                        onClick={(e) => openGameMenu(previewGame.id, 'menu', e.currentTarget)}
                        title="更多操作与设置"
                        aria-label="更多操作"
                      >
                        <Icons.More size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="meta-facts">
                    {previewGame.developer && <span className="meta-fact-chip">{previewGame.developer}</span>}
                    {previewGame.releaseDate && <span className="meta-fact-chip">{previewGame.releaseDate}</span>}
                    {previewGame.genre && <span className="meta-fact-chip">{previewGame.genre}</span>}
                    {previewGame.players && <span className="meta-fact-chip">{previewGame.players}</span>}
                    <span className="meta-fact-chip">{previewGame.releases.length} 版本</span>
                    {previewGame.ratingSs && <span className="meta-fact-chip">SS {previewGame.ratingSs}</span>}
                    {previewGame.ratingGf != null && <span className="meta-fact-chip">GF {previewGame.ratingGf}</span>}
                  </div>

                  {previewGame.synopsis && (
                    <p className="artbook-meta-synopsis">{previewGame.synopsis}</p>
                  )}
                </div>
              </div>
            ) : (
              <div className="artbook-preview" style={{ justifyContent: 'center', alignItems: 'center', color: 'var(--text-muted)' }}>
                请在左侧选择一款游戏预览
              </div>
            )}
          </div>
        ) : (
          <div className="library-grid-body">
            <div className="artbook-alpha-bar" ref={alphaBarGridRef} aria-label="排序与按字母快速跳转">
              <button
                type="button"
                className="artbook-alpha-btn is-dir"
                title={sortDir === 'asc' ? '当前正序（点击切换倒序）' : '当前倒序（点击切换正序）'}
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              >
                {sortDir === 'asc' ? <Icons.ArrowUp size={11} /> : <Icons.ArrowDown size={11} />}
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

            <div className="library-grid-scroll vitrine-scroll" ref={gridRef}>
              {platformGames.length === 0 ? (
                <div style={{ padding: 36, color: 'var(--text-muted)', textAlign: 'center', fontSize: 13 }}>
                  当前筛选条件下暂无游戏
                </div>
              ) : (
                <div
                  className={`library-grid-wall size-${iconSize}`}
                  style={{ gap: `${gridLayout.rowGap}px` }}
                >
                  {gridLayout.rows.map((row, rowIdx) => (
                    <div
                      key={rowIdx}
                      className={`lib-grid-row ${row.isFlush ? 'is-flush' : ''}`}
                      style={row.isFlush ? undefined : { columnGap: `${row.gap}px` }}
                    >
                      {row.indices.map((idx) => {
                        const raw = platformGames[idx];
                        const g = getMergedGameDisplay(raw);
                        const lt = getGameLetter(raw);
                        const hasRealCover = Boolean(g.media?.cover || g.media?.miximage);
                        const cover = hasRealCover
                          ? getImageVariantUrl(g.media?.cover || g.media?.miximage, 'thumb') || g.media?.cover || g.media?.miximage!
                          : makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
                        const ratio = gridLayout.cardRatios[idx] ?? getDefaultCoverRatio(g.platformId);
                        const focused = previewGame?.id === g.id;
                        const cardWidth =
                          gridLayout.cardWidths[idx] ?? Math.round(gridMetrics.shortEdge * Math.sqrt(ratio));
                        return (
                          <div
                            key={g.id}
                            data-game-id={g.id}
                            data-letter={lt}
                            className={`lib-grid-card ${focused ? 'is-active' : ''}`}
                            style={{ width: `${cardWidth}px` }}
                            onClick={() => {
                              clearNavFocus();
                              setActiveLetter(lt);
                              setSelectedGameId(g.id);
                              if (!dualActive || focused) {
                                openGameDetail(g.id, 'library-list');
                              }
                            }}
                          >
                            <div className="lib-grid-cover" style={{ aspectRatio: String(ratio) }}>
                              <img
                                src={cover}
                                alt={g.title}
                                loading="lazy"
                                decoding="async"
                                onLoad={(e) => {
                                  if (!hasRealCover) return;
                                  const img = e.currentTarget;
                                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                                    const rawAr = Math.max(0.62, Math.min(1.55, img.naturalWidth / img.naturalHeight));
                                    // 按 0.02 量化长宽比，并通过 rAF 合并批量更新，避免多图并发加载时连续重排
                                    const ar = Number((Math.round(rawAr * 50) / 50).toFixed(2));
                                    queueCoverRatio(g.id, ar);
                                  }
                                }}
                              />
                              <div className="lib-grid-hover-bar">
                                <button
                                  type="button"
                                  className="lib-grid-quick-btn is-play"
                                  title="启动游戏"
                                  aria-label="启动游戏"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedGameId(g.id);
                                    launchGame(g.id);
                                  }}
                                >
                                  <Icons.Play size={13} fill="currentColor" />
                                </button>
                                <button
                                  type="button"
                                  className="lib-grid-quick-btn"
                                  title="独立设置与菜单 (+)"
                                  aria-label="更多操作"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedGameId(g.id);
                                    openGameMenu(g.id, 'menu', e.currentTarget);
                                  }}
                                >
                                  <Icons.More size={14} />
                                </button>
                              </div>
                            </div>
                            <MarqueeTitle
                              text={g.title}
                              active={focused}
                              className="lib-grid-title"
                            />
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
