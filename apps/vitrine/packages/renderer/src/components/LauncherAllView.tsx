import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useVitrine } from '../store/VitrineContext';
import { getImageVariantUrl } from '../api/vitrineClient';
import { makeFallbackCover } from '../utils/coverArt';
import { fitTileColumns, resolveTileMetrics } from '../utils/tileSizing';
import {
  type VitrineNavEventDetail,
  clearNavFocus,
  getCurrentNavFocus,
  getTopNavScope,
  moveSpatialFocus,
  setNavFocus,
} from '../utils/spatialNav';
import { GameMoreButton } from './GameMoreButton';
import { Icons } from './Icons';
import { MarqueeTitle } from './MarqueeTitle';
import { SyncBadge } from './SyncBadge';

export const LauncherAllView: React.FC = () => {
  const {
    launcherGames,
    selectedGameId,
    setSelectedGameId,
    setRoute,
    getGameConfig,
    getMergedGameDisplay,
    launchGame,
    openGameDetail,
    clearLauncherByRule,
    confirmAction,
    frontendState,
  } = useVitrine();

  const [query, setQuery] = useState('');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [gridLayout, setGridLayout] = useState<{ cols: number; gap: number } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const iconSize = frontendState.global.iconSize;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return launcherGames;
    return launcherGames.filter((g) => {
      const m = getMergedGameDisplay(g);
      return `${m.title} ${m.titleEn} ${m.platformShort} ${m.developer}`.toLowerCase().includes(q);
    });
  }, [launcherGames, query, getMergedGameDisplay]);

  const handleConditionClear = async (rule: 'lt10' | 'after50' | 'all', desc: string) => {
    const ok = await confirmAction(
      `确认执行条件清除【${desc}】吗？仅从启动页移除，不会删除 ROM 文件。`,
      '启动页批量清理'
    );
    if (!ok) return;
    await clearLauncherByRule(rule);
  };

  // 「启动页全部」页的方格短边同样遵循设置里的「方块图标大小」，
  // 与启动页队列共用 resolveTileMetrics 的尺寸口径，随窗口宽度自适应铺满整行。
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const recalc = () => {
      const style = getComputedStyle(el);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const availW = Math.max(240, el.clientWidth - padX);
      const metrics = resolveTileMetrics(iconSize, availW, window.innerHeight || 900, window.innerWidth || availW);
      const cols = fitTileColumns(availW, metrics);
      setGridLayout((prev) =>
        prev && prev.cols === cols && prev.gap === metrics.gap
          ? prev
          : { cols, gap: metrics.gap }
      );
    };
    recalc();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recalc) : null;
    ro?.observe(el);
    window.addEventListener('resize', recalc);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', recalc);
    };
  }, [iconSize, filtered.length]);

  // 确保进入「全部」页后默认选中首张或当前已选中的真实游戏卡，便于方向键与手柄直接导航
  useEffect(() => {
    if (filtered.length > 0 && !filtered.some((g) => g.id === selectedGameId)) {
      setSelectedGameId(filtered[0].id);
    }
  }, [filtered, selectedGameId, setSelectedGameId]);

  // 键盘与手柄 2D 网格/工具栏交互
  useEffect(() => {
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail || getTopNavScope()) return;

      const cur = getCurrentNavFocus();
      const inTopNav = Boolean(cur?.closest('.top-nav'));
      const inToolbar = Boolean(cur && toolbarRef.current?.contains(cur));
      const cards = gridRef.current
        ? Array.from(gridRef.current.querySelectorAll<HTMLElement>('.launcher-all-card[data-game-id]'))
        : [];
      const curIdx = Math.max(
        0,
        cards.findIndex((c) => c.dataset.gameId === selectedGameId)
      );

      if (detail.kind === 'dir' && detail.dir) {
        if (inTopNav) {
          if (detail.dir === 'down') {
            ev.preventDefault();
            const firstTool = toolbarRef.current?.querySelector<HTMLElement>('button, input');
            if (firstTool) setNavFocus(firstTool);
          }
          return;
        }

        if (inToolbar) {
          if (detail.dir === 'down' && cards.length > 0) {
            ev.preventDefault();
            clearNavFocus();
            const targetCard = cards[curIdx] || cards[0];
            setSelectedGameId(targetCard.dataset.gameId || '');
            targetCard.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          } else {
            const moved = moveSpatialFocus(detail.dir);
            if (moved) ev.preventDefault();
          }
          return;
        }

        if (cards.length > 0) {
          ev.preventDefault();
          const activeCard = cards[curIdx];
          if (!activeCard) return;
          const activeRect = activeCard.getBoundingClientRect();
          // 依据首行 Y 坐标动态统计当前列数
          const firstTop = cards[0].getBoundingClientRect().top;
          const cols = Math.max(
            1,
            cards.filter((c) => Math.abs(c.getBoundingClientRect().top - firstTop) < 12).length
          );

          let nextIdx = curIdx;
          if (detail.dir === 'right') {
            nextIdx = Math.min(cards.length - 1, curIdx + 1);
          } else if (detail.dir === 'left') {
            nextIdx = Math.max(0, curIdx - 1);
          } else if (detail.dir === 'down') {
            nextIdx = Math.min(cards.length - 1, curIdx + cols);
          } else if (detail.dir === 'up') {
            if (curIdx < cols) {
              // 首行继续向上进入顶部工具栏，对齐列位置
              const cx = activeRect.left + activeRect.width / 2;
              const toolBtns = toolbarRef.current
                ? Array.from(toolbarRef.current.querySelectorAll<HTMLElement>('button, input'))
                : [];
              if (toolBtns.length > 0) {
                let best = toolBtns[0];
                let bestDist = Infinity;
                toolBtns.forEach((b) => {
                  const r = b.getBoundingClientRect();
                  const d = Math.abs(r.left + r.width / 2 - cx);
                  if (d < bestDist) {
                    bestDist = d;
                    best = b;
                  }
                });
                setNavFocus(best);
              }
              return;
            }
            nextIdx = curIdx - cols;
          }

          if (nextIdx !== curIdx) {
            const targetCard = cards[nextIdx];
            const nextId = targetCard?.dataset.gameId;
            if (nextId) {
              setSelectedGameId(nextId);
              targetCard.scrollIntoView({ block: 'nearest', inline: 'nearest' });
            }
          }
        }
        return;
      }

      if (detail.kind === 'confirm' && !inTopNav && !inToolbar && selectedGameId) {
        ev.preventDefault();
        launchGame(selectedGameId);
      }
    };

    window.addEventListener('vitrine:nav', onNav);
    return () => window.removeEventListener('vitrine:nav', onNav);
  }, [filtered, selectedGameId, setSelectedGameId, launchGame]);

  return (
    <div className="scroll-page">
      <div className="page-toolbar" ref={toolbarRef}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <button className="btn-ghost btn-sm" onClick={() => setRoute('launcher')}>
            <Icons.ArrowLeft size={14} />
            <span>返回</span>
          </button>
          <div>
            <h2 style={{ fontSize: 19, fontWeight: 800 }}>全部启动项</h2>
            <p style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              共 {launcherGames.length} 款作品，按最近开启排列
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <div className="lib-search-box" style={{ width: 210 }}>
            <span className="lib-search-icon"><Icons.Search size={13} /></span>
            <input
              className="input-field library-filter-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索游戏名 / 平台..."
            />
          </div>
          <button className="btn-danger btn-sm" onClick={() => handleConditionClear('lt10', '游玩 < 10 分钟')}>
            清理 &lt;10 分钟
          </button>
          <button className="btn-danger btn-sm" onClick={() => handleConditionClear('after50', '排序在 50 之后')}>
            清理 50 位后
          </button>
          <button className="btn-danger btn-sm" onClick={() => handleConditionClear('all', '全部移出启动页')}>
            全部清空
          </button>
        </div>
      </div>

      <div
        className={`launcher-all-grid size-${iconSize}`}
        ref={gridRef}
        style={
          gridLayout
            ? {
                gridTemplateColumns: `repeat(${gridLayout.cols}, minmax(0, 1fr))`,
                gap: `${gridLayout.gap}px`,
              }
            : undefined
        }
      >
        {filtered.map((raw) => {
          const g = getMergedGameDisplay(raw);
          const cfg = getGameConfig(g.id);
          const cover =
            getImageVariantUrl(g.media?.cover, 'thumb') ||
            makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
          const isDwellActive = hoveredId === g.id || selectedGameId === g.id;
          return (
            <div
              key={g.id}
              data-game-id={g.id}
              className={`launcher-all-card ${selectedGameId === g.id ? 'is-active' : ''}`}
              onMouseEnter={() => setHoveredId(g.id)}
              onMouseLeave={() => setHoveredId((prev) => (prev === g.id ? null : prev))}
              onClick={() => {
                clearNavFocus();
                setSelectedGameId(g.id);
              }}
            >
              <div
                className="launcher-all-cover"
                onClick={() => openGameDetail(g.id, 'launcher-all')}
              >
                <img src={cover} alt={g.title} loading="lazy" decoding="async" />
                <div style={{ position: 'absolute', top: 8, left: 8 }}>
                  <SyncBadge state={g.syncState} compact />
                </div>
              </div>
              <div className="launcher-all-body">
                <MarqueeTitle
                  text={g.title}
                  active={isDwellActive}
                  className="launcher-all-title"
                />
                <div className="launcher-all-sub">
                  {g.platformName || g.platformShort} · 游玩 {Math.max(Math.floor((g.playSeconds || 0) / 60), cfg.playMinutes || 0)} 分钟
                </div>
                <div className="launcher-all-actions">
                  <button
                    className="btn-primary btn-sm"
                    data-nav-skip="true"
                    style={{ flex: 1 }}
                    onClick={(e) => {
                      e.stopPropagation();
                      launchGame(g.id);
                    }}
                  >
                    <Icons.Play size={12} fill="currentColor" />
                    <span>启动</span>
                  </button>
                  <GameMoreButton
                    game={g}
                    detailBackRoute="launcher-all"
                    size="sm"
                    align="right"
                    shortcutActive={selectedGameId === g.id}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
