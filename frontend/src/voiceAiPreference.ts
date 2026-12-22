import { useCallback, useEffect, useState } from 'react';

export const VOICE_AI_STORAGE_KEY = 'personal_hub_voice_ai_v1';
const VOICE_AI_CHANGE_EVENT = 'personal-hub:voice-ai-change';

export function loadVoiceAiPreference(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(VOICE_AI_STORAGE_KEY);
    if (raw === 'false' || raw === '0') {
      return false;
    }
  } catch {
    // Ignore storage errors and keep default enabled.
  }
  return true;
}

export function saveVoiceAiPreference(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_AI_STORAGE_KEY, enabled ? 'true' : 'false');
    window.dispatchEvent(new Event(VOICE_AI_CHANGE_EVENT));
  } catch {
    // Ignore storage errors.
  }
}

export function useVoiceAiPreference() {
  const [enabled, setEnabledState] = useState<boolean>(() => loadVoiceAiPreference());

  const setEnabled = useCallback((next: boolean) => {
    saveVoiceAiPreference(next);
    setEnabledState(next);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sync = () => {
      setEnabledState(loadVoiceAiPreference());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === VOICE_AI_STORAGE_KEY || event.key === null) {
        sync();
      }
    };
    window.addEventListener(VOICE_AI_CHANGE_EVENT, sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(VOICE_AI_CHANGE_EVENT, sync);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  return { enabled, setEnabled };
}
