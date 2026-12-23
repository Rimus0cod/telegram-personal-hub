// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, resolveEffectiveTheme } from './theme';

afterEach(() => {
  delete (window as Window & { Telegram?: unknown }).Telegram;
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.themePref;
  document.documentElement.style.colorScheme = '';
});

describe('theme', () => {
  it('applies explicit light and dark themes and updates Telegram WebApp colors', () => {
    const setHeaderColor = vi.fn();
    const setBackgroundColor = vi.fn();
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: {
        colorScheme: 'dark',
        themeParams: { bg_color: '#111111' },
        setHeaderColor,
        setBackgroundColor,
      },
    };

    expect(applyTheme('light')).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.dataset.themePref).toBe('light');
    expect(document.documentElement.style.colorScheme).toBe('light');
    expect(setHeaderColor).toHaveBeenCalledWith('#f5f6f8');
    expect(setBackgroundColor).toHaveBeenCalledWith('#f5f6f8');

    expect(applyTheme('dark')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.themePref).toBe('dark');
    expect(document.documentElement.style.colorScheme).toBe('dark');
    expect(setHeaderColor).toHaveBeenCalledWith('#15171c');
    expect(setBackgroundColor).toHaveBeenCalledWith('#15171c');
  });

  it('respects Telegram.WebApp.colorScheme when preference is system', () => {
    const setHeaderColor = vi.fn();
    const setBackgroundColor = vi.fn();
    (window as Window & { Telegram?: unknown }).Telegram = {
      WebApp: {
        colorScheme: 'dark',
        themeParams: { bg_color: '#18222d' },
        setHeaderColor,
        setBackgroundColor,
      },
    };

    expect(resolveEffectiveTheme('system')).toBe('dark');
    expect(applyTheme('system')).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.themePref).toBe('system');
    expect(setHeaderColor).toHaveBeenCalledWith('#18222d');
    expect(setBackgroundColor).toHaveBeenCalledWith('#18222d');
  });
});
