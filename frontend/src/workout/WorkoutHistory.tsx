import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, ChevronRight, Circle, History } from 'lucide-react';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import { getSessionDetail, getSessionHistory } from './api';
import {
  formatDurationSeconds,
  formatRepRange,
  formatReps,
  formatRestSeconds,
  formatRir,
  formatRpe,
  formatSessionPlannedVolume,
  formatVolumeSummary,
  formatWeight,
} from './format';
import {
  SESSION_EXERCISE_STATUS_LABELS,
  SESSION_STATUS_LABELS,
  SET_TYPE_LABELS,
  labelFor,
} from './labels';
import { workoutKeys } from './queryKeys';
import type { SessionHistoryStatusFilter, SessionSet, SessionSummary } from './types';

export interface WorkoutHistoryProps {
  initData: string;
  initialSessionId?: number | null;
  onClearInitialSession?: () => void;
}

const PAGE_LIMIT = 20;

const STATUS_FILTERS: readonly { id: SessionHistoryStatusFilter; label: string }[] = [
  { id: 'completed', label: 'Завершённые' },
  { id: 'abandoned', label: 'Отменённые' },
  { id: 'in_progress', label: 'В процессе' },
  { id: 'all', label: 'Все' },
];

function deduplicateById(items: SessionSummary[]): SessionSummary[] {
  const seen = new Set<number>();
  const unique: SessionSummary[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      unique.push(item);
    }
  }
  return unique;
}

function SessionSetComparisonRow({ setItem }: { setItem: SessionSet }) {
  const { t, formatNumber } = useI18n();
  const targetRir = formatRir(setItem.target_rir, formatNumber);
  const targetRpe = formatRpe(setItem.target_rpe, formatNumber);
  const actualRir = formatRir(setItem.actual_rir, formatNumber);
  const actualRpe = formatRpe(setItem.actual_rpe, formatNumber);

  const hasPlan =
    setItem.target_reps_min !== null ||
    setItem.target_reps_max !== null ||
    setItem.target_weight !== null ||
    targetRir !== null ||
    targetRpe !== null ||
    setItem.rest_seconds !== null;

  return (
    <div className={`workout-history-set ${setItem.completed ? 'is-completed' : ''}`}>
      <div className="workout-history-set-head">
        <span className="workout-set-num">#{formatNumber(setItem.set_number)}</span>
        <span className="workout-badge">{labelFor(SET_TYPE_LABELS, setItem.set_type, t)}</span>
        <span className="workout-set-state">
          {setItem.completed ? (
            <>
              <CheckCircle2 size={14} />
              <span>{t('Выполнено')}</span>
            </>
          ) : (
            <>
              <Circle size={14} />
              <span>{t('Не выполнен')}</span>
            </>
          )}
        </span>
      </div>

      <div className="workout-compare-grid">
        <div className="workout-compare-col">
          <small>{t('План')}</small>
          <span>
            {hasPlan ? (
              <>
                {formatRepRange(setItem.target_reps_min, setItem.target_reps_max, formatNumber)}
                {' × '}
                {formatWeight(setItem.target_weight, formatNumber, t)}
                {targetRir ? ` · ${targetRir}` : ''}
                {targetRpe ? ` · ${targetRpe}` : ''}
                {setItem.rest_seconds !== null
                  ? ` · ${formatRestSeconds(setItem.rest_seconds, formatNumber, t)}`
                  : ''}
              </>
            ) : (
              '—'
            )}
          </span>
        </div>

        <div className="workout-compare-col">
          <small>{t('Факт')}</small>
          <span>
            {formatReps(setItem.actual_reps, formatNumber)}
            {' × '}
            {formatWeight(setItem.actual_weight, formatNumber, t)}
            {actualRir ? ` · ${actualRir}` : ''}
            {actualRpe ? ` · ${actualRpe}` : ''}
          </span>
        </div>
      </div>

      {setItem.notes && <p className="workout-muted">{setItem.notes}</p>}
    </div>
  );
}

export default function WorkoutHistory({
  initData,
  initialSessionId = null,
  onClearInitialSession,
}: WorkoutHistoryProps) {
  const { t, formatDate, formatNumber } = useI18n();
  const [status, setStatus] = useState<SessionHistoryStatusFilter>('completed');
  const [selectedSessionId, setSelectedSessionId] = useState<number | null>(initialSessionId);

  useEffect(() => {
    if (initialSessionId !== null) {
      setSelectedSessionId(initialSessionId);
    }
  }, [initialSessionId]);

  const historyQuery = useInfiniteQuery({
    queryKey: workoutKeys.sessions.history({ status, limit: PAGE_LIMIT }),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      getSessionHistory({ status, limit: PAGE_LIMIT, offset: pageParam }, signal),
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.offset + lastPage.limit : undefined,
    enabled: !!initData && selectedSessionId === null,
  });

  const sessions = useMemo(
    () => deduplicateById(historyQuery.data?.pages.flatMap((page) => page.items) ?? []),
    [historyQuery.data],
  );

  const detailQuery = useQuery({
    queryKey: workoutKeys.sessions.detail(selectedSessionId ?? 0),
    queryFn: ({ signal }) => getSessionDetail(selectedSessionId!, signal),
    enabled: !!initData && selectedSessionId !== null,
  });

  if (selectedSessionId !== null) {
    const session = detailQuery.data;
    return (
      <div className="workout-panel" role="tabpanel">
        <div className="workout-detail">
          <button
            type="button"
            className="workout-back-button"
            onClick={() => {
              setSelectedSessionId(null);
              onClearInitialSession?.();
            }}
          >
            <ArrowLeft size={17} />
            <span>{t('К истории')}</span>
          </button>

          {detailQuery.isLoading && (
            <p className="workout-loading">{t('Загружаем детали тренировки…')}</p>
          )}

          {detailQuery.isError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить тренировку: {error}', {
                  error: friendlyError(detailQuery.error, t),
                })}
              </p>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => void detailQuery.refetch()}
              >
                {t('Повторить')}
              </button>
            </div>
          )}

          {session && (() => {
            const plannedVol = formatSessionPlannedVolume(session, formatNumber, t);
            const actualVol = formatVolumeSummary(
              {
                volume: session.actual_volume,
                totalSets: session.completed_sets,
                unknownSets: session.unknown_actual_sets,
              },
              formatNumber,
              t,
            );
            return (
              <>
                <article className="workout-card">
                  <div className="workout-card-top">
                    <h2>{session.name}</h2>
                    <span
                      className={`workout-badge ${session.status === 'completed' ? 'accent' : ''}`}
                    >
                      {labelFor(SESSION_STATUS_LABELS, session.status, t)}
                    </span>
                  </div>
                  <p className="workout-meta">
                    {formatDate(new Date(session.started_at), {
                      day: 'numeric',
                      month: 'short',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                    {' · '}
                    {formatDurationSeconds(session.duration_seconds, formatNumber, t)}
                  </p>
                  {session.notes && <p className="workout-muted">{session.notes}</p>}

                  <div className="workout-stats-grid">
                    <div className="workout-stat">
                      <b>
                        {formatNumber(session.completed_sets)} / {formatNumber(session.working_sets)}
                      </b>
                      <span>{t('Рабочих подходов')}</span>
                    </div>
                    <div className="workout-stat">
                      <b>{plannedVol.text}</b>
                      <span>{t('План объём')}</span>
                    </div>
                    <div className="workout-stat">
                      <b>{actualVol.text}</b>
                      <span>{t('Факт объём')}</span>
                    </div>
                  </div>

                  {plannedVol.isIncomplete && (
                    <p className="workout-muted">
                      {plannedVol.isFullyUnknown
                        ? t('Плановый вес не указан (подходов без веса: {count}).', {
                            count: formatNumber(plannedVol.unknownSets),
                          })
                        : t('Плановый объём неполный · подходов без указанного веса: {count}.', {
                            count: formatNumber(plannedVol.unknownSets),
                          })}
                    </p>
                  )}

                  {actualVol.isIncomplete && (
                    <p className="workout-muted">
                      {actualVol.isFullyUnknown
                        ? t('Вес не указан (подходов без веса: {count}).', {
                            count: formatNumber(actualVol.unknownSets),
                          })
                        : t('Объём неполный · подходов без указанного веса: {count}.', {
                            count: formatNumber(actualVol.unknownSets),
                          })}
                    </p>
                  )}
                </article>

              {session.exercises.length === 0 ? (
                <div className="workout-empty">
                  <History size={22} />
                  <b>{t('В этой тренировке нет упражнений')}</b>
                </div>
              ) : (
                session.exercises.map((exercise) => (
                  <article key={exercise.id} className="workout-card">
                    <div className="workout-card-top">
                      <h3>{exercise.exercise_name}</h3>
                      <span className="workout-badge">
                        {labelFor(SESSION_EXERCISE_STATUS_LABELS, exercise.status, t)}
                      </span>
                    </div>
                    {exercise.notes && <p className="workout-muted">{exercise.notes}</p>}
                    <div className="workout-sets-list">
                      {exercise.sets.map((setItem) => (
                        <SessionSetComparisonRow key={setItem.id} setItem={setItem} />
                      ))}
                    </div>
                  </article>
                ))
              )}
              </>
            );
          })()}
        </div>
      </div>
    );
  }

  return (
    <div className="workout-panel" role="tabpanel">
      <div className="workout-chip-row" role="group" aria-label={t('Статус тренировок')}>
        {STATUS_FILTERS.map((filter) => (
          <button
            key={filter.id}
            type="button"
            className={`workout-chip ${status === filter.id ? 'active' : ''}`}
            aria-pressed={status === filter.id}
            onClick={() => setStatus(filter.id)}
          >
            {t(filter.label)}
          </button>
        ))}
      </div>

      {initData && historyQuery.isLoading && (
        <p className="workout-loading">{t('Загружаем историю тренировок…')}</p>
      )}

      {historyQuery.isError && (
        <div className="workout-error-box" role="alert">
          <p>
            {t('Не удалось загрузить историю: {error}', {
              error: friendlyError(historyQuery.error, t),
            })}
          </p>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void historyQuery.refetch()}
          >
            {t('Повторить')}
          </button>
        </div>
      )}

      {historyQuery.data && sessions.length === 0 && (
        <div className="workout-empty">
          <History size={22} />
          <b>{t('Тренировок в истории пока нет')}</b>
          <small>{t('Завершённые и отменённые тренировки будут отображаться здесь.')}</small>
        </div>
      )}

      <div className="workout-list">
        {sessions.map((session) => {
          const actualVol = formatVolumeSummary(
            {
              volume: session.actual_volume,
              totalSets: session.completed_sets,
              unknownSets: session.unknown_actual_sets,
            },
            formatNumber,
            t,
          );
          return (
            <button
              key={session.id}
              type="button"
              className="workout-list-card"
              onClick={() => setSelectedSessionId(session.id)}
            >
              <div className="workout-card-top">
                <strong>{session.name}</strong>
                <span
                  className={`workout-badge ${session.status === 'completed' ? 'accent' : ''}`}
                >
                  {labelFor(SESSION_STATUS_LABELS, session.status, t)}
                </span>
              </div>
              <small className="workout-muted">
                {formatDate(new Date(session.started_at), {
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
                {' · '}
                {formatDurationSeconds(session.duration_seconds, formatNumber, t)}
              </small>
              <small className="workout-muted">
                {t('Рабочих подходов выполнено: {done} из {total}', {
                  done: formatNumber(session.completed_sets),
                  total: formatNumber(session.working_sets),
                })}
                {' · '}
                {actualVol.text}
                {actualVol.isIncomplete
                  ? ` · ${t('без веса: {count}', {
                      count: formatNumber(actualVol.unknownSets),
                    })}`
                  : ''}
              </small>
              <span className="workout-card-chevron">
                <ChevronRight size={18} />
              </span>
            </button>
          );
        })}
      </div>

      {historyQuery.hasNextPage && (
        <button
          type="button"
          className="secondary-button workout-load-more"
          disabled={historyQuery.isFetchingNextPage}
          onClick={() => void historyQuery.fetchNextPage()}
        >
          {historyQuery.isFetchingNextPage ? t('Загружаем…') : t('Загрузить ещё')}
        </button>
      )}
    </div>
  );
}
