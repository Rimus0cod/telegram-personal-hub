// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n-provider';
import ExerciseProgressChart from './ExerciseProgressChart';

const mockGetExerciseHistory = vi.fn();

vi.mock('./api', async () => {
  const actual = await vi.importActual<typeof import('./api')>('./api');
  return {
    ...actual,
    getExerciseHistory: (...args: unknown[]) => mockGetExerciseHistory(...args),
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
  mockGetExerciseHistory.mockReset();
});

afterEach(() => {
  cleanup();
});

describe('ExerciseProgressChart', () => {
  it('renders empty state when no completed sets exist', async () => {
    mockGetExerciseHistory.mockResolvedValueOnce({
      exercise_id: 1,
      exercise_name: 'Bench Press',
      points: [],
    });
    wrap(<ExerciseProgressChart exerciseId={1} />);
    expect(
      await screen.findByText('Пока нет завершённых подходов по этому упражнению'),
    ).toBeTruthy();
  });

  it('renders weight polyline chart and estimated 1RM summary', async () => {
    mockGetExerciseHistory.mockResolvedValueOnce({
      exercise_id: 2,
      exercise_name: 'Squat',
      points: [
        {
          session_id: 10,
          date: '2026-12-10T10:00:00Z',
          session_name: 'Legs',
          max_weight: 90,
          best_reps: 5,
          estimated_1rm: 105,
          total_volume: 900,
          working_sets: 2,
          sets: [{ weight: 90, reps: 5 }],
        },
        {
          session_id: 11,
          date: '2026-12-20T10:00:00Z',
          session_name: 'Legs 2',
          max_weight: 100,
          best_reps: 6,
          estimated_1rm: 120,
          total_volume: 1200,
          working_sets: 2,
          sets: [{ weight: 100, reps: 6 }],
        },
      ],
    });
    wrap(<ExerciseProgressChart exerciseId={2} />);
    expect(await screen.findByLabelText('График прогресса упражнения')).toBeTruthy();
    expect(screen.getByText(/Макс\.: 100 кг/)).toBeTruthy();
    expect(screen.getByText(/1ПМ ≈ 120 кг/)).toBeTruthy();
    expect(screen.getByText('100 кг × 6')).toBeTruthy();
  });

  it('renders reps mode for bodyweight exercises without weight', async () => {
    mockGetExerciseHistory.mockResolvedValueOnce({
      exercise_id: 3,
      exercise_name: 'Pull-ups',
      points: [
        {
          session_id: 20,
          date: '2026-12-12T10:00:00Z',
          session_name: 'Back',
          max_weight: null,
          best_reps: 8,
          estimated_1rm: null,
          total_volume: null,
          working_sets: 3,
          sets: [{ weight: null, reps: 8 }],
        },
        {
          session_id: 21,
          date: '2026-12-19T10:00:00Z',
          session_name: 'Back 2',
          max_weight: null,
          best_reps: 12,
          estimated_1rm: null,
          total_volume: null,
          working_sets: 3,
          sets: [{ weight: null, reps: 12 }],
        },
      ],
    });
    wrap(<ExerciseProgressChart exerciseId={3} />);
    expect(await screen.findByLabelText('График прогресса упражнения')).toBeTruthy();
    expect(screen.getByText(/Макс\.: 12 повт\./)).toBeTruthy();
    expect(screen.getByText('12 повт.')).toBeTruthy();
  });
});
