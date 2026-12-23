import { useEffect, useRef, type RefObject, type TouchEvent } from 'react';

export type SwipeDirection = 'left' | 'right';

interface UseTabSwipeOptions<T extends string> {
  tabs: ReadonlyArray<T>;
  current: T;
  enabled: boolean;
  stageRef?: RefObject<HTMLElement | null>;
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
const MAX_DRAG_PX = 140;
const MAX_RUBBER_PX = 34;
const SPRING_BACK_MS = 220;

const OVERLAY_SELECTOR =
  '.sheet-backdrop, .note-reader-backdrop, .workout-confirm-backdrop, .dialog-backdrop, .custom-select-backdrop, dialog[open]';
const INTERACTIVE_SELECTOR =
  'input, textarea, select, [contenteditable="true"], [role="slider"], [data-no-tab-swipe]';

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
    : false;
}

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

function clearStageStyle(el: HTMLElement | null) {
  if (!el) return;
  el.style.transform = '';
  el.style.opacity = '';
  el.style.transition = '';
  el.style.willChange = '';
}

export function useTabSwipe<T extends string>({
  tabs,
  current,
  enabled,
  stageRef,
  onSelect,
}: UseTabSwipeOptions<T>) {
  const gestureRef = useRef<GestureState | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  const cancelResetTimer = () => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  };

  useEffect(
    () => () => {
      cancelResetTimer();
      clearStageStyle(stageRef?.current ?? null);
    },
    // stageRef is a stable React ref object; clear any pending animation style on unmount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const reset = () => {
    gestureRef.current = null;
  };

  const springBack = () => {
    const el = stageRef?.current ?? null;
    if (!el || prefersReducedMotion()) {
      clearStageStyle(el);
      return;
    }
    el.style.transition = `transform ${SPRING_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${SPRING_BACK_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
    el.style.transform = 'translate3d(0, 0, 0)';
    el.style.opacity = '1';
    cancelResetTimer();
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null;
      clearStageStyle(el);
    }, SPRING_BACK_MS + 30);
  };

  const applyDrag = (dx: number) => {
    const el = stageRef?.current ?? null;
    if (!el || prefersReducedMotion()) return;

    const idx = tabs.indexOf(current);
    const atStart = idx <= 0 && dx > 0;
    const atEnd = idx >= tabs.length - 1 && dx < 0;

    let offset: number;
    let opacity = 1;
    if (atStart || atEnd) {
      // Rubber-band resistance at the first/last tab.
      offset = Math.sign(dx) * Math.min(MAX_RUBBER_PX, Math.abs(dx) * 0.22);
      opacity = 1 - Math.min(0.08, Math.abs(offset) / 400);
    } else {
      offset = Math.sign(dx) * Math.min(MAX_DRAG_PX, Math.abs(dx) * 0.78);
      opacity = 1 - Math.min(0.35, Math.abs(offset) / 300);
    }

    cancelResetTimer();
    el.style.willChange = 'transform, opacity';
    el.style.transition = 'none';
    el.style.transform = `translate3d(${offset.toFixed(1)}px, 0, 0)`;
    el.style.opacity = opacity.toFixed(3);
  };

  const onTouchStart = (event: TouchEvent<HTMLElement>) => {
    // Always finish any pending spring-back before early exits so a tap/scroll
    // cannot cancel the cleanup timer and leave transform/will-change stuck.
    if (resetTimerRef.current !== null) {
      cancelResetTimer();
      clearStageStyle(stageRef?.current ?? null);
    }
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
      if (event.touches.length !== 1) {
        if (state?.locked === 'horizontal') springBack();
        reset();
      }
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

    if (state.locked === 'horizontal') {
      applyDrag(dx);
    }
  };

  const onTouchEnd = () => {
    const state = gestureRef.current;
    reset();
    if (!state || state.locked !== 'horizontal' || !enabled) return;

    const idx = tabs.indexOf(current);
    if (idx < 0) {
      springBack();
      return;
    }

    const dx = state.lastX - state.startX;
    const dt = Math.max(1, performance.now() - state.startTime);
    const velocity = Math.abs(dx) / dt;

    if (Math.abs(dx) < TRIGGER_DISTANCE_PX && !(Math.abs(dx) >= FLICK_MIN_DISTANCE_PX && velocity >= FLICK_MIN_VELOCITY)) {
      springBack();
      return;
    }

    if (dx < 0 && idx < tabs.length - 1) {
      clearStageStyle(stageRef?.current ?? null);
      onSelect(tabs[idx + 1], 'left');
    } else if (dx > 0 && idx > 0) {
      clearStageStyle(stageRef?.current ?? null);
      onSelect(tabs[idx - 1], 'right');
    } else {
      springBack();
    }
  };

  const onTouchCancel = () => {
    const wasHorizontal = gestureRef.current?.locked === 'horizontal';
    reset();
    if (wasHorizontal) springBack();
  };

  return { onTouchStart, onTouchMove, onTouchEnd, onTouchCancel };
}
