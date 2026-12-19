import { useCallback, useRef } from 'react';

/**
 * 为横向滚动容器补充桌面端鼠标拖拽平移与滚轮横向滚动，同时完整保留原生触摸滑动（touch-action: pan-x）。
 * 当鼠标拖拽位移超过阈值时，自动吞掉抬起后的误触 click，避免拖拽选台/图片时误点中子项。
 */
export function useHorizontalDragScroll<T extends HTMLElement = HTMLDivElement>() {
  const containerRef = useRef<T | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    moved: boolean;
    startX: number;
    startScrollLeft: number;
  }>({ active: false, moved: false, startX: 0, startScrollLeft: 0 });
  const suppressClickRef = useRef(false);

  const onPointerDown = useCallback((e: React.PointerEvent<T>) => {
    // 触摸 / 触控笔交给浏览器原生惯性横向滑动（touch-action: pan-x），避免拖拽状态抢手势
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = e.currentTarget;
    dragStateRef.current = {
      active: true,
      moved: false,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
    };
  }, []);

  const onPointerMove = useCallback((e: React.PointerEvent<T>) => {
    const st = dragStateRef.current;
    if (!st.active || e.pointerType !== 'mouse') return;
    const dx = e.clientX - st.startX;
    if (!st.moved && Math.abs(dx) > 5) {
      st.moved = true;
      suppressClickRef.current = true;
      e.currentTarget.setAttribute('data-dragging', 'true');
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore if pointer already released
      }
    }
    if (st.moved) {
      e.currentTarget.scrollLeft = st.startScrollLeft - dx;
    }
  }, []);

  const finishDrag = useCallback((e: React.PointerEvent<T>) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const wasMoved = st.moved;
    st.active = false;
    st.moved = false;
    e.currentTarget.removeAttribute('data-dragging');
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    if (wasMoved) {
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 60);
    }
  }, []);

  const onClickCapture = useCallback((e: React.MouseEvent<T>) => {
    if (suppressClickRef.current) {
      e.preventDefault();
      e.stopPropagation();
      suppressClickRef.current = false;
    }
  }, []);

  const onWheel = useCallback((e: React.WheelEvent<T>) => {
    const el = e.currentTarget;
    if (el.scrollWidth <= el.clientWidth + 2) return;
    if (Math.abs(e.deltaY) >= Math.abs(e.deltaX) && e.deltaY !== 0) {
      el.scrollLeft += e.deltaY;
    }
  }, []);

  return {
    containerRef,
    dragScrollProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: finishDrag,
      onPointerCancel: finishDrag,
      onClickCapture,
      onWheel,
    },
  };
}
