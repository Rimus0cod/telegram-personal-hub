// @vitest-environment jsdom
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useTabSwipe, type SwipeDirection } from './useTabSwipe';

const TABS = ['home', 'workout', 'nutrition', 'progress', 'profile'] as const;
type Tab = (typeof TABS)[number];

function Harness({
  current,
  enabled = true,
  onSelect,
  children,
}: {
  current: Tab;
  enabled?: boolean;
  onSelect: (next: Tab, direction: SwipeDirection) => void;
  children?: React.ReactNode;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const swipe = useTabSwipe({ tabs: TABS, current, enabled, stageRef, onSelect });
  return (
    <main data-testid="swipe-area" {...swipe}>
      <div ref={stageRef} data-testid="stage">
        {children}
      </div>
    </main>
  );
}

function swipeGesture(el: Element, startX: number, startY: number, endX: number, endY: number) {
  fireEvent.touchStart(el, { touches: [{ clientX: startX, clientY: startY }] });
  const midX = startX + (endX - startX) * 0.4;
  const midY = startY + (endY - startY) * 0.4;
  fireEvent.touchMove(el, { touches: [{ clientX: midX, clientY: midY }] });
  fireEvent.touchMove(el, { touches: [{ clientX: endX, clientY: endY }] });
  fireEvent.touchEnd(el);
}

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', { value: 390, configurable: true });
});

afterEach(() => {
  cleanup();
});

describe('useTabSwipe', () => {
  it('swipes left to next tab and right to previous tab', () => {
    const onSelect = vi.fn();
    const { rerender } = render(<Harness current="home" onSelect={onSelect} />);
    const area = screen.getByTestId('swipe-area');

    swipeGesture(area, 260, 200, 140, 204);
    expect(onSelect).toHaveBeenCalledWith('workout', 'left');

    onSelect.mockClear();
    rerender(<Harness current="workout" onSelect={onSelect} />);
    swipeGesture(area, 120, 200, 240, 205);
    expect(onSelect).toHaveBeenCalledWith('home', 'right');
  });

  it('does not wrap around at first or last tab', () => {
    const onSelect = vi.fn();
    const { rerender } = render(<Harness current="home" onSelect={onSelect} />);
    const area = screen.getByTestId('swipe-area');

    swipeGesture(area, 100, 200, 240, 200);
    expect(onSelect).not.toHaveBeenCalled();

    rerender(<Harness current="profile" onSelect={onSelect} />);
    swipeGesture(area, 260, 200, 100, 200);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores predominantly vertical gestures', () => {
    const onSelect = vi.fn();
    render(<Harness current="home" onSelect={onSelect} />);
    const area = screen.getByTestId('swipe-area');

    swipeGesture(area, 200, 200, 140, 320);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores touches starting inside the system edge-back zone', () => {
    const onSelect = vi.fn();
    render(<Harness current="workout" onSelect={onSelect} />);
    const area = screen.getByTestId('swipe-area');

    swipeGesture(area, 12, 200, 160, 200);
    swipeGesture(area, 380, 200, 220, 200);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores swipes when a sheet backdrop is open or target is an input', () => {
    const onSelect = vi.fn();
    const { container } = render(
      <Harness current="home" onSelect={onSelect}>
        <input data-testid="field" />
      </Harness>,
    );
    const area = screen.getByTestId('swipe-area');

    swipeGesture(screen.getByTestId('field'), 260, 200, 120, 200);
    expect(onSelect).not.toHaveBeenCalled();

    const backdrop = document.createElement('div');
    backdrop.className = 'sheet-backdrop';
    container.appendChild(backdrop);
    swipeGesture(area, 260, 200, 120, 200);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores swipes when a horizontally scrollable ancestor still has room to scroll', () => {
    const onSelect = vi.fn();
    render(
      <Harness current="home" onSelect={onSelect}>
        <div data-testid="strip" style={{ overflowX: 'auto' }}>
          <span data-testid="chip">Chip</span>
        </div>
      </Harness>,
    );

    const strip = screen.getByTestId('strip');
    Object.defineProperty(strip, 'scrollWidth', { value: 600, configurable: true });
    Object.defineProperty(strip, 'clientWidth', { value: 300, configurable: true });
    Object.defineProperty(strip, 'scrollLeft', { value: 0, configurable: true, writable: true });

    // Swiping left should scroll the strip instead of changing tabs.
    swipeGesture(screen.getByTestId('chip'), 260, 200, 120, 200);
    expect(onSelect).not.toHaveBeenCalled();

    // At the left edge, swiping right on a middle tab can switch tabs.
    const onSelectRight = vi.fn();
    cleanup();
    render(
      <Harness current="workout" onSelect={onSelectRight}>
        <div data-testid="strip-2" style={{ overflowX: 'auto' }}>
          <span data-testid="chip-2">Chip</span>
        </div>
      </Harness>,
    );
    const strip2 = screen.getByTestId('strip-2');
    Object.defineProperty(strip2, 'scrollWidth', { value: 600, configurable: true });
    Object.defineProperty(strip2, 'clientWidth', { value: 300, configurable: true });
    Object.defineProperty(strip2, 'scrollLeft', { value: 0, configurable: true, writable: true });

    swipeGesture(screen.getByTestId('chip-2'), 120, 200, 260, 200);
    expect(onSelectRight).toHaveBeenCalledWith('home', 'right');
  });

  it('clears stuck transform and willChange when tapped during spring-back', () => {
    const onSelect = vi.fn();
    render(<Harness current="workout" onSelect={onSelect} />);
    const area = screen.getByTestId('swipe-area');
    const stage = screen.getByTestId('stage');

    // Short horizontal drag (below 56px trigger) starts springBack with translate3d(0, 0, 0).
    swipeGesture(area, 200, 200, 175, 200);
    expect(onSelect).not.toHaveBeenCalled();
    expect(stage.style.transform).toBe('translate3d(0px, 0px, 0px)');
    expect(stage.style.willChange).toBe('transform, opacity');

    // An immediate tap before the 250ms cleanup timer must clear inline styles.
    fireEvent.touchStart(area, { touches: [{ clientX: 180, clientY: 200 }] });
    fireEvent.touchEnd(area);

    expect(stage.style.transform).toBe('');
    expect(stage.style.willChange).toBe('');
    expect(stage.style.opacity).toBe('');
  });
});
