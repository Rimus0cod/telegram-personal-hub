import { useCallback, useEffect, useRef, useState } from 'react';

export interface TelegramWebAppUser {
  id?: number;
  first_name?: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  photo_url?: string;
}

export interface TelegramBackButton {
  isVisible?: boolean;
  show?: () => void;
  hide?: () => void;
  onClick?: (cb: () => void) => void;
  offClick?: (cb: () => void) => void;
}

export type TelegramHomeScreenStatus = 'unsupported' | 'unknown' | 'added' | 'missed';

export interface TelegramWebApp {
  initData?: string;
  initDataUnsafe?: {
    user?: TelegramWebAppUser;
  };
  ready?: () => void;
  expand?: () => void;
  close?: () => void;
  showConfirm?: (message: string, callback: (confirmed: boolean) => void) => void;
  BackButton?: TelegramBackButton;
  isVersionAtLeast?: (version: string) => boolean;
  addToHomeScreen?: () => void;
  checkHomeScreenStatus?: (callback?: (status: TelegramHomeScreenStatus) => void) => void;
  onEvent?: (eventType: string, callback: () => void) => void;
  offEvent?: (eventType: string, callback: () => void) => void;
}

export function getTelegramWebApp(): TelegramWebApp | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { Telegram?: { WebApp?: TelegramWebApp } }).Telegram?.WebApp;
}

export function getTelegramInitData(): string {
  return getTelegramWebApp()?.initData ?? '';
}

export function getTelegramUser(): TelegramWebAppUser | undefined {
  return getTelegramWebApp()?.initDataUnsafe?.user;
}

let initialized = false;

export function initTelegramWebApp(): void {
  if (initialized) return;
  const webApp = getTelegramWebApp();
  if (!webApp) return;
  initialized = true;
  try {
    if (typeof webApp.ready === 'function') {
      webApp.ready();
    }
    if (typeof webApp.expand === 'function') {
      webApp.expand();
    }
  } catch {
    // Ignore WebView bridge errors so browser fallback remains safe.
  }
}

export function resetTelegramInitForTests(): void {
  initialized = false;
}

export function useTelegramBackButton(visible: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!visible) return;
    const backButton = getTelegramWebApp()?.BackButton;
    if (!backButton) return;

    const handleClick = () => {
      onBackRef.current();
    };

    try {
      backButton.onClick?.(handleClick);
      backButton.show?.();
    } catch {
      // Ignore bridge errors in unsupported WebViews.
    }

    return () => {
      try {
        backButton.offClick?.(handleClick);
        backButton.hide?.();
      } catch {
        // Ignore bridge errors during cleanup.
      }
    };
  }, [visible]);
}

export interface UseTelegramHomeScreenResult {
  canAdd: boolean;
  status: TelegramHomeScreenStatus;
  addToHomeScreen: () => void;
}

export function useTelegramHomeScreen(): UseTelegramHomeScreenResult {
  const webApp = getTelegramWebApp();
  const versionSupported =
    typeof webApp?.isVersionAtLeast === 'function' ? webApp.isVersionAtLeast('8.0') : true;
  const canAdd = typeof webApp?.addToHomeScreen === 'function' && versionSupported;
  const [status, setStatus] = useState<TelegramHomeScreenStatus>(() =>
    canAdd ? 'unknown' : 'unsupported',
  );

  useEffect(() => {
    const app = getTelegramWebApp();
    if (
      !app ||
      typeof app.addToHomeScreen !== 'function' ||
      (typeof app.isVersionAtLeast === 'function' && !app.isVersionAtLeast('8.0'))
    ) {
      setStatus('unsupported');
      return;
    }
    try {
      app.checkHomeScreenStatus?.((nextStatus) => {
        if (
          nextStatus === 'unsupported' ||
          nextStatus === 'unknown' ||
          nextStatus === 'added' ||
          nextStatus === 'missed'
        ) {
          setStatus(nextStatus);
        }
      });
    } catch {
      setStatus('unsupported');
      return;
    }

    const handleAdded = () => {
      setStatus('added');
    };
    try {
      app.onEvent?.('homeScreenAdded', handleAdded);
    } catch {
      // Ignore bridge errors.
    }
    return () => {
      try {
        app.offEvent?.('homeScreenAdded', handleAdded);
      } catch {
        // Ignore bridge errors during cleanup.
      }
    };
  }, []);

  const addToHomeScreen = useCallback(() => {
    try {
      const app = getTelegramWebApp();
      if (!app || typeof app.addToHomeScreen !== 'function') {
        setStatus('unsupported');
        return;
      }
      app.addToHomeScreen();
    } catch {
      setStatus('unsupported');
    }
  }, []);

  return { canAdd: canAdd && status !== 'unsupported', status, addToHomeScreen };
}
