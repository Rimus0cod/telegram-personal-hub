// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from './i18n-provider';
import OnboardingCard, { onboardingStorageKey } from './OnboardingCard';

const mockRequest = vi.fn();

vi.mock('./api/client', async () => {
  const actual = await vi.importActual<typeof import('./api/client')>('./api/client');
  return {
    ...actual,
    request: (...args: unknown[]) => mockRequest(...args),
  };
});

function renderCard(
  profile: {
    id: number;
    calorie_target: number;
    protein_target: number;
    carbs_target: number;
    fat_target: number;
  },
  onSaved = vi.fn(),
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    onSaved,
    ...render(
      <QueryClientProvider client={client}>
        <I18nProvider initial="ru">
          <OnboardingCard profile={profile} day="2026-12-23" onSaved={onSaved} />
        </I18nProvider>
      </QueryClientProvider>,
    ),
  };
}

const DEFAULT_PROFILE = {
  id: 42,
  calorie_target: 2000,
  protein_target: 120,
  carbs_target: 250,
  fat_target: 70,
};

beforeEach(() => {
  localStorage.clear();
  mockRequest.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('OnboardingCard', () => {
  it('renders for default targets when not dismissed', () => {
    renderCard(DEFAULT_PROFILE);
    expect(screen.getByText('Настроим цели за 30 секунд')).toBeTruthy();
  });

  it('does not render when user already customized targets', () => {
    renderCard({ ...DEFAULT_PROFILE, calorie_target: 2300 });
    expect(screen.queryByText('Настроим цели за 30 секунд')).toBeNull();
  });

  it('dismisses and persists flag in localStorage', () => {
    renderCard(DEFAULT_PROFILE);
    fireEvent.click(screen.getByText('Позже'));
    expect(screen.queryByText('Настроим цели за 30 секунд')).toBeNull();
    expect(localStorage.getItem(onboardingStorageKey(42))).toBe('dismissed');
  });

  it('submits preferences and initial weight, then closes and calls onSaved', async () => {
    mockRequest.mockResolvedValue({});
    const { onSaved } = renderCard(DEFAULT_PROFILE);

    fireEvent.click(screen.getByText('Рассчитать норму'));
    expect(screen.getByRole('dialog', { name: 'Быстрая настройка целей' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Возраст'), { target: { value: '30' } });
    fireEvent.change(screen.getByLabelText('Рост, см'), { target: { value: '180' } });
    fireEvent.change(screen.getByLabelText('Вес, кг'), { target: { value: '80' } });

    fireEvent.click(screen.getByText('Применить цели'));

    await waitFor(() => {
      expect(mockRequest).toHaveBeenCalledWith(
        '/auth/preferences',
        expect.objectContaining({ method: 'PATCH' }),
      );
      expect(mockRequest).toHaveBeenCalledWith(
        '/progress/weight/2026-12-23',
        expect.objectContaining({
          method: 'PUT',
          body: JSON.stringify({ grams: 80000 }),
        }),
      );
      expect(onSaved).toHaveBeenCalledWith('Цели КБЖУ настроены');
    });

    expect(localStorage.getItem(onboardingStorageKey(42))).toBe('done');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('Настроим цели за 30 секунд')).toBeNull();
  });
});
