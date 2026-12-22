// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import {
  VOICE_AI_STORAGE_KEY,
  loadVoiceAiPreference,
  saveVoiceAiPreference,
  useVoiceAiPreference,
} from './voiceAiPreference';

afterEach(() => {
  window.localStorage.clear();
});

it('defaults to enabled and persists updates', () => {
  expect(loadVoiceAiPreference()).toBe(true);
  saveVoiceAiPreference(false);
  expect(window.localStorage.getItem(VOICE_AI_STORAGE_KEY)).toBe('false');
  expect(loadVoiceAiPreference()).toBe(false);
  saveVoiceAiPreference(true);
  expect(window.localStorage.getItem(VOICE_AI_STORAGE_KEY)).toBe('true');
  expect(loadVoiceAiPreference()).toBe(true);
});

it('syncs multiple hook instances when preference changes', () => {
  const first = renderHook(() => useVoiceAiPreference());
  const second = renderHook(() => useVoiceAiPreference());

  expect(first.result.current.enabled).toBe(true);
  expect(second.result.current.enabled).toBe(true);

  act(() => {
    first.result.current.setEnabled(false);
  });

  expect(first.result.current.enabled).toBe(false);
  expect(second.result.current.enabled).toBe(false);

  act(() => {
    saveVoiceAiPreference(true);
  });

  expect(first.result.current.enabled).toBe(true);
  expect(second.result.current.enabled).toBe(true);
});
