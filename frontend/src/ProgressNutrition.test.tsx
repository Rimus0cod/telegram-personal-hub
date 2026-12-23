// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from './i18n-provider';
import { Progress, TodayStreak } from './Fitness';

const mockRequest = vi.fn();

vi.mock('./api/client', async () => {
  const actual = await vi.importActual<typeof import('./api/client')>('./api/client');
  return {
    ...actual,
    request: (...args: unknown[]) => mockRequest(...args),
  };
});

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initial="ru">{ui}</I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockRequest.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('TodayStreak & Progress nutrition analytics', () => {
  it('renders streak pill and hides it when streak is zero', async () => {
    mockRequest.mockResolvedValueOnce({ current_streak: 4, best_streak: 7, active_today: true });
    wrap(<TodayStreak day="2026-12-23" />);
    expect(await screen.findByText('Серия: 4 дн.')).toBeTruthy();
    expect(screen.getByText('Рекорд: 7')).toBeTruthy();

    cleanup();
    mockRequest.mockResolvedValueOnce({ current_streak: 0, best_streak: 3, active_today: false });
    const { container } = wrap(<TodayStreak day="2026-12-23" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('.streak-pill')).toBeNull();
  });

  it('renders calorie chart, average kcal, and average macros in Progress', async () => {
    mockRequest.mockImplementation(async (path: string) => {
      if (path === '/progress/weight') return [];
      if (path === '/progress/water') return [];
      if (path === '/progress/training') return { sessions: [], records: [] };
      if (path === '/auth/me') return { calorie_target: 2200, water_target_ml: 2200 };
      if (path === '/progress/nutrition') {
        return [
          { day: '2026-12-23', calories: 2000, protein: 140, carbs: 200, fat: 70, partial_macros: false },
          { day: '2026-12-22', calories: 2400, protein: 160, carbs: 240, fat: 80, partial_macros: false },
        ];
      }
      return [];
    });

    wrap(<Progress day="2026-12-23" />);
    expect(await screen.findByLabelText('График калорий')).toBeTruthy();
    expect(screen.getByText(/2\s?200 ккал\/день/)).toBeTruthy();
    expect(screen.getByText('150 г')).toBeTruthy();
    expect(screen.getByText('75 г')).toBeTruthy();
    expect(screen.getByText('220 г')).toBeTruthy();
  });

  it('marks average macros as partial when any logged day has partial_macros', async () => {
    mockRequest.mockImplementation(async (path: string) => {
      if (path === '/progress/weight') return [];
      if (path === '/progress/water') return [];
      if (path === '/progress/training') return { sessions: [], records: [] };
      if (path === '/auth/me') return { calorie_target: 2200, water_target_ml: 2200 };
      if (path === '/progress/nutrition') {
        return [
          { day: '2026-12-23', calories: 2000, protein: 140, carbs: 200, fat: 70, partial_macros: true },
        ];
      }
      return [];
    });

    wrap(<Progress day="2026-12-23" />);
    expect(await screen.findByText('≥140 г')).toBeTruthy();
    expect(screen.getByText('≥70 г')).toBeTruthy();
    expect(screen.getByText('≥200 г')).toBeTruthy();
    expect(screen.getByText('Часть данных о БЖУ неизвестна')).toBeTruthy();
  });
});
