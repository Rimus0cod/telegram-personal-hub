// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import { I18nProvider } from './i18n-provider';
import { VOICE_AI_STORAGE_KEY } from './voiceAiPreference';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderProfile(geminiAvailable: boolean) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/auth/me')) return jsonResponse({ id: 1, first_name: 'Alex' });
    if (url.includes('/nutrition/voice-options')) return jsonResponse({ gemini: geminiAvailable });
    if (url.includes('/workouts/sessions/active')) return jsonResponse(null);
    return jsonResponse([]);
  });
  vi.stubGlobal('fetch', fetchMock);

  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <I18nProvider initial="ru">
      <QueryClientProvider client={qc}>
        <App />
      </QueryClientProvider>
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Профиль' }));
  return fetchMock;
}

describe('Profile AI voice recognition toggle', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(window, 'scrollTo', { value: vi.fn(), writable: true });
    (window as unknown as Record<string, unknown>).Telegram = {
      WebApp: {
        initData: 'auth_date=1&hash=abc',
        initDataUnsafe: { user: { id: 1, first_name: 'Alex', language_code: 'ru' } },
        ready: vi.fn(),
        expand: vi.fn(),
        BackButton: { show: vi.fn(), hide: vi.fn(), onClick: vi.fn(), offClick: vi.fn() },
      },
    };
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('defaults to enabled, toggles off/on, and persists preference', async () => {
    renderProfile(true);
    const toggle = await screen.findByRole('switch', { name: /ИИ-распознавание голоса/ });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Аудио обрабатывается через Google Gemini')).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Локально на сервере (Whisper)')).toBeInTheDocument();
    expect(window.localStorage.getItem(VOICE_AI_STORAGE_KEY)).toBe('false');

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(window.localStorage.getItem(VOICE_AI_STORAGE_KEY)).toBe('true');
  });

  it('hides the toggle when Gemini is unavailable on the server', async () => {
    const fetchMock = renderProfile(false);
    await waitFor(() => {
      expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/nutrition/voice-options'))).toBe(true);
    });
    expect(screen.queryByRole('switch', { name: /ИИ-распознавание голоса/ })).toBeNull();
  });
});
