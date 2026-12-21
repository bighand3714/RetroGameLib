import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { getCurrentNavFocus, isElementVisible } from '../utils/spatialNav';

const SKIP_RING_SELECTOR = '.artbook-alpha-btn, .hero-more-item, .lib-plat-dropdown-item';

function isClippedOutByAncestor(el: HTMLElement, rect: DOMRect): boolean {
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) {
    return true;
  }
  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const st = window.getComputedStyle(cur);
    const clipX = st.overflowX === 'hidden' || st.overflowX === 'auto' || st.overflowX === 'scroll' || st.overflowX === 'clip';
    const clipY = st.overflowY === 'hidden' || st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'clip';
    if (clipX || clipY) {
      const cr = cur.getBoundingClientRect();
      if (clipX && (cx < cr.left - 1 || cx > cr.right + 1)) return true;
      if (clipY && (cy < cr.top - 1 || cy > cr.bottom + 1)) return true;
    }
    cur = cur.parentElement;
  }
  return false;
}

function resolveRingBorderRadius(el: HTMLElement, pad: number): string {
  const st = window.getComputedStyle(el);
  const tl = parseFloat(st.borderTopLeftRadius) || 0;
  const tr = parseFloat(st.borderTopRightRadius) || 0;
  const br = parseFloat(st.borderBottomRightRadius) || 0;
  const bl = parseFloat(st.borderBottomLeftRadius) || 0;
  const addPad = (r: number) => (r >= 99 ? 999 : r > 0 ? Math.round((r + pad) * 10) / 10 : pad);
  return `${addPad(tl)}px ${addPad(tr)}px ${addPad(br)}px ${addPad(bl)}px`;
}

/**
 * 全局最顶层空间导航光标浮层（Portal 至 document.body）：
 * 彻底解决子元素 outline / box-shadow 被父级 overflow: auto/hidden 滚动容器裁切边缘的问题。
 */
export const FocusCursorOverlay: React.FC = () => {
  const ringRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let rafId = 0;
    let currentEl: HTMLElement | null = getCurrentNavFocus();

    const syncPosition = () => {
      const ring = ringRef.current;
      if (!ring) return;

      const marked = document.querySelector<HTMLElement>('[data-knav-focus="true"]');
      const target = marked && isElementVisible(marked) ? marked : null;
      currentEl = target;

      if (!target || target.matches(SKIP_RING_SELECTOR)) {
        ring.style.opacity = '0';
        return;
      }

      const rect = target.getBoundingClientRect();
      if (rect.width <= 1 || rect.height <= 1 || isClippedOutByAncestor(target, rect)) {
        ring.style.opacity = '0';
        return;
      }

      const offset = 2.5;
      ring.style.opacity = '1';
      ring.style.left = `${rect.left - offset}px`;
      ring.style.top = `${rect.top - offset}px`;
      ring.style.width = `${rect.width + offset * 2}px`;
      ring.style.height = `${rect.height + offset * 2}px`;
      ring.style.borderRadius = resolveRingBorderRadius(target, offset);
    };

    const tick = () => {
      syncPosition();
      if (currentEl) {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const startSync = () => {
      syncPosition();
      if (!rafId && currentEl) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const onKnavChange = () => {
      currentEl = getCurrentNavFocus();
      startSync();
    };
    const onScrollOrResize = () => {
      if (currentEl || document.querySelector('[data-knav-focus="true"]')) {
        startSync();
      }
    };

    window.addEventListener('vitrine:knav-change', onKnavChange);
    window.addEventListener('scroll', onScrollOrResize, true);
    window.addEventListener('resize', onScrollOrResize);
    startSync();

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      window.removeEventListener('vitrine:knav-change', onKnavChange);
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, []);

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div ref={ringRef} className="vitrine-focus-cursor" aria-hidden="true" />,
    document.body
  );
};
