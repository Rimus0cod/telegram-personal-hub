// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from './i18n-provider';
import Nutrition from './Nutrition';
import { loadVoiceAiPreference, saveVoiceAiPreference } from './voiceAiPreference';
import type { RequestOptions } from './api/client';

vi.mock('./native/nativeUtils', () => ({
  canUseNativeAudioRecord: () => true,
  startAudioRecordNative: async () => {},
  stopAudioRecordNative: async () => new Blob(['sample'], { type: 'audio/mp4' }),
  cancelAudioRecordNative: async () => {},
}));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function openVoice(enabled = true) {
  const request = vi.fn(async (path: string, options?: RequestOptions) => {
    if (path === '/nutrition/voice-options') return { gemini: enabled };
    if (path.startsWith('/nutrition/voice-parse')) return { transcript: 'Два банана', provider: 'whisper' };
    if (path === '/nutrition/parse-text') return { transcript: JSON.parse(String(options?.body)).text };
    return [];
  });
  render(<QueryClientProvider client={new QueryClient()}>
    <I18nProvider initial="ru">
      <Nutrition request={request} initData="test" setNotice={vi.fn()} />
    </I18nProvider>
  </QueryClientProvider>);
  fireEvent.click(screen.getByText('Голос'));
  return request;
}

async function record() {
  fireEvent.click(screen.getByText('Начать запись'));
  fireEvent.click(await screen.findByText(/Остановить/));
  await screen.findByText('Два банана');
}

it('uses Gemini by default without a checkbox in the voice sheet and keeps it enabled after retry', async () => {
  const request = openVoice();
  expect(await screen.findByText('Аудио получит Google Gemini')).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: /Распознавание текста с помощью ИИ/ })).toBeNull();
  expect(screen.queryByLabelText('Язык речи')).toBeNull();
  await record();
  const calls = () => request.mock.calls.filter(([path]) => path.startsWith('/nutrition/voice-parse'));
  expect(calls()[0][0]).toBe('/nutrition/voice-parse?lang=ru&speech_lang=ru&cloud=true');
  expect(screen.getByText(/Gemini недоступен/)).toBeTruthy();

  fireEvent.click(screen.getByText('Исправить текст'));
  const field = screen.getByDisplayValue('Два банана');
  fireEvent.change(field, { target: { value: 'Дві груші' } });
  fireEvent.click(screen.getByText('Разобрать'));
  await screen.findByText('Дві груші');
  expect(screen.getByText('Голос или текст · локально на сервере')).toBeTruthy();
  expect(calls()).toHaveLength(1);
  expect(request.mock.calls.some(([path]) => path === '/nutrition')).toBe(false);

  fireEvent.click(screen.getByText('Заново'));
  expect(loadVoiceAiPreference()).toBe(true);
  expect(await screen.findByText('Аудио получит Google Gemini')).toBeTruthy();
});

it('stays local when AI preference is disabled in settings', async () => {
  saveVoiceAiPreference(false);
  const request = openVoice();
  await waitFor(() => expect(request).toHaveBeenCalledWith('/nutrition/voice-options'));
  expect(screen.getByText('Голос или текст · локально на сервере')).toBeTruthy();
  expect(screen.queryByRole('checkbox', { name: /Распознавание текста с помощью ИИ/ })).toBeNull();
  await record();
  const calls = () => request.mock.calls.filter(([path]) => path.startsWith('/nutrition/voice-parse'));
  expect(calls()[0][0]).toBe('/nutrition/voice-parse?lang=ru&speech_lang=ru');
});

it('stays local when the server disables Gemini even if preference is enabled', async () => {
  const request = openVoice(false);
  await waitFor(() => expect(request).toHaveBeenCalledWith('/nutrition/voice-options'));
  expect(screen.getByText('Голос или текст · локально на сервере')).toBeTruthy();
  await record();
  const calls = () => request.mock.calls.filter(([path]) => path.startsWith('/nutrition/voice-parse'));
  expect(calls()[0][0]).toBe('/nutrition/voice-parse?lang=ru&speech_lang=ru');
});
