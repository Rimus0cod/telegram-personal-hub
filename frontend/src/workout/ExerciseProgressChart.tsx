import { useQuery } from '@tanstack/react-query';
import { RefreshCw, TrendingUp } from 'lucide-react';
import { useI18n } from '../i18n-provider';
import { getExerciseHistory } from './api';
import { workoutKeys } from './queryKeys';

export interface ExerciseProgressChartProps {
  exerciseId: number;
  compact?: boolean;
}

export default function ExerciseProgressChart({
  exerciseId,
  compact = false,
}: ExerciseProgressChartProps) {
  const { t, formatDate, formatNumber } = useI18n();
  const query = useQuery({
    queryKey: workoutKeys.exercises.history(exerciseId),
    queryFn: ({ signal }) => getExerciseHistory(exerciseId, signal),
    retry: false,
  });

  const points = Array.isArray(query.data?.points) ? query.data.points : [];
  const hasWeight = points.some((point) => point.max_weight !== null && point.max_weight > 0);
  const plotted = points
    .map((point) => ({
      point,
      value: hasWeight ? point.max_weight : point.best_reps,
    }))
    .filter(
      (entry): entry is { point: typeof points[number]; value: number } =>
        entry.value !== null && Number.isFinite(entry.value),
    );

  const values = plotted.map((entry) => entry.value);
  const bestValue = values.length > 0 ? Math.max(...values) : null;
  const best1rmCandidates = points
    .map((point) => point.estimated_1rm)
    .filter((value): value is number => value !== null && Number.isFinite(value));
  const best1rm = best1rmCandidates.length > 0 ? Math.max(...best1rmCandidates) : null;

  const min = values.length > 0 ? Math.min(...values) : 0;
  const range = Math.max(1, values.length > 0 ? Math.max(...values) - min : 1);
  const x = (index: number) =>
    plotted.length <= 1 ? 150 : 8 + (284 * index) / (plotted.length - 1);
  const y = (value: number) => 72 - (60 * (value - min)) / range;
  const shortDate = (iso: string) =>
    formatDate(new Date(iso), { day: 'numeric', month: 'short' });

  const recentPoints = [...points].reverse().slice(0, compact ? 3 : 5);

  return (
    <div className={`exercise-progress-card ${compact ? 'is-compact' : ''}`}>
      <div className="workout-card-head">
        <span className="exercise-progress-title">
          <TrendingUp size={15} aria-hidden="true" />
          <strong>{t('Прогресс')}</strong>
        </span>
        {bestValue !== null && (
          <small className="workout-muted">
            {hasWeight
              ? `${t('Макс.')}: ${formatNumber(bestValue)} ${t('кг')}`
              : `${t('Макс.')}: ${formatNumber(bestValue)} ${t('повт.')}`}
            {best1rm !== null ? ` · ${t('1ПМ')} ≈ ${formatNumber(best1rm)} ${t('кг')}` : ''}
          </small>
        )}
      </div>

      {query.isLoading ? (
        <p className="inline-loading">
          <RefreshCw size={13} className="spin" />
          <span>{t('Загружаем историю…')}</span>
        </p>
      ) : query.isError ? (
        <div className="gym-prev-error">
          <p className="workout-muted">{t('Не удалось загрузить историю упражнения.')}</p>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void query.refetch()}
          >
            <RefreshCw size={13} />
            <span>{t('Повторить')}</span>
          </button>
        </div>
      ) : points.length === 0 ? (
        <p className="workout-muted">{t('Пока нет завершённых подходов по этому упражнению')}</p>
      ) : (
        <>
          {plotted.length >= 2 && (
            <>
              <svg
                className="weight-plot"
                viewBox="0 0 300 84"
                role="img"
                aria-label={t('График прогресса упражнения')}
              >
                <polyline
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.5"
                  points={plotted
                    .map((entry, idx) => `${x(idx)},${y(entry.value)}`)
                    .join(' ')}
                />
                {plotted.map((entry, idx) => (
                  <circle
                    key={`${entry.point.session_id}-${idx}`}
                    cx={x(idx)}
                    cy={y(entry.value)}
                    r={3.5}
                    fill="currentColor"
                  />
                ))}
              </svg>
              <div className="hub-row">
                <small>{shortDate(plotted[0].point.date)}</small>
                <small>{shortDate(plotted[plotted.length - 1].point.date)}</small>
              </div>
            </>
          )}

          <div className="exercise-history-list">
            {recentPoints.map((point, idx) => (
              <div key={`${point.session_id}-${idx}`} className="hub-row exercise-history-row">
                <small>{shortDate(point.date)}</small>
                <b>
                  {point.max_weight !== null && point.max_weight > 0
                    ? `${formatNumber(point.max_weight)} ${t('кг')}${point.best_reps !== null ? ` × ${formatNumber(point.best_reps)}` : ''}`
                    : point.best_reps !== null
                      ? `${formatNumber(point.best_reps)} ${t('повт.')}`
                      : '—'}
                </b>
                <small className="workout-muted">
                  {t('подх.: {count}', { count: formatNumber(point.working_sets) })}
                </small>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
