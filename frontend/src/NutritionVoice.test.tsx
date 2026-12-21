// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from './i18n-provider';
import Nutrition from './Nutrition';
import type { RequestOptions } from './api/client';

vi.mock('./native/nativeUtils', () => ({
  canUseNativeAudioRecord: () => true,
  startAudioRecordNative: async () => {},
  stopAudioRecordNative: async () => new Blob(['sample'], { type: 'audio/mp4' }),
  cancelAudioRecordNative: async () => {},
}));

afterEach(cleanup);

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

it('keeps audio local by default and lets the user correct text without recording again', async () => {
  const request = openVoice();
  const consent = await screen.findByRole('checkbox', { name: /Распознавание текста с помощью ИИ/ });
  expect((consent as HTMLInputElement).checked).toBe(false);
  expect(screen.queryByLabelText('Язык речи')).toBeNull();
  expect(consent.closest('label')).toBe(document.querySelector('.voice-sheet-body')?.lastElementChild);
  await record();
  const calls = () => request.mock.calls.filter(([path]) => path.startsWith('/nutrition/voice-parse'));
  expect(calls()[0][0]).toBe('/nutrition/voice-parse?lang=ru&speech_lang=ru');
  fireEvent.click(screen.getByText('Исправить текст'));
  const field = screen.getByDisplayValue('Два банана');
  fireEvent.change(field, { target: { value: 'Дві груші' } });
  fireEvent.click(screen.getByText('Разобрать'));
  await screen.findByText('Дві груші');
  expect(calls()).toHaveLength(1);
  expect(request.mock.calls.some(([path]) => path === '/nutrition')).toBe(false);
});

it('sends consent for one recording only and indicates fallback', async () => {
  const request = openVoice();
  fireEvent.click(await screen.findByRole('checkbox', { name: /Распознавание текста с помощью ИИ/ }));
  expect(screen.getByText("Аудио получит Google Gemini")).toBeTruthy();
  await record();
  expect(request.mock.calls.some(([path]) => path.endsWith('speech_lang=ru&cloud=true'))).toBe(true);
  expect(screen.getByText(/Gemini недоступен/)).toBeTruthy();
  fireEvent.click(screen.getByText('Заново'));
  expect((screen.getByRole('checkbox', { name: /Распознавание текста с помощью ИИ/ }) as HTMLInputElement).checked).toBe(false);
});

it('hides the cloud option when the server has disabled it', async () => {
  const request = openVoice(false);
  await waitFor(() => expect(request).toHaveBeenCalledWith('/nutrition/voice-options'));
  expect(screen.queryByRole('checkbox', { name: /Распознавание текста с помощью ИИ/ })).toBeNull();
});
