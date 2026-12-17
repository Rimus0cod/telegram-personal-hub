import { useEffect, useRef } from 'react';
import { App } from '@capacitor/app';
import { isNativeAndroid } from './timerNotification';

/**
 * Handles the Android hardware/gesture Back button when running inside Capacitor.
 * Return `true` from `onBack` to consume the event, or `false` to minimize the app.
 */
export function useAndroidBackButton(onBack: () => boolean): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!isNativeAndroid()) return;
    let disposed = false;
    let handle: { remove: () => Promise<void> } | null = null;

    void App.addListener('backButton', () => {
      if (disposed) return;
      const handled = onBackRef.current();
      if (!handled) {
        void App.minimizeApp().catch(() => undefined);
      }
    })
      .then((h) => {
        if (disposed) {
          void h.remove().catch(() => undefined);
        } else {
          handle = h;
        }
      })
      .catch(() => undefined);

    return () => {
      disposed = true;
      if (handle) {
        void handle.remove().catch(() => undefined);
      }
    };
  }, []);
}
