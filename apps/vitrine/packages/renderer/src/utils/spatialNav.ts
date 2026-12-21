import { sound } from './audioEngine';

export type NavDir = 'up' | 'down' | 'left' | 'right';
export type NavSource = 'keyboard' | 'gamepad';

export interface VitrineNavEventDetail {
  kind: 'dir' | 'confirm' | 'back' | 'more' | 'detail' | 'menu' | 'shoulder' | 'video' | 'search' | 'game_step';
  dir?: NavDir;
  shoulder?: 'l1' | 'r1' | 'l2' | 'r2';
  delta?: -1 | 1;
  source: NavSource;
}

const FOCUS_ATTR = 'data-knav-focus';

const MODAL_SCOPE_PRIORITY = [
  'confirm',
  'card-bundle',
  'manual',
  'search',
  'add-app',
  'game-menu',
  'version',
  'launch',
  'settings',
  'popover',
] as const;

export function dispatchVitrineNav(detail: VitrineNavEventDetail): boolean {
  const ev = new CustomEvent<VitrineNavEventDetail>('vitrine:nav', {
    cancelable: true,
    detail,
  });
  window.dispatchEvent(ev);
  return ev.defaultPrevented;
}

export function isElementVisible(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if (el.closest('[aria-hidden="true"]') || el.classList.contains('is-rail-hidden')) return false;
  const style = window.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden' || style.pointerEvents === 'none') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  return rect.width > 1 && rect.height > 1;
}

export function getTopNavScope(): { kind: string; el: HTMLElement } | null {
  for (const kind of MODAL_SCOPE_PRIORITY) {
    const matches = Array.from(document.querySelectorAll<HTMLElement>(`[data-nav-scope="${kind}"]`));
    for (let i = matches.length - 1; i >= 0; i--) {
      if (isElementVisible(matches[i])) {
        return { kind, el: matches[i] };
      }
    }
  }
  return null;
}

export function clearNavFocus(): void {
  let changed = false;
  document.querySelectorAll<HTMLElement>(`[${FOCUS_ATTR}="true"]`).forEach((node) => {
    node.removeAttribute(FOCUS_ATTR);
    changed = true;
  });
  const active = document.activeElement as HTMLElement | null;
  if (active && active !== document.body && typeof active.blur === 'function') {
    active.blur();
  }
  if (changed) {
    window.dispatchEvent(new CustomEvent('vitrine:knav-change', { detail: { el: null } }));
  }
}

export function getCurrentNavFocus(scopeRoot?: ParentNode | null): HTMLElement | null {
  const marked = Array.from(document.querySelectorAll<HTMLElement>(`[${FOCUS_ATTR}="true"]`)).find(
    (el) => isElementVisible(el) && (!scopeRoot || scopeRoot.contains(el))
  );
  if (marked) return marked;

  const active = document.activeElement as HTMLElement | null;
  if (
    active &&
    active !== document.body &&
    isElementVisible(active) &&
    (!scopeRoot || scopeRoot.contains(active))
  ) {
    return active;
  }
  return null;
}

export function setNavFocus(
  el: HTMLElement | null,
  options: { scroll?: boolean; playSound?: boolean; domFocus?: boolean } = {}
): HTMLElement | null {
  const { scroll = true, playSound = true, domFocus = true } = options;
  if (!el || !isElementVisible(el)) return null;

  const prev = getCurrentNavFocus();
  if (prev !== el) {
    clearNavFocus();
    el.setAttribute(FOCUS_ATTR, 'true');
    if (playSound) sound.playSelect();
  } else {
    el.setAttribute(FOCUS_ATTR, 'true');
  }

  if (domFocus) {
    if (!el.hasAttribute('tabindex') && !['BUTTON', 'A', 'INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName)) {
      el.setAttribute('tabindex', '-1');
    }
    try {
      el.focus({ preventScroll: true });
    } catch {
      // ignore focus failures
    }
  }

  if (scroll) {
    el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  window.dispatchEvent(new CustomEvent('vitrine:knav-change', { detail: { el } }));
  return el;
}

export function getFocusableElements(root: ParentNode): HTMLElement[] {
  const selector = [
    'button:not(:disabled)',
    'a[href]',
    'input:not(:disabled):not([type="hidden"])',
    'select:not(:disabled)',
    'textarea:not(:disabled)',
    'label[data-nav-item="true"]',
    '[data-nav-item="true"]:not([aria-disabled="true"])',
  ].join(', ');

  const seen = new Set<HTMLElement>();
  const result: HTMLElement[] = [];
  root.querySelectorAll<HTMLElement>(selector).forEach((el) => {
    if (seen.has(el)) return;
    if (el.getAttribute('data-nav-skip') === 'true') return;
    if (!isElementVisible(el)) return;
    seen.add(el);
    result.push(el);
  });
  return result;
}

export function focusFirstInScope(root: ParentNode): HTMLElement | null {
  const preferred = root.querySelector<HTMLElement>('[data-nav-default="true"]');
  if (preferred && isElementVisible(preferred)) {
    return setNavFocus(preferred, { playSound: false });
  }
  const items = getFocusableElements(root);
  if (items.length === 0) return null;
  return setNavFocus(items[0], { playSound: false });
}

export function moveSpatialFocus(
  dir: NavDir,
  root?: ParentNode | null,
  currentOverride?: HTMLElement | null
): HTMLElement | null {
  const scopeRoot =
    root || getTopNavScope()?.el || document.querySelector('.vitrine-shell') || document.body;
  const candidates = getFocusableElements(scopeRoot);
  if (candidates.length === 0) return null;

  const cur = currentOverride && isElementVisible(currentOverride) && scopeRoot.contains(currentOverride)
    ? currentOverride
    : getCurrentNavFocus(scopeRoot);

  if (!cur) {
    const def = candidates.find((c) => c.getAttribute('data-nav-default') === 'true') || candidates[0];
    return setNavFocus(def);
  }

  const cr = cur.getBoundingClientRect();
  const cx = cr.left + cr.width / 2;
  const cy = cr.top + cr.height / 2;

  let best: HTMLElement | null = null;
  let bestScore = Infinity;

  for (const cand of candidates) {
    if (cand === cur) continue;
    const r = cand.getBoundingClientRect();
    const tx = r.left + r.width / 2;
    const ty = r.top + r.height / 2;

    const dx = tx - cx;
    const dy = ty - cy;

    let primary = 0;
    let perp = 0;
    let aligned = false;

    if (dir === 'right') {
      if (dx <= 4 && r.left < cr.right - 2) continue;
      if (dx <= 1) continue;
      primary = Math.max(0, r.left - cr.right) * 0.65 + dx * 0.35;
      aligned = r.top < cr.bottom && r.bottom > cr.top;
      perp = Math.abs(dy);
    } else if (dir === 'left') {
      if (dx >= -4 && r.right > cr.left + 2) continue;
      if (dx >= -1) continue;
      primary = Math.max(0, cr.left - r.right) * 0.65 + -dx * 0.35;
      aligned = r.top < cr.bottom && r.bottom > cr.top;
      perp = Math.abs(dy);
    } else if (dir === 'down') {
      if (dy <= 4 && r.top < cr.bottom - 2) continue;
      if (dy <= 1) continue;
      primary = Math.max(0, r.top - cr.bottom) * 0.65 + dy * 0.35;
      aligned = r.left < cr.right && r.right > cr.left;
      perp = Math.abs(dx);
    } else {
      if (dy >= -4 && r.bottom > cr.top + 2) continue;
      if (dy >= -1) continue;
      primary = Math.max(0, cr.top - r.bottom) * 0.65 + -dy * 0.35;
      aligned = r.left < cr.right && r.right > cr.left;
      perp = Math.abs(dx);
    }

    const score = primary + perp * (aligned ? 0.35 : 2.35);
    if (score < bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  return best ? setNavFocus(best) : null;
}

export function setReactInputValue(el: HTMLInputElement | HTMLSelectElement, nextVal: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextVal);
  } else {
    el.value = nextVal;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

export function stepNumberInput(el: HTMLInputElement, delta: 1 | -1, wrap = false): void {
  const step = Number(el.step) || 1;
  const min = el.min !== '' ? Number(el.min) : -Infinity;
  const max = el.max !== '' ? Number(el.max) : Infinity;
  const cur = Number(el.value) || 0;
  let next = cur + delta * step;
  if (wrap && delta > 0 && next > max && Number.isFinite(min)) {
    next = min;
  } else {
    next = Math.max(min, Math.min(max, next));
  }
  setReactInputValue(el, String(next));
  sound.playSelect();
}

export function activateNavElement(el: HTMLElement | null, source: NavSource): boolean {
  if (!el || !isElementVisible(el)) return false;

  if (el instanceof HTMLSelectElement) {
    if (source === 'gamepad' && el.options.length > 0) {
      const nextIdx = (el.selectedIndex + 1) % el.options.length;
      setReactInputValue(el, el.options[nextIdx].value);
      sound.playSelect();
      return true;
    }
    el.focus();
    try {
      (el as HTMLSelectElement & { showPicker?: () => void }).showPicker?.();
    } catch {
      el.click();
    }
    sound.playSelect();
    return true;
  }

  if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'color' || el.type === 'file') {
      el.click();
      sound.playSelect();
      return true;
    }
    if (el.type === 'number' && source === 'gamepad') {
      stepNumberInput(el, 1, true);
      return true;
    }
    el.focus();
    sound.playSelect();
    return true;
  }

  if (el instanceof HTMLTextAreaElement) {
    el.focus();
    sound.playSelect();
    return true;
  }

  if (el.tagName === 'LABEL') {
    const inner = el.querySelector<HTMLElement>('input, select, button');
    if (inner) {
      inner.click();
      sound.playSelect();
      return true;
    }
  }

  sound.playSelect();
  el.click();
  return true;
}

export function scrollActiveContainerWithStick(dx: number, dy: number): void {
  if (Math.abs(dx) < 0.25 && Math.abs(dy) < 0.25) return;
  const scope = getTopNavScope();
  const candidates: HTMLElement[] = [];
  if (scope) {
    candidates.push(
      ...Array.from(scope.el.querySelectorAll<HTMLElement>('.modal-body, .vitrine-scroll, .manual-canvas-wrap'))
    );
    candidates.push(scope.el);
  } else {
    candidates.push(
      ...Array.from(
        document.querySelectorAll<HTMLElement>(
          '.launcher-detail-scroller, .library-grid-scroll, .artbook-list, .scroll-page, .ds-aux-grid, .modal-body'
        )
      )
    );
  }

  for (const box of candidates) {
    if (!isElementVisible(box)) continue;
    const canY = box.scrollHeight > box.clientHeight + 4;
    const canX = box.scrollWidth > box.clientWidth + 4;
    if (!canY && !canX) continue;
    if (canY && Math.abs(dy) >= 0.25) box.scrollTop += dy * 14;
    if (canX && Math.abs(dx) >= 0.25) box.scrollLeft += dx * 14;
    return;
  }
}
