import { useCallback, useEffect, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';

export type ThemePreference = 'system' | 'light' | 'dark';
export type EffectiveTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'personal_hub_theme_v1';

interface SystemUiPluginInterface {
  setAppearance(options: { isDark: boolean }): Promise<{ isDark: boolean }>;
}

const SystemUi = registerPlugin<SystemUiPluginInterface>('SystemUi');

function isNativeAndroid(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

export function loadThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') {
      return raw;
    }
  } catch {
    // Ignore storage errors.
  }
  return 'system';
}

export function saveThemePreference(pref: ThemePreference): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // Ignore storage errors.
  }
}

interface TelegramThemeWebApp {
  colorScheme?: string;
  themeParams?: {
    bg_color?: string;
  };
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  onEvent?: (eventType: string, callback: () => void) => void;
  offEvent?: (eventType: string, callback: () => void) => void;
}

function getTgWebApp(): TelegramThemeWebApp | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { Telegram?: { WebApp?: TelegramThemeWebApp } }).Telegram?.WebApp;
}

export function resolveEffectiveTheme(pref: ThemePreference): EffectiveTheme {
  if (pref === 'light' || pref === 'dark') {
    return pref;
  }
  if (typeof window !== 'undefined') {
    const tgScheme = getTgWebApp()?.colorScheme;
    if (tgScheme === 'dark' || tgScheme === 'light') {
      return tgScheme;
    }
    if (typeof window.matchMedia === 'function') {
      if (window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    }
  }
  return 'light';
}

export function applyTheme(pref: ThemePreference): EffectiveTheme {
  const effective = resolveEffectiveTheme(pref);
  const bg = effective === 'dark' ? '#15171c' : '#f5f6f8';
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = effective;
    document.documentElement.dataset.themePref = pref;
    document.documentElement.style.colorScheme = effective;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', bg);
    }
  }
  const tg = getTgWebApp();
  if (tg) {
    try {
      const targetColor = pref === 'system' ? tg.themeParams?.bg_color || bg : bg;
      tg.setHeaderColor?.(targetColor);
      tg.setBackgroundColor?.(targetColor);
    } catch {
      // Ignore WebView bridge errors on older Telegram clients.
    }
  }
  if (isNativeAndroid() && typeof SystemUi?.setAppearance === 'function') {
    void Promise.resolve(SystemUi.setAppearance({ isDark: effective === 'dark' })).catch(
      () => undefined,
    );
  }
  return effective;
}

export function useThemePreference() {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => loadThemePreference());
  const [effectiveTheme, setEffectiveTheme] = useState<EffectiveTheme>(() =>
    applyTheme(loadThemePreference()),
  );

  const setPreference = useCallback((next: ThemePreference) => {
    saveThemePreference(next);
    setPreferenceState(next);
    setEffectiveTheme(applyTheme(next));
  }, []);

  useEffect(() => {
    setEffectiveTheme(applyTheme(preference));
    if (preference !== 'system' || typeof window === 'undefined') {
      return;
    }
    const onChange = () => {
      setEffectiveTheme(applyTheme('system'));
    };
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    mq?.addEventListener?.('change', onChange);
    const tg = getTgWebApp();
    try {
      tg?.onEvent?.('themeChanged', onChange);
    } catch {
      // Ignore bridge errors.
    }
    return () => {
      mq?.removeEventListener?.('change', onChange);
      try {
        tg?.offEvent?.('themeChanged', onChange);
      } catch {
        // Ignore bridge errors.
      }
    };
  }, [preference]);

  return { preference, effectiveTheme, setPreference };
}
