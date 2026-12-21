import React, { useCallback, useEffect, useImperativeHandle, useRef } from 'react';

export interface HorizontalCardDeckHandle {
  scrollToCard: (index: number, smooth?: boolean) => void;
}

interface HorizontalCardDeckProps {
  count: number;
  activeIndex: number;
  onIndexChange: (index: number) => void;
  resetKey?: string | number;
  deckRef?: React.Ref<HorizontalCardDeckHandle>;
  className?: string;
  children: React.ReactNode;
}

/**
 * RP Duo 4:3 下屏全屏卡片分页容器：
 * - 触摸端使用原生 CSS scroll-snap-type: x mandatory 顺滑切卡；
 * - 桌面端支持鼠标左键在非交互控件/内层横向列表处左右拖拽翻卡；
 * - 实时同步当前卡索引给顶栏 `。。。` 页面指示器，也支持点击圆点平滑跳卡。
 */
export const HorizontalCardDeck: React.FC<HorizontalCardDeckProps> = ({
  count,
  activeIndex,
  onIndexChange,
  resetKey,
  deckRef,
  className = '',
  children,
}) => {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const activeIdxRef = useRef(activeIndex);
  activeIdxRef.current = activeIndex;
  const scrollRafRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startScrollLeft: number;
    pointerId: number;
  }>({
    active: false,
    moved: false,
    startX: 0,
    startScrollLeft: 0,
    pointerId: -1,
  });

  const scrollToCard = useCallback(
    (index: number, smooth = true) => {
      const el = scrollerRef.current;
      if (!el || count <= 0) return;
      const clamped = Math.max(0, Math.min(count - 1, index));
      const w = el.clientWidth;
      if (w > 0) {
        el.scrollTo({ left: clamped * w, behavior: smooth ? 'smooth' : 'auto' });
      }
      if (clamped !== activeIdxRef.current) {
        onIndexChange(clamped);
      }
    },
    [count, onIndexChange]
  );

  useImperativeHandle(deckRef, () => ({ scrollToCard }), [scrollToCard]);

  // 切换游戏或切回默认页签时，回到第一张卡片
  useEffect(() => {
    const el = scrollerRef.current;
    if (el) {
      el.scrollTo({ left: 0, behavior: 'auto' });
    }
    if (activeIdxRef.current !== 0) {
      onIndexChange(0);
    }
  }, [resetKey, onIndexChange]);

  // 容器尺寸变化时保持当前卡片居中对齐，避免切分错位
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      if (w > 0 && !dragRef.current.active) {
        const clamped = Math.max(0, Math.min(Math.max(0, count - 1), activeIdxRef.current));
        el.scrollLeft = clamped * w;
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [count]);

  const handleScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = scrollerRef.current;
      if (!el || dragRef.current.active) return;
      const w = el.clientWidth;
      if (w <= 0) return;
      const nextIdx = Math.max(0, Math.min(Math.max(0, count - 1), Math.round(el.scrollLeft / w)));
      if (nextIdx !== activeIdxRef.current) {
        onIndexChange(nextIdx);
      }
    });
  }, [count, onIndexChange]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const onPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || count <= 1) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        '[data-no-card-swipe="true"], .showcase-3d, input, select, textarea, pre, a'
      )
    ) {
      return;
    }
    const el = e.currentTarget;
    dragRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
      pointerId: e.pointerId,
    };
  }, [count]);

  const onPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragRef.current;
    if (!st.active || e.pointerType !== 'mouse') return;
    const dx = e.clientX - st.startX;
    if (!st.moved && Math.abs(dx) > 8) {
      st.moved = true;
      suppressClickRef.current = true;
      e.currentTarget.setAttribute('data-deck-dragging', 'true');
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
    if (st.moved) {
      e.currentTarget.scrollLeft = st.startScrollLeft - dx;
    }
  }, []);

  const finishDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const st = dragRef.current;
      if (!st.active) return;
      const el = e.currentTarget;
      const dx = e.clientX - st.startX;
      const wasMoved = st.moved;
      st.active = false;
      st.moved = false;
      el.removeAttribute('data-deck-dragging');
      try {
        if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      if (wasMoved) {
        const w = el.clientWidth || 1;
        const threshold = Math.min(64, w * 0.14);
        let targetIdx = activeIdxRef.current;
        if (dx <= -threshold) targetIdx += 1;
        else if (dx >= threshold) targetIdx -= 1;
        scrollToCard(targetIdx, true);
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 70);
      }
    },
    [scrollToCard]
  );

  const onClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressClickRef.current) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickRef.current = false;
    }
  }, []);

  return (
    <div
      ref={scrollerRef}
      className={`ds-card-deck ${className}`.trim()}
      onScroll={handleScroll}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finishDrag}
      onPointerCancel={finishDrag}
      onClickCapture={onClickCapture}
    >
      {children}
    </div>
  );
};
