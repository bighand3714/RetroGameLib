import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LibraryGameItem } from '@vitrine/core';
import { LAUNCHER_ALL_ID, useVitrine } from '../store/VitrineContext';
import { makeFallbackCover } from '../utils/coverArt';
import { useInputHints } from '../utils/inputModality';
import {
  type VitrineNavEventDetail,
  clearNavFocus,
  focusFirstInScope,
  getCurrentNavFocus,
  getTopNavScope,
  moveSpatialFocus,
  setNavFocus,
} from '../utils/spatialNav';
import { GameMoreButton } from './GameMoreButton';
import { HeroLaunchVersionButton } from './HeroLaunchVersionButton';
import { Icons } from './Icons';
import { LauncherInlineDetail } from './LauncherInlineDetail';
import { MarqueeTitle } from './MarqueeTitle';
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
    launchOverlay,
    launcherVideoStatus,
    launcherVideoCountdown,
    setLauncherVideoStatus,
    setLauncherVideoCountdown,
    triggerLauncherVideoPlay,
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
    updateGlobalSettings,
  } = useVitrine();

  const { toggleLibrary: libraryHint } = useInputHints();

  const [ps4SubTab, setPs4SubTab] = useState<'overview' | 'versions'>('overview');
  const [addAppOpen, setAddAppOpen] = useState(false);
  const [newAppName, setNewAppName] = useState('');
  const [newAppPkg, setNewAppPkg] = useState('');
  const [newAppColor, setNewAppColor] = useState('#0284c7');
  const [railOffset, setRailOffset] = useState(0);
  const [railWindow, setRailWindow] = useState<{ start: number; count: number }>({ start: 0, count: 99 });
  const [railExtra, setRailExtra] = useState(18);
  const [detailTier, setDetailTier] = useState<0 | 1 | 2>(0);
  const [stageMetrics, setStageMetrics] = useState({
    stageH: 720,
    bottomY: 480,
    heroPadBottom: 210,
    detailPadTop: 210,
    focusedTileYOffset: -36,
  });
  const longPressRef = useRef<number | null>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const queueWrapRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const detailSheetRef = useRef<HTMLDivElement>(null);
  const snapLockUntilRef = useRef<number>(0);
  const tier1SettledAtRef = useRef<number>(0);
  const wheelCooldownRef = useRef<number>(0);
  const wheelAccumRef = useRef<number>(0);
  const detailTierRef = useRef<0 | 1 | 2>(0);
  detailTierRef.current = detailTier;
  const railViewportRef = useRef<HTMLDivElement>(null);
  const railTrackRef = useRef<HTMLDivElement>(null);
  const lastRealGameIdRef = useRef<string>('');
  const addAppModalRef = useRef<HTMLDivElement>(null);
  const appsGridRef = useRef<HTMLDivElement>(null);

  const preset = frontendState.theme || 'ps5-3d';
  const limit = frontendState.global.launcherLimit || 10;
  const visibleGames = launcherGames.slice(0, limit);
  const isAllFocused = selectedGameId === LAUNCHER_ALL_ID;

  if (selectedGameId && selectedGameId !== LAUNCHER_ALL_ID) {
    lastRealGameIdRef.current = selectedGameId;
  }

  const effectiveFocusId = isAllFocused ? lastRealGameIdRef.current : selectedGameId;
  const focusedRaw: LibraryGameItem | undefined =
    visibleGames.find((g) => g.id === effectiveFocusId) || visibleGames[0] || games[0];
  const focusedGame = focusedRaw ? getMergedGameDisplay(focusedRaw) : undefined;
  const eff = focusedGame ? getEffectiveConfig(focusedGame) : null;
  const isCenter = frontendState.global.queuePos === 'center';
  const useLayeredDetail = !isCenter && preset !== 'ns' && preset !== 'ps5' && preset !== 'ps4';
  const effectiveSize = isCenter ? 'large' : frontendState.global.iconSize;
  const tileSizeClass = `size-${effectiveSize}`;
  const hasRealVideo = Boolean(focusedGame?.media?.video);
  const activeRailIndex = isAllFocused
    ? visibleGames.length
    : Math.max(
        0,
        visibleGames.findIndex((g) => g.id === focusedGame?.id)
      );

  useEffect(() => {
    if (!useLayeredDetail || launcherTab !== 'games' || isAllFocused) {
      setDetailTier(0);
      if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
    }
  }, [useLayeredDetail, launcherTab, isAllFocused]);

  useEffect(() => {
    const active = useLayeredDetail && launcherTab === 'games' && detailTier > 0;
    document.body.classList.toggle('launcher-detail-open', active);
    return () => {
      document.body.classList.remove('launcher-detail-open');
    };
  }, [useLayeredDetail, launcherTab, detailTier]);

  const enterDetailTier1 = React.useCallback(() => {
    if (!useLayeredDetail || isAllFocused) return;
    const scroller = scrollerRef.current;
    snapLockUntilRef.current = performance.now() + 260;
    tier1SettledAtRef.current = performance.now();
    if (scroller) scroller.scrollTop = 0;
    setDetailTier(1);
    clearNavFocus();
  }, [useLayeredDetail, isAllFocused]);

  const returnToHeroTop = React.useCallback((instant = false) => {
    const scroller = scrollerRef.current;
    snapLockUntilRef.current = performance.now() + (instant ? 60 : 280);
    setDetailTier(0);
    clearNavFocus();
    if (scroller) {
      scroller.scrollTop = 0;
    }
  }, []);

  const stepGameAndReturnTop = React.useCallback(
    (delta: -1 | 1) => {
      if (visibleGames.length === 0) return;
      const curIdx = visibleGames.findIndex((g) => g.id === focusedGame?.id);
      const baseIdx = curIdx >= 0 ? curIdx : 0;
      const nextIdx = (baseIdx + delta + visibleGames.length) % visibleGames.length;
      setSelectedGameId(visibleGames[nextIdx].id);
      if (detailTierRef.current > 0) {
        // 下屏状态下切换游戏：保持在下屏，光标随 selectedGameId 移至新游戏，滚动回到下屏顶端（极小图标同步恢复正常大小）
        const scroller = scrollerRef.current;
        snapLockUntilRef.current = performance.now() + 280;
        tier1SettledAtRef.current = performance.now();
        setDetailTier(1);
        clearNavFocus();
        if (scroller) {
          scroller.scrollTop = 0;
        }
      }
    },
    [visibleGames, focusedGame?.id, setSelectedGameId]
  );

  // PS4/PS5 等距平滑焦点轨道：
  // 保持所有卡片间距严格相等（不预留双倍空白），聚焦卡片放大时由纯 GPU translate3d 对右侧卡片平滑让位，零抖动且无裁切。
  // 在默认主题（useLayeredDetail）中支持 3 阶形态：底部完整 → 顶部正常 → 顶部极小。
  useLayoutEffect(() => {
    const viewport = railViewportRef.current;
    const track = railTrackRef.current;
    if (!viewport || !track) return;

    const recalc = () => {
      const style = getComputedStyle(viewport);
      const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
      const innerVw = Math.max(240, viewport.clientWidth - padX);
      const vh = window.innerHeight || 900;

      const rawScale = effectiveSize === 'large' ? 1.12 : effectiveSize === 'small' ? 1.38 : 1.24;
      const preferredW =
        effectiveSize === 'large'
          ? Math.min(260, Math.max(120, Math.round(vh * 0.25)))
          : effectiveSize === 'small'
            ? Math.min(92, Math.max(54, Math.round(vh * 0.095)))
            : Math.min(164, Math.max(92, Math.round(vh * 0.165)));
      const rawGap = effectiveSize === 'small' ? 10 : effectiveSize === 'large' ? 18 : 14;

      const rawVisibleCount = Math.max(3, Math.round((innerVw + rawGap) / (preferredW + rawGap)));
      const rawFittedTileW = Math.max(
        52,
        Math.floor((innerVw - (rawVisibleCount - 1) * rawGap) / (rawVisibleCount + (rawScale - 1)))
      );

      const isMini = useLayeredDetail && detailTier === 2;
      const scale = isMini ? 1 : rawScale;
      const gap = isMini ? 8 : rawGap;
      const fittedTileW = isMini ? 38 : rawFittedTileW;
      const visibleCount = isMini
        ? Math.max(6, Math.floor((innerVw + gap) / (fittedTileW + gap)))
        : rawVisibleCount;
      const extra = isMini ? 0 : Number((((scale - 1) * fittedTileW) / 2).toFixed(2));

      if (useLayeredDetail) {
        const stageH = Math.max(360, stageRef.current?.clientHeight || vh - 96);
        const titleReserve = eff?.showText ? 24 : 0;
        // 以封面区 .c-tile-art 底部与未选中封面底边严格齐平为基准计算向上突出偏移
        const nextFocusedTileYOffset = -Number(((rawScale - 1) * rawFittedTileW).toFixed(2));
        const tier0TopPad = Math.max(58, Math.ceil(-nextFocusedTileYOffset) + 18);
        const tier0StripH = tier0TopPad + rawFittedTileW + titleReserve + 16;
        const tier1TopPad = 12;
        const tier1IconEnd = tier1TopPad + rawFittedTileW;
        const tier1BottomPad = Math.max(56, Math.ceil((rawScale - 1) * rawFittedTileW) + 38);
        const nextBottomY = Math.max(0, stageH - tier0StripH - 4);
        const nextHeroPadBottom = Math.ceil(rawFittedTileW * rawScale + titleReserve) + 46;
        const nextDetailPadTop = tier1TopPad + Math.ceil(rawFittedTileW * rawScale) + 28;
        queueWrapRef.current?.style.setProperty('--tier0-top-pad', `${tier0TopPad}px`);
        queueWrapRef.current?.style.setProperty('--tier1-bottom-pad', `${tier1BottomPad}px`);
        queueWrapRef.current?.style.setProperty('--tier1-icon-end', `${tier1IconEnd}px`);
        setStageMetrics((prev) =>
          prev.stageH === stageH &&
          prev.bottomY === nextBottomY &&
          prev.heroPadBottom === nextHeroPadBottom &&
          prev.detailPadTop === nextDetailPadTop &&
          prev.focusedTileYOffset === nextFocusedTileYOffset
            ? prev
            : {
                stageH,
                bottomY: nextBottomY,
                heroPadBottom: nextHeroPadBottom,
                detailPadTop: nextDetailPadTop,
                focusedTileYOffset: nextFocusedTileYOffset,
              }
        );
      }

      track.style.setProperty('--rail-tile-w', `${fittedTileW}px`);
      track.style.setProperty('--rail-gap', `${gap}px`);
      setRailExtra(extra);

      const items = Array.from(track.children) as HTMLElement[];
      const totalItems = items.length;
      if (totalItems <= visibleCount) {
        setRailOffset(0);
        setRailWindow((prev) =>
          prev.start === 0 && prev.count === totalItems ? prev : { start: 0, count: totalItems }
        );
        return;
      }

      const step = fittedTileW + gap;
      const maxScrollIdx = Math.max(0, totalItems - visibleCount);
      if (isCenter) {
        const target = activeRailIndex * step + fittedTileW / 2 + extra - innerVw / 2;
        const maxOffset = Math.max(0, totalItems * fittedTileW + (totalItems - 1) * gap + extra * 2 - innerVw);
        const clamped = Math.max(0, Math.min(maxOffset, Math.round(target)));
        const startIdx = Math.max(0, Math.floor(clamped / step));
        setRailOffset(clamped);
        setRailWindow((prev) =>
          prev.start === startIdx && prev.count === visibleCount + 1
            ? prev
            : { start: startIdx, count: visibleCount + 1 }
        );
        return;
      }
      if (activeRailIndex <= 1) {
        setRailOffset(0);
        setRailWindow((prev) =>
          prev.start === 0 && prev.count === visibleCount ? prev : { start: 0, count: visibleCount }
        );
        return;
      }
      const scrollIdx = Math.min(activeRailIndex - 1, maxScrollIdx);
      setRailOffset(Math.round(scrollIdx * step));
      setRailWindow((prev) =>
        prev.start === scrollIdx && prev.count === visibleCount
          ? prev
          : { start: scrollIdx, count: visibleCount }
      );
    };

    recalc();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(recalc) : null;
    ro?.observe(viewport);
    if (stageRef.current) ro?.observe(stageRef.current);
    window.addEventListener('resize', recalc);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', recalc);
    };
  }, [
    activeRailIndex,
    selectedGameId,
    focusedGame?.id,
    preset,
    isCenter,
    useLayeredDetail,
    detailTier,
    effectiveSize,
    tileSizeClass,
    visibleGames.length,
    eff?.showText,
  ]);

  // 背景演示视频状态机（仅当存在实机 video 时启用；默认关闭自动播放，开启后等待 5~60s，默认 15s）
  useEffect(() => {
    if (
      launcherTab !== 'games' ||
      isAllFocused ||
      detailTier > 0 ||
      !focusedGame ||
      !focusedGame.media?.video ||
      !eff ||
      eff.metaTier === '1' ||
      isCenter ||
      launchOverlay?.open
    ) {
      setLauncherVideoStatus('idle');
      setLauncherVideoCountdown(0);
      return;
    }

    if (!eff.videoAutoPlay) {
      setLauncherVideoStatus('idle');
      setLauncherVideoCountdown(0);
      return;
    }

    const delay = Math.max(5, Math.min(60, eff.videoDelaySec || 15));
    setLauncherVideoStatus('waiting');
    setLauncherVideoCountdown(delay);

    let remain = delay;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      remain -= 1;
      if (remain <= 0) {
        window.clearInterval(timer);
        setLauncherVideoCountdown(0);
        triggerLauncherVideoPlay();
      } else {
        setLauncherVideoCountdown(remain);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [
    launcherTab,
    isAllFocused,
    detailTier,
    focusedGame?.id,
    focusedGame?.media?.video,
    eff?.metaTier,
    eff?.videoAutoPlay,
    eff?.videoDelaySec,
    isCenter,
    launchOverlay?.open,
    setLauncherVideoCountdown,
    setLauncherVideoStatus,
    triggerLauncherVideoPlay,
  ]);

  const handleCardPointerDown = (gid: string) => {
    longPressRef.current = window.setTimeout(() => openGameMenu(gid, 'menu'), 520);
  };
  const cancelLongPress = () => {
    if (longPressRef.current) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const handleVideoButtonClick = () => {
    if (!hasRealVideo) return;
    if (launcherVideoStatus === 'playing') {
      setLauncherVideoStatus('idle');
    } else {
      triggerLauncherVideoPlay();
    }
  };

  const videoButtonLabel =
    launcherVideoStatus === 'playing'
      ? '停止演示'
      : launcherVideoStatus === 'paused_tail'
        ? '重播演示'
        : launcherVideoStatus === 'waiting' && launcherVideoCountdown > 0
          ? `立即播放 (${launcherVideoCountdown}s)`
          : '播放演示';

  useEffect(() => {
    if (addAppOpen && addAppModalRef.current) {
      const raf = requestAnimationFrame(() => {
        if (addAppModalRef.current) focusFirstInScope(addAppModalRef.current);
      });
      return () => cancelAnimationFrame(raf);
    }
    return undefined;
  }, [addAppOpen]);

  // 键盘与手柄：应用页磁贴 2D 导航、空状态按钮导航、以及游戏页 Rail ↔ CTA/顶栏过渡、演示视频快捷键
  useEffect(() => {
    const onNav = (ev: Event) => {
      const detail = (ev as CustomEvent<VitrineNavEventDetail>).detail;
      if (!detail) return;

      if (addAppOpen) {
        if (detail.kind === 'back') {
          ev.preventDefault();
          setAddAppOpen(false);
          clearNavFocus();
        }
        return;
      }

      if (getTopNavScope()) return;

      if (launcherTab === 'apps') {
        const cur = getCurrentNavFocus();
        if (detail.kind === 'dir' && detail.dir && !cur && appsGridRef.current) {
          ev.preventDefault();
          const firstTile = appsGridRef.current.querySelector<HTMLElement>('.metro-tile');
          if (firstTile) setNavFocus(firstTile);
        }
        return;
      }

      if (detail.kind === 'video' && hasRealVideo && !isAllFocused) {
        ev.preventDefault();
        if (launcherVideoStatus === 'playing') {
          setLauncherVideoStatus('idle');
        } else {
          triggerLauncherVideoPlay();
        }
        return;
      }

      if (visibleGames.length === 0) return;

      // Q / E 快速切换游戏：在详情/极小列表状态时自动回到首屏顶端并恢复图标大小
      if (detail.kind === 'game_step') {
        ev.preventDefault();
        stepGameAndReturnTop(detail.delta || 1);
        return;
      }

      // 手柄 L / R（L1 / R1）在详情浏览状态下切换游戏并回到顶端
      if (
        useLayeredDetail &&
        detail.kind === 'shoulder' &&
        (detail.shoulder === 'l1' || detail.shoulder === 'r1') &&
        detailTierRef.current > 0
      ) {
        ev.preventDefault();
        stepGameAndReturnTop(detail.shoulder === 'l1' ? -1 : 1);
        return;
      }

      const cur = getCurrentNavFocus();
      const inTopNav = Boolean(cur?.closest('.top-nav'));
      const inDetailSheet = Boolean(cur && detailSheetRef.current?.contains(cur));
      const inCtaOrDock = Boolean(
        cur &&
          (cur.closest('.frameless-hero') ||
            cur.closest('.ps4-lower') ||
            cur.closest('.ns-circle-dock') ||
            cur.closest('.center-focus-bar') ||
            cur.closest('.hero-cta-row'))
      );

      if (detail.kind === 'back') {
        if (inTopNav || inCtaOrDock) {
          ev.preventDefault();
          clearNavFocus();
          return;
        }
        if (useLayeredDetail && detailTierRef.current > 0) {
          ev.preventDefault();
          returnToHeroTop(false);
          return;
        }
      }

      if (detail.kind === 'dir' && detail.dir) {
        if (useLayeredDetail && detailTierRef.current > 0) {
          const scroller = scrollerRef.current;
          if (inTopNav && detail.dir === 'down') {
            ev.preventDefault();
            if (detailSheetRef.current) focusFirstInScope(detailSheetRef.current);
            return;
          }
          if (detail.dir === 'down') {
            ev.preventDefault();
            const moved = detailSheetRef.current ? moveSpatialFocus('down', detailSheetRef.current) : null;
            if (!moved && scroller) {
              scroller.scrollBy({ top: 240, behavior: 'smooth' });
            }
            return;
          }
          if (detail.dir === 'up') {
            ev.preventDefault();
            if (inDetailSheet && detailSheetRef.current) {
              const moved = moveSpatialFocus('up', detailSheetRef.current);
              if (moved) return;
            }
            if (scroller && scroller.scrollTop > 24) {
              clearNavFocus();
              scroller.scrollBy({ top: -240, behavior: 'smooth' });
            } else {
              returnToHeroTop(false);
            }
            return;
          }
          if ((detail.dir === 'left' || detail.dir === 'right') && detailSheetRef.current) {
            ev.preventDefault();
            if (inDetailSheet) {
              moveSpatialFocus(detail.dir, detailSheetRef.current);
            } else {
              focusFirstInScope(detailSheetRef.current);
            }
            return;
          }
          return;
        }

        if (inTopNav) {
          if (detail.dir === 'down') {
            ev.preventDefault();
            const moved = moveSpatialFocus('down');
            if (moved && moved.closest('.focus-rail-track')) {
              clearNavFocus();
            }
          }
          return;
        }

        if (inCtaOrDock) {
          if (detail.dir === 'down' || detail.dir === 'up') {
            const next = moveSpatialFocus(detail.dir);
            if (next) {
              ev.preventDefault();
              if (next.closest('.focus-rail-track')) {
                clearNavFocus();
              }
              return;
            }
            if (detail.dir === 'down') {
              // 从 Hero CTA 向下回到底部游戏队列
              ev.preventDefault();
              clearNavFocus();
              return;
            }
          }
          return;
        }

        // 当前焦点位于底部游戏队列轨道时：默认主题按下键直接展开启动页详情（列表动效上移）；上键切到 Hero CTA
        if (detail.dir === 'down' && useLayeredDetail && !isAllFocused) {
          ev.preventDefault();
          enterDetailTier1();
          return;
        }

        if (detail.dir === 'up' || detail.dir === 'down') {
          const focusedCard = railTrackRef.current?.querySelector<HTMLElement>('.is-focused');
          if (focusedCard) {
            const moved = moveSpatialFocus(detail.dir, null, focusedCard);
            if (moved) {
              ev.preventDefault();
              if (moved.closest('.focus-rail-track')) {
                clearNavFocus();
              }
            }
          }
        }
      }
    };

    window.addEventListener('vitrine:nav', onNav);
    return () => window.removeEventListener('vitrine:nav', onNav);
  }, [
    addAppOpen,
    launcherTab,
    hasRealVideo,
    isAllFocused,
    useLayeredDetail,
    stageMetrics.stageH,
    launcherVideoStatus,
    setLauncherVideoStatus,
    triggerLauncherVideoPlay,
    visibleGames.length,
    enterDetailTier1,
    returnToHeroTop,
    stepGameAndReturnTop,
  ]);

  // ---------------- 应用页（纯净磁贴模式） ----------------
  if (launcherTab === 'apps') {
    return (
      <div className="apps-view">
        <div className="page-toolbar">
          <div>
            <h2 style={{ fontSize: 22, fontWeight: 800 }}>应用与工具</h2>
            <p style={{ fontSize: 13, color: 'var(--text-muted)', marginTop: 4 }}>
              快捷启动网页应用、串流工具或本地 URL Scheme
            </p>
          </div>
          <button className="btn-primary btn-sm" onClick={() => setAddAppOpen(true)}>
            <Icons.Plus size={14} />
            <span>添加应用</span>
          </button>
        </div>

        <div className="metro-grid" ref={appsGridRef}>
          {frontendState.apps.map((app) => (
            <div
              key={app.id}
              data-nav-item="true"
              tabIndex={0}
              className="metro-tile"
              onClick={() => launchApp(app)}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="metro-icon-wrap" style={{ borderColor: app.color || 'rgba(255,255,255,0.16)' }}>
                  {app.glyph}
                </span>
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
          <div className="modal-backdrop" data-nav-scope="add-app" onClick={() => setAddAppOpen(false)}>
            <div ref={addAppModalRef} className="modal-panel" style={{ maxWidth: 460 }} onClick={(e) => e.stopPropagation()}>
              <div className="modal-head">
                <div>
                  <div className="modal-head-kicker">Applications</div>
                  <h3>添加应用磁贴</h3>
                </div>
                <button className="btn-ghost btn-sm" onClick={() => setAddAppOpen(false)}>
                  <Icons.Close size={14} />
                </button>
              </div>
              <div className="modal-body">
                <label>
                  应用名称
                  <input className="input-field" value={newAppName} onChange={(e) => setNewAppName(e.target.value)} placeholder="如 Moonlight / RetroArch" />
                </label>
                <label>
                  网页链接 / URL Scheme 或包名
                  <input className="input-field" value={newAppPkg} onChange={(e) => setNewAppPkg(e.target.value)} placeholder="如 https://... 或 kodi://" />
                </label>
                <label>
                  标识色调
                  <input type="color" value={newAppColor} onChange={(e) => setNewAppColor(e.target.value)} style={{ display: 'block', marginTop: 4, width: 56, height: 30, border: 'none', background: 'transparent' }} />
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
      <div className="stage-ps5-3d pos-center" style={{ alignItems: 'center', justifyContent: 'center', textAlign: 'center', gap: 16 }}>
        <button className={`c-tile-more ${tileSizeClass}`} onClick={() => setRoute('library-platforms')}>
          <Icons.Plus size={26} />
          <span style={{ fontSize: 12.5 }}>添加游戏</span>
        </button>
        <h2 style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>启动页暂无游戏</h2>
        <p style={{ color: 'var(--text-muted)', fontSize: 13.5, maxWidth: 440, lineHeight: 1.6 }}>
          启动页仅展示添加到首页或最近游玩的游戏。按 <span className="key-cap">{libraryHint}</span> 前往游戏库挑选添加。
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
          <button className="btn-primary" onClick={() => setRoute('library-platforms')}>
            <Icons.Grid size={15} />
            <span>前往游戏库</span>
          </button>
          <button className="btn-secondary" onClick={() => setRoute('launcher-all')}>
            查看历史记录 ({launcherGames.length})
          </button>
        </div>
      </div>
    );
  }

  const gcfg = getGameConfig(focusedGame.id);
  const currentRel = focusedGame.releases.find((r) => r.id === gcfg.selectedReleaseId) || focusedGame.releases[0];
  const wheelUrl = focusedGame.media?.wheel;

  const renderHeroLogo = () =>
    wheelUrl ? (
      <div className="hero-logo-wrap">
        <img className="hero-wheel-logo" src={wheelUrl} alt={focusedGame.title} />
      </div>
    ) : (
      <h1 className="hero-title-lg hero-title-fallback">{focusedGame.title}</h1>
    );

  // ==================== 方案 1：Nintendo Switch Horizon OS ====================
  if (preset === 'ns') {
    return (
      <div className={`stage-ns pos-${frontendState.global.queuePos}`}>
        <div className="ns-focused-header">
          {wheelUrl ? (
            <img className="ns-wheel-logo" src={wheelUrl} alt={focusedGame.title} />
          ) : (
            <div className="ns-focused-title">{focusedGame.title}</div>
          )}
          <span className="pill-badge">{focusedGame.platformShort}</span>
          <SyncBadge state={focusedGame.syncState} compact />
          {gcfg.configLocked && (
            <span className="pill-badge" title="配置已锁定">
              <Icons.Lock size={11} />
            </span>
          )}
        </div>

        <div className="console-queue-strip" ref={railViewportRef}>
          <div
            className="focus-rail-track"
            ref={railTrackRef}
            style={{ transform: `translate3d(${-railOffset}px, 0, 0)` }}
          >
            {visibleGames.map((raw) => {
              const g = getMergedGameDisplay(raw);
              const focused = !isAllFocused && g.id === focusedGame.id;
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
              type="button"
              className={`ns-tile-card ns-tile-more ${tileSizeClass} ${isAllFocused ? 'is-focused' : ''}`}
              onClick={() => setRoute('launcher-all')}
              title="全部软件"
            >
              <Icons.Grid size={22} />
              <span style={{ fontSize: 11.5 }}>全部 ({launcherGames.length})</span>
            </button>
          </div>
        </div>

        <div className="ns-circle-dock">
          <button className="ns-circle-btn" title="启动选中游戏" aria-label="启动选中游戏" onClick={() => launchGame(focusedGame.id)}>
            <Icons.Play size={18} fill="currentColor" />
          </button>
          {hasRealVideo && (
            <button
              className={`ns-circle-btn ${launcherVideoStatus === 'playing' ? 'is-active' : ''}`}
              title={videoButtonLabel}
              aria-label={videoButtonLabel}
              onClick={handleVideoButtonClick}
            >
              {launcherVideoStatus === 'playing' ? <Icons.Pause size={18} /> : <Icons.Film size={18} />}
            </button>
          )}
          <button className="ns-circle-btn" title="3D 详情" aria-label="3D 详情" onClick={() => openGameDetail(focusedGame.id, 'launcher')}>
            <Icons.Box size={18} />
          </button>
          <button className="ns-circle-btn" title="全部游戏库" aria-label="全部游戏库" onClick={() => setRoute('library-platforms')}>
            <Icons.Grid size={18} />
          </button>
          <button className="ns-circle-btn" title="独立设置菜单 (+)" aria-label="独立设置菜单" onClick={() => openGameMenu(focusedGame.id, 'menu')}>
            <Icons.Sliders size={18} />
          </button>
          {focusedGame.hasNas && !focusedGame.hasLocal && (
            <button className="ns-circle-btn" title="缓存到本地" aria-label="缓存到本地" onClick={() => pullGamesToLocal({ gameKeys: [focusedGame.id] })}>
              <Icons.Download size={18} />
            </button>
          )}
          <button
            className="ns-circle-btn"
            title="切换深色 / 浅色"
            aria-label="切换深色或浅色"
            onClick={() => updateGlobalSettings({ nsLight: !frontendState.global.nsLight })}
          >
            {frontendState.global.nsLight ? <Icons.Moon size={18} /> : <Icons.Sun size={18} />}
          </button>
          <button className="ns-circle-btn" title="系统设置" aria-label="系统设置" onClick={() => openSettings('global')}>
            <Icons.Settings size={18} />
          </button>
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
            style={{ transform: `translate3d(${-railOffset}px, 0, 0)` }}
          >
            {visibleGames.map((raw) => {
              const g = getMergedGameDisplay(raw);
              const focused = !isAllFocused && g.id === focusedGame.id;
              const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
              return (
                <div
                  key={g.id}
                  className={`ps5-tile ${tileSizeClass} ${focused ? 'is-focused' : ''}`}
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
              type="button"
              className={`ps5-tile ps5-tile-more ${tileSizeClass} ${isAllFocused ? 'is-focused' : ''}`}
              onClick={() => setRoute('launcher-all')}
              title="展开启动页全部库"
            >
              <Icons.Grid size={18} />
              <span style={{ fontSize: 11 }}>全部 ({launcherGames.length})</span>
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 28, marginTop: 'auto' }}>
          <div className="frameless-left">
            {renderHeroLogo()}
            <div className="hero-kicker">
              {wheelUrl && <strong className="hero-kicker-title">{focusedGame.title}</strong>}
              <span>{focusedGame.platformName.toUpperCase()}</span>
              <span>·</span>
              <span>{focusedGame.releaseDate || '—'}</span>
              <SyncBadge state={focusedGame.syncState} compact />
            </div>
            {eff.showText && (
              <p className="hero-sub">
                {focusedGame.synopsis || '暂无简介，可在菜单中补充或自动匹配档案。'}
              </p>
            )}
            <div className="hero-cta-row">
              <button className="btn-primary" onClick={() => launchGame(focusedGame.id)}>
                <Icons.Play size={14} fill="currentColor" />
                <span>开始游玩</span>
              </button>
              {hasRealVideo && (
                <button className="btn-secondary" onClick={handleVideoButtonClick}>
                  {launcherVideoStatus === 'playing' ? <Icons.Pause size={14} /> : <Icons.Film size={14} />}
                  <span>{videoButtonLabel}</span>
                </button>
              )}
              <button className="btn-secondary" onClick={() => openGameDetail(focusedGame.id, 'launcher')}>
                <Icons.BookOpen size={14} />
                <span>详情 ({focusedGame.releases.length})</span>
              </button>
              {focusedGame.hasNas && !focusedGame.hasLocal && (
                <button className="btn-secondary" onClick={() => pullGamesToLocal({ gameKeys: [focusedGame.id] })}>
                  <Icons.Download size={14} />
                  <span>缓存到本地</span>
                </button>
              )}
              <button className="btn-circle-more" onClick={() => openGameMenu(focusedGame.id, 'menu')} aria-label="更多操作">
                <Icons.More size={16} />
              </button>
            </div>
          </div>

          <div className="ps5-stats-pill">
            <div><span>游玩时长</span><strong>{Math.max(Math.floor((focusedGame.playSeconds || 0) / 60), gcfg.playMinutes || 0)} 分钟</strong></div>
            <div><span>开发商</span><strong>{focusedGame.developer || '—'}</strong></div>
            <div><span>默认版本</span><strong>{currentRel?.region || 'WOR'}</strong></div>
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
              const focused = !isAllFocused && g.id === focusedGame.id;
              const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
              return (
                <div
                  key={g.id}
                  className={`ps4-card ${tileSizeClass} ${focused ? 'is-focused' : ''}`}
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
              type="button"
              className={`ps4-card ps4-tile-more ${tileSizeClass} ${isAllFocused ? 'is-focused' : ''}`}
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
            {hasRealVideo && (
              <button className="ps4-side-btn" onClick={handleVideoButtonClick}>
                {videoButtonLabel}
              </button>
            )}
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
              <Icons.Sliders size={14} />
              <span>独立设置 (+)</span>
            </button>
          </div>

          <div className="ps4-overview">
            {wheelUrl && (
              <img className="hero-wheel-logo hero-wheel-sm" src={wheelUrl} alt={focusedGame.title} />
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 700 }}>
                {focusedGame.platformName} · {focusedGame.releaseDate || '—'} · {focusedGame.developer || '—'}
              </span>
              <SyncBadge state={focusedGame.syncState} compact />
            </div>
            <h2 style={{ fontSize: 24 }}>{focusedGame.title}</h2>
            {ps4SubTab === 'overview' ? (
              <>
                <p style={{ fontSize: 13.5, lineHeight: 1.6, color: 'rgba(255,255,255,0.84)' }}>
                  {focusedGame.synopsis || '暂无剧情简介。'}
                </p>
                {focusedGame.hasNas && !focusedGame.hasLocal && (
                  <div>
                    <button className="btn-secondary btn-sm" onClick={() => pullGamesToLocal({ gameKeys: [focusedGame.id] })}>
                      <Icons.Download size={13} />
                      <span>缓存到本地</span>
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
        </div>
      </div>
    );
  }

  // ==================== 方案 4（默认）：PS5 × 无框展柜（Logo → 游戏信息 → 底部队列 + 下滑上移详情） ====================
  if (isCenter) {
    return (
      <div className={`stage-ps5-3d pos-${frontendState.global.queuePos}`}>
        <div className="console-queue-wrap">
          <div className="center-focus-bar">
            <strong style={{ fontSize: 15, color: 'var(--text)' }}>{focusedGame.title}</strong>
            <button className="btn-primary btn-sm" onClick={() => launchGame(focusedGame.id)}>
              <Icons.Play size={12} fill="currentColor" />
              <span>启动</span>
            </button>
            <button className="btn-secondary btn-sm" onClick={() => openGameDetail(focusedGame.id, 'launcher')}>详情</button>
          </div>

          <div className="console-queue-strip" ref={railViewportRef}>
            <div
              className="focus-rail-track"
              ref={railTrackRef}
              style={{ transform: `translate3d(${-railOffset}px, 0, 0)` }}
            >
              {visibleGames.map((raw, idx) => {
                const g = getMergedGameDisplay(raw);
                const focused = !isAllFocused && g.id === focusedGame.id;
                const offRail = idx < railWindow.start || idx >= railWindow.start + railWindow.count;
                const shiftPx = idx === activeRailIndex ? railExtra : idx > activeRailIndex ? railExtra * 2 : 0;
                const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
                return (
                  <div
                    key={g.id}
                    className={`c-tile ${tileSizeClass} ${focused ? 'is-focused' : ''} ${offRail ? 'is-rail-hidden' : ''}`}
                    style={{ '--tile-shift': `${shiftPx}px` } as React.CSSProperties}
                    onClick={() => (focused ? openGameDetail(g.id, 'launcher') : setSelectedGameId(g.id))}
                    onDoubleClick={() => launchGame(g.id)}
                    onPointerDown={() => handleCardPointerDown(g.id)}
                    onPointerUp={cancelLongPress}
                    onPointerLeave={cancelLongPress}
                  >
                    <div className="c-tile-art">
                      <img src={cover} alt={g.title} loading="lazy" />
                    </div>
                    {eff.showText && <MarqueeTitle text={g.title} active={focused} className="c-tile-title" />}
                  </div>
                );
              })}

              <button
                type="button"
                className={`c-tile c-tile-more-tile ${tileSizeClass} ${isAllFocused ? 'is-focused' : ''} ${
                  visibleGames.length < railWindow.start ||
                  visibleGames.length >= railWindow.start + railWindow.count
                    ? 'is-rail-hidden'
                    : ''
                }`}
                style={
                  {
                    '--tile-shift': `${
                      visibleGames.length === activeRailIndex
                        ? railExtra
                        : visibleGames.length > activeRailIndex
                          ? railExtra * 2
                          : 0
                    }px`,
                  } as React.CSSProperties
                }
                onClick={() => setRoute('launcher-all')}
                title="打开启动页全部库"
              >
                <div className="c-tile-art c-tile-more-art">
                  <Icons.More size={22} />
                  <span style={{ fontSize: 11.5 }}>全部 ({launcherGames.length})</span>
                </div>
                {eff.showText && <div className="c-tile-title">全部</div>}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const railTranslateY = detailTier === 0 ? stageMetrics.bottomY : 0;

  return (
    <div
      ref={stageRef}
      className={`stage-ps5-3d is-layered pos-${frontendState.global.queuePos} tier-${detailTier}`}
      onWheel={(e) => {
        if (getTopNavScope()) return;
        if (detailTierRef.current === 0 && e.deltaY > 4 && !isAllFocused) {
          e.preventDefault();
          enterDetailTier1();
        }
      }}
    >
      {/* 1. 底部与顶部之间平滑位移动画的游戏列表轨道 */}
      <div
        ref={queueWrapRef}
        className={`console-queue-wrap is-floating ${detailTier >= 1 ? 'is-docked-top' : ''} ${
          detailTier === 2 ? 'is-mini' : ''
        }`}
        style={{ transform: `translate3d(0, ${railTranslateY}px, 0)` }}
      >
        <div className="console-queue-strip" ref={railViewportRef}>
          <div
            className="focus-rail-track"
            ref={railTrackRef}
            style={{ transform: `translate3d(${-railOffset}px, 0, 0)` }}
          >
            {visibleGames.map((raw, idx) => {
              const g = getMergedGameDisplay(raw);
              const focused = !isAllFocused && g.id === focusedGame.id;
              const offRail = idx < railWindow.start || idx >= railWindow.start + railWindow.count;
              const shiftPx = idx === activeRailIndex ? railExtra : idx > activeRailIndex ? railExtra * 2 : 0;
              const cover = g.media?.cover || makeFallbackCover(g.title, g.titleEn, g.platformShort, g.accent);
              return (
                <div
                  key={g.id}
                  className={`c-tile ${tileSizeClass} ${focused ? 'is-focused' : ''} ${offRail ? 'is-rail-hidden' : ''}`}
                  style={
                    {
                      '--tile-shift': `${shiftPx}px`,
                      '--tile-y': `${detailTier === 0 && focused ? stageMetrics.focusedTileYOffset : 0}px`,
                    } as React.CSSProperties
                  }
                  onClick={() => {
                    if (detailTier > 0) {
                      if (!focused) {
                        setSelectedGameId(g.id);
                        snapLockUntilRef.current = performance.now() + 280;
                        tier1SettledAtRef.current = performance.now();
                        setDetailTier(1);
                        if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
                      } else {
                        returnToHeroTop(false);
                      }
                    } else if (focused) {
                      enterDetailTier1();
                    } else {
                      setSelectedGameId(g.id);
                    }
                  }}
                  onDoubleClick={() => launchGame(g.id)}
                  onPointerDown={() => handleCardPointerDown(g.id)}
                  onPointerUp={cancelLongPress}
                  onPointerLeave={cancelLongPress}
                >
                  <div className="c-tile-art">
                    <img src={cover} alt={g.title} loading="lazy" />
                  </div>
                  {eff.showText && <MarqueeTitle text={g.title} active={focused} className="c-tile-title" />}
                </div>
              );
            })}

            <button
              type="button"
              className={`c-tile c-tile-more-tile ${tileSizeClass} ${isAllFocused ? 'is-focused' : ''} ${
                visibleGames.length < railWindow.start ||
                visibleGames.length >= railWindow.start + railWindow.count
                  ? 'is-rail-hidden'
                  : ''
              }`}
              style={
                {
                  '--tile-shift': `${
                    visibleGames.length === activeRailIndex
                      ? railExtra
                      : visibleGames.length > activeRailIndex
                        ? railExtra * 2
                        : 0
                  }px`,
                  '--tile-y': `${detailTier === 0 && isAllFocused ? stageMetrics.focusedTileYOffset : 0}px`,
                } as React.CSSProperties
              }
              onClick={() => setRoute('launcher-all')}
              title="打开启动页全部库"
            >
              <div className="c-tile-art c-tile-more-art">
                <Icons.More size={detailTier === 2 ? 15 : 22} />
                {detailTier < 2 && <span style={{ fontSize: 11.5 }}>全部 ({launcherGames.length})</span>}
              </div>
              {eff.showText && <div className="c-tile-title">全部</div>}
            </button>
          </div>
        </div>
      </div>

      {/* 2. Tier 0 独立首屏层：彻底隔离滚动，绝不与上移列表重叠 */}
      <section
        className={`launcher-hero-screen ${detailTier > 0 ? 'is-receded' : ''}`}
        style={{ paddingBottom: `${stageMetrics.heroPadBottom}px` }}
        aria-hidden={detailTier > 0}
      >
        <div className="frameless-hero">
          <div className="frameless-left">
            {renderHeroLogo()}

            {wheelUrl && (
              <div className="hero-title-row">
                <strong className="hero-title-standalone">{focusedGame.title}</strong>
              </div>
            )}

            <div className="hero-kicker">
              <span>{focusedGame.platformName.toUpperCase()}</span>
              <span>·</span>
              <span>{focusedGame.releaseDate || '—'}</span>
              {focusedGame.developer && (
                <>
                  <span>·</span>
                  <span>{focusedGame.developer}</span>
                </>
              )}
              {gcfg.configLocked && (
                <span className="pill-badge" title="配置已锁定">
                  <Icons.Lock size={11} />
                </span>
              )}
            </div>

            {eff.showText && (
              <p className="hero-sub">
                {focusedGame.synopsis || '暂无简介，可在更多操作中补充或自动匹配档案。'}
              </p>
            )}

            <div className="hero-cta-row">
              <HeroLaunchVersionButton game={focusedGame} dropdownPlacement="up" />
              <GameMoreButton
                game={focusedGame}
                detailBackRoute="launcher"
                size="md"
                align="left"
                showVideoAction={hasRealVideo}
                videoLabel={videoButtonLabel}
                onVideoClick={handleVideoButtonClick}
                shortcutActive={!isAllFocused && detailTier === 0}
              />
              {!isAllFocused && (
                <button
                  type="button"
                  className="btn-hero-down-hint"
                  onClick={enterDetailTier1}
                  title="向下浏览游戏详情 (↓ / 滚轮向下)"
                >
                  <Icons.ChevronDown size={15} />
                  <span>游戏详情</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* 3. Tier 1/2 独立详情滚动层：scrollTop 永远从 0 起步，丝滑无干扰 */}
      <div
        ref={scrollerRef}
        className={`launcher-detail-scroller vitrine-scroll ${detailTier > 0 ? 'is-active' : ''}`}
        aria-hidden={detailTier === 0}
        onWheel={(e) => {
          if (getTopNavScope()) return;
          const scroller = scrollerRef.current;
          if (!scroller || detailTierRef.current === 0) return;

          // 若鼠标位于独立纵向说明文档预留框内且尚未滚到边缘，放行内部滚动
          const nestedPre = (e.target as HTMLElement | null)?.closest('.ld-doc-pre') as HTMLElement | null;
          if (nestedPre && nestedPre.scrollHeight > nestedPre.clientHeight + 2) {
            const atTop = nestedPre.scrollTop <= 0 && e.deltaY < 0;
            const atBot = nestedPre.scrollTop + nestedPre.clientHeight >= nestedPre.scrollHeight - 1 && e.deltaY > 0;
            if (!atTop && !atBot) return;
          }

          e.preventDefault();
          const now = performance.now();
          if (now < wheelCooldownRef.current) return;

          // 兼容触控板细微连续滚轮与桌面端逐格滚轮：积攒到一档后执行“一顿一顿”步进
          const isTrackpadTiny = e.deltaMode === 0 && Math.abs(e.deltaY) < 40;
          if (isTrackpadTiny) {
            wheelAccumRef.current += e.deltaY;
            if (Math.abs(wheelAccumRef.current) < 42) return;
          } else {
            wheelAccumRef.current = e.deltaY;
          }
          const dir = wheelAccumRef.current > 0 ? 1 : -1;
          wheelAccumRef.current = 0;

          const tier2SnapY = Math.max(108, stageMetrics.detailPadTop - 70);
          const st = scroller.scrollTop;

          if (detailTierRef.current === 1) {
            if (dir < 0) {
              if (now - tier1SettledAtRef.current > 240 && now > snapLockUntilRef.current) {
                wheelCooldownRef.current = now + 280;
                returnToHeroTop(false);
              }
              return;
            }
            // Tier 1 向下滚动一格：清脆进入 Tier 2 极小栏并吸附至紧凑顶部位置
            wheelCooldownRef.current = now + 180;
            snapLockUntilRef.current = now + 420;
            setDetailTier(2);
            scroller.scrollTo({ top: tier2SnapY, behavior: 'smooth' });
            return;
          }

          // Tier 2 内上下“一顿一顿”步进滚动
          wheelCooldownRef.current = now + 120;
          const stepPx = 230;
          if (dir > 0) {
            const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            const nextTop = Math.min(maxScroll, st + stepPx);
            scroller.scrollTo({ top: nextTop, behavior: 'smooth' });
          } else {
            const nextTop = st - stepPx;
            if (nextTop <= tier2SnapY - 24) {
              // 回到接近顶部的临界区域时，直接吸着回 Tier 1 顶端并把图标队列恢复放大
              snapLockUntilRef.current = now + 420;
              tier1SettledAtRef.current = now;
              setDetailTier(1);
              scroller.scrollTo({ top: 0, behavior: 'smooth' });
            } else {
              scroller.scrollTo({ top: nextTop, behavior: 'smooth' });
            }
          }
        }}
        onScroll={() => {
          const scroller = scrollerRef.current;
          if (!scroller || detailTierRef.current === 0) return;
          if (performance.now() < snapLockUntilRef.current) return;
          const tier2SnapY = Math.max(108, stageMetrics.detailPadTop - 70);
          const expandThreshold = Math.min(80, Math.round(tier2SnapY * 0.6));
          const st = scroller.scrollTop;
          if (detailTierRef.current === 1 && st >= 48) {
            setDetailTier(2);
          } else if (detailTierRef.current === 2 && st <= expandThreshold) {
            tier1SettledAtRef.current = performance.now();
            setDetailTier(1);
          }
        }}
      >
        <section
          ref={detailSheetRef}
          className="launcher-detail-sheet"
          style={{ paddingTop: `${stageMetrics.detailPadTop}px` }}
        >
          <LauncherInlineDetail
            game={focusedGame}
            active={detailTier >= 1}
            onSelectGameAndReturnTop={(gid) => {
              setSelectedGameId(gid);
              returnToHeroTop(true);
            }}
            onBackToTop={() => returnToHeroTop(false)}
          />
        </section>
      </div>
    </div>
  );
};
