import { useRef, type TouchEvent } from 'react';

export type SwipeDirection = 'left' | 'right';

interface UseTabSwipeOptions<T extends string> {
  tabs: ReadonlyArray<T>;
  current: T;
  enabled: boolean;
  onSelect: (next: T, direction: SwipeDirection) => void;
}

interface GestureState {
  startX: number;
  startY: number;
  lastX: number;
  startTime: number;
  target: EventTarget | null;
  locked: 'none' | 'horizontal' | 'vertical';
}

const EDGE_GUARD_PX = 24;
const LOCK_THRESHOLD_PX = 10;
const TRIGGER_DISTANCE_PX = 56;
const FLICK_MIN_DISTANCE_PX = 30;
const FLICK_MIN_VELOCITY = 0.35;

const OVERLAY_SELECTOR =
  '.sheet-backdrop, .note-reader-backdrop, .workout-confirm-backdrop, .dialog-backdrop, .custom-select-backdrop, dialog[open]';
const INTERACTIVE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="slider"], [data-no-tab-swipe]';

function hasScrollableHorizontalAncestor(
  target: EventTarget | null,
  boundary: EventTarget | null,
  dx: number,
): boolean {
  let node = target instanceof HTMLElement ? target : null;
  const stop = boundary instanceof HTMLElement ? boundary : null;

  while (node && node !== stop) {
    const overflowX = window.getComputedStyle(node).overflowX;
    if ((overflowX === 'auto' || overflowX === 'scroll') && node.scrollWidth > node.clientWidth + 1) {
      if (dx < 0 && node.scrollLeft < node.scrollWidth - node.clientWidth - 1) return true;
      if (dx > 0 && node.scrollLeft > 1) return true;
    }
    node = node.parentElement;
  }
  return false;
}

export function useTabSwipe<T extends string>({
  tabs,
  current,
  enabled,
  onSelect,
}: UseTabSwipeOptions<T>) {
  const gestureRef = useRef<GestureState | null>(null);

  const reset = () => {
    gestureRef.current = null;
  };

  const onTouchStart = (event: TouchEvent<HTMLElement>) => {
    if (!enabled || !tabs.includes(current)) {
      reset();
      return;
    }
    if (event.touches.length !== 1) {
      reset();
      return;
    }
    const touch = event.touches[0];
    if (touch.clientX < EDGE_GUARD_PX || touch.clientX > window.innerWidth - EDGE_GUARD_PX) {
      reset();
      return;
    }
    if (document.querySelector(OVERLAY_SELECTOR)) {
      reset();
      return;
    }
    const targetEl = event.target instanceof Element ? event.target : null;
    if (targetEl?.closest(INTERACTIVE_SELECTOR)) {
      reset();
      return;
    }

    gestureRef.current = {
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      startTime: performance.now(),
      target: event.target,
      locked: 'none',
    };
  };

  const onTouchMove = (event: TouchEvent<HTMLElement>) => {
    const state = gestureRef.current;
    if (!state || event.touches.length !== 1) {
      if (event.touches.length !== 1) reset();
      return;
    }
    const touch = event.touches[0];
    const dx = touch.clientX - state.startX;
    const dy = touch.clientY - state.startY;
    state.lastX = touch.clientX;

    if (state.locked === 'none' && (Math.abs(dx) > LOCK_THRESHOLD_PX || Math.abs(dy) > LOCK_THRESHOLD_PX)) {
      if (Math.abs(dy) > Math.abs(dx) * 0.8) {
        state.locked = 'vertical';
      } else if (Math.abs(dx) > Math.abs(dy) * 1.2) {
        if (hasScrollableHorizontalAncestor(state.target, event.currentTarget, dx)) {
          state.locked = 'vertical';
        } else {
          state.locked = 'horizontal';
        }
      }
    }
  };

  const onTouchEnd = () => {
    const state = gestureRef.current;
    reset();
    if (!state || state.locked !== 'horizontal' || !enabled) return;

    const idx = tabs.indexOf(current);
    if (idx < 0) return;

    const dx = state.lastX - state.startX;
    const dt = Math.max(1, performance.now() - state.startTime);
    const velocity = Math.abs(dx) / dt;

    if (Math.abs(dx) < TRIGGER_DISTANCE_PX && !(Math.abs(dx) >= FLICK_MIN_DISTANCE_PX && velocity >= FLICK_MIN_VELOCITY)) {
      return;
    }

    if (dx < 0 && idx < tabs.length - 1) {
      onSelect(tabs[idx + 1], 'left');
    } else if (dx > 0 && idx > 0) {
      onSelect(tabs[idx - 1], 'right');
    }
  };

  const onTouchCancel = () => {
    reset();
  };

  return { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel };
}
