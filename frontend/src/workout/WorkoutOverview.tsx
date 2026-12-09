import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarDays, Dumbbell, Play, RefreshCw, TrendingUp } from 'lucide-react';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import { getProgramDetail, getSessionHistory, listPrograms } from './api';
import { formatDurationSeconds, formatVolume } from './format';
import { DAY_OF_WEEK_LABELS, labelFor } from './labels';
import { workoutKeys } from './queryKeys';
import {
  calendarDateToLocalMidday,
  findNextScheduledWorkout,
  resolveProgramScheduleState,
} from './schedule-utils';
import type { SessionDetail } from './types';
import type { StartWorkoutController } from './useStartWorkoutSession';

export interface WorkoutOverviewProps {
  initData: string;
  activeSession: SessionDetail | null;
  activeSessionLoading: boolean;
  startWorkout: StartWorkoutController;
  onOpenActiveSession: () => void;
}

export default function WorkoutOverview({
  initData,
  activeSession,
  activeSessionLoading,
  startWorkout,
  onOpenActiveSession,
}: WorkoutOverviewProps) {
  const { t, formatDate, formatNumber } = useI18n();
  const [freeName, setFreeName] = useState('');

  const activePrograms = useQuery({
    queryKey: workoutKeys.programs.list({ status: 'active', limit: 10 }),
    queryFn: ({ signal }) => listPrograms({ status: 'active', limit: 10 }, signal),
    enabled: !!initData,
  });

  const primaryProgramId = activePrograms.data?.items[0]?.id;

  const activeProgramDetail = useQuery({
    queryKey: workoutKeys.programs.detail(primaryProgramId ?? 0),
    queryFn: ({ signal }) => getProgramDetail(primaryProgramId!, signal),
    enabled: !!initData && primaryProgramId !== undefined,
  });

  const completedHistory = useQuery({
    queryKey: workoutKeys.sessions.history({ status: 'completed', limit: 50 }),
    queryFn: ({ signal }) => getSessionHistory({ status: 'completed', limit: 50 }, signal),
    enabled: !!initData,
  });

  const scheduleState = resolveProgramScheduleState(activeProgramDetail.data);
  const nextScheduled = findNextScheduledWorkout(activeProgramDetail.data);
  const nextScheduledMidday = calendarDateToLocalMidday(nextScheduled?.scheduledDate);
  const programStartMidday = calendarDateToLocalMidday(
    nextScheduled?.programStartDate ?? scheduleState?.startDate,
  );
  const formattedScheduledDate = nextScheduledMidday
    ? formatDate(nextScheduledMidday, { day: 'numeric', month: 'short' })
    : '';
  const formattedProgramStart = programStartMidday
    ? formatDate(programStartMidday, { day: 'numeric', month: 'short' })
    : '';
  const completedItems = completedHistory.data?.items ?? [];
  const totalCompletedSets = completedItems.reduce((sum, item) => sum + item.completed_sets, 0);
  const totalCompletedVolume = completedItems.reduce((sum, item) => sum + item.actual_volume, 0);
  const latestCompleted = completedItems[0] ?? null;

  const hasActiveProgram = Boolean(activePrograms.data?.items.length);
  const isOverviewEmpty =
    !activeSession &&
    !hasActiveProgram &&
    completedItems.length === 0 &&
    !activePrograms.isLoading &&
    !completedHistory.isLoading;

  function handleStartFree(event: FormEvent) {
    event.preventDefault();
    if (!initData || activeSession || startWorkout.isStarting) return;
    const trimmed = freeName.trim();
    void startWorkout.startFree({ name: trimmed || undefined });
  }

  return (
    <div className="workout-panel" role="tabpanel">
      {activeSessionLoading && initData && (
        <p className="workout-loading">{t('Проверяем активную тренировку…')}</p>
      )}

      {startWorkout.error && (
        <div className="workout-error-box" role="alert">
          <p>{startWorkout.error.message}</p>
          <div className="workout-inline-actions">
            {startWorkout.error.canRetry && (
              <button
                type="button"
                className="secondary-button compact"
                disabled={startWorkout.isStarting}
                onClick={() => void startWorkout.retryLast()}
              >
                <RefreshCw size={14} />
                <span>{t('Повторить')}</span>
              </button>
            )}
            {startWorkout.error.isConflict && (
              <button
                type="button"
                className="primary-button compact"
                onClick={onOpenActiveSession}
              >
                <Play size={14} />
                <span>{t('Открыть тренировку')}</span>
              </button>
            )}
          </div>
        </div>
      )}

      {activeSession && (
        <article className="workout-active-card">
          <div className="workout-active-head">
            <Dumbbell size={20} />
            <div>
              <span className="workout-eyebrow">{t('Активная тренировка')}</span>
              <h2>{activeSession.name}</h2>
            </div>
          </div>
          <p className="workout-meta">
            {t('Подходов выполнено: {done} из {total}', {
              done: formatNumber(activeSession.completed_sets),
              total: formatNumber(activeSession.planned_sets),
            })}
            {' · '}
            {formatVolume(activeSession.actual_volume, formatNumber, t)}
          </p>
          <button
            type="button"
            className="primary-button workout-open-gym"
            onClick={onOpenActiveSession}
          >
            <Play size={16} />
            <span>{t('Открыть тренировку')}</span>
          </button>
        </article>
      )}

      {initData && activePrograms.isLoading && (
        <p className="workout-loading">{t('Загружаем активную программу…')}</p>
      )}

      {activePrograms.isError && (
        <div className="workout-error-box" role="alert">
          <p>
            {t('Не удалось загрузить программы: {error}', {
              error: friendlyError(activePrograms.error, t),
            })}
          </p>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void activePrograms.refetch()}
          >
            {t('Повторить')}
          </button>
        </div>
      )}

      {nextScheduled && (
        <article className="workout-card">
          <div className="workout-card-top">
            <div className="workout-card-head">
              <CalendarDays size={20} />
              <div>
                <span className="workout-eyebrow">
                  {nextScheduled.isBeforeProgramStart
                    ? t('Запланировано до старта программы')
                    : t('Ближайшая по расписанию')}
                </span>
                <h2>
                  {nextScheduled.entry.title ||
                    nextScheduled.entry.template_name ||
                    labelFor(DAY_OF_WEEK_LABELS, nextScheduled.entry.day_of_week, t)}
                </h2>
              </div>
            </div>
            {nextScheduled.isToday ? (
              <span className="workout-badge accent">{t('Сегодня')}</span>
            ) : nextScheduled.isBeforeProgramStart && formattedProgramStart ? (
              <span className="workout-badge">
                {t('Старт {date}', { date: formattedProgramStart })}
              </span>
            ) : formattedScheduledDate ? (
              <span className="workout-badge">{formattedScheduledDate}</span>
            ) : null}
          </div>
          <p className="workout-meta">
            {nextScheduled.programName} ·{' '}
            {t('Неделя {week}', { week: formatNumber(nextScheduled.week.week_number) })} ·{' '}
            {labelFor(DAY_OF_WEEK_LABELS, nextScheduled.entry.day_of_week, t)}
          </p>
          {nextScheduled.isBeforeProgramStart && formattedProgramStart && formattedScheduledDate && (
            <p className="workout-muted">
              {t('Программа начнётся {start} · тренировка {date}', {
                start: formattedProgramStart,
                date: formattedScheduledDate,
              })}
            </p>
          )}
          <p className="workout-muted">
            {t('Упражнений: {exercises} · Подходов: {sets}', {
              exercises: formatNumber(nextScheduled.entry.exercise_count),
              sets: formatNumber(nextScheduled.entry.planned_sets),
            })}
          </p>
          <button
            type="button"
            className="primary-button workout-open-gym"
            disabled={!initData || Boolean(activeSession) || startWorkout.isStarting}
            onClick={() =>
              void startWorkout.startFromSchedule(
                nextScheduled.programId,
                nextScheduled.week.id,
                nextScheduled.entry.id,
              )
            }
          >
            <Play size={16} />
            <span>
              {startWorkout.isStarting
                ? t('Запускаем тренировку…')
                : t('Начать по расписанию')}
            </span>
          </button>
        </article>
      )}

      {hasActiveProgram &&
        !activeProgramDetail.isLoading &&
        !activeProgramDetail.isError &&
        !nextScheduled && (
          <article className="workout-card">
            <div className="workout-card-head">
              <CalendarDays size={20} />
              <h2>{activePrograms.data?.items[0]?.name}</h2>
            </div>
            <p className="workout-muted">
              {scheduleState?.phase === 'before_start' && formattedProgramStart
                ? t('Программа начнётся {date}. В расписании пока нет тренировок.', {
                    date: formattedProgramStart,
                  })
                : scheduleState?.phase === 'completed'
                  ? t('Все запланированные по датам тренировки этой программы завершены.')
                  : t('В активной программе пока нет тренировок в расписании.')}
            </p>
          </article>
        )}

      <article className="workout-card">
        <div className="workout-card-head">
          <Dumbbell size={20} />
          <h2>{t('Свободная тренировка')}</h2>
        </div>
        <p className="workout-muted">
          {activeSession
            ? t('Сначала завершите или отмените активную тренировку.')
            : t('Начните тренировку без шаблона и добавляйте упражнения по ходу.')}
        </p>
        <form className="workout-start-form" onSubmit={handleStartFree}>
          <input
            type="text"
            maxLength={120}
            value={freeName}
            onChange={(event) => setFreeName(event.target.value)}
            placeholder={t('Название тренировки (необязательно)')}
            aria-label={t('Название тренировки (необязательно)')}
            disabled={!initData || Boolean(activeSession) || startWorkout.isStarting}
          />
          <button
            type="submit"
            className="primary-button workout-open-gym"
            disabled={!initData || Boolean(activeSession) || startWorkout.isStarting}
          >
            <Play size={16} />
            <span>
              {startWorkout.isStarting
                ? t('Запускаем тренировку…')
                : t('Начать свободную тренировку')}
            </span>
          </button>
        </form>
      </article>

      {initData && completedHistory.isLoading && (
        <p className="workout-loading">{t('Загружаем статистику…')}</p>
      )}

      {completedHistory.isError && (
        <div className="workout-error-box" role="alert">
          <p>
            {t('Не удалось загрузить статистику тренировок: {error}', {
              error: friendlyError(completedHistory.error, t),
            })}
          </p>
        </div>
      )}

      {completedItems.length > 0 && (
        <article className="workout-card">
          <div className="workout-card-head">
            <TrendingUp size={20} />
            <h2>{t('Статистика')}</h2>
          </div>
          <div className="workout-stats-grid">
            <div className="workout-stat">
              <b>
                {formatNumber(completedItems.length)}
                {completedHistory.data?.has_more ? '+' : ''}
              </b>
              <span>{t('Завершённых')}</span>
            </div>
            <div className="workout-stat">
              <b>{formatNumber(totalCompletedSets)}</b>
              <span>{t('Подходов')}</span>
            </div>
            <div className="workout-stat">
              <b>{formatVolume(totalCompletedVolume, formatNumber, t)}</b>
              <span>{t('Объём')}</span>
            </div>
          </div>
          {latestCompleted && (
            <p className="workout-meta">
              {t('Последняя: {name}', { name: latestCompleted.name })} ·{' '}
              {formatDate(new Date(latestCompleted.started_at), {
                day: 'numeric',
                month: 'short',
              })}
              {' · '}
              {formatDurationSeconds(latestCompleted.duration_seconds, formatNumber, t)}
            </p>
          )}
        </article>
      )}

      {initData && isOverviewEmpty && (
        <div className="workout-empty">
          <Dumbbell size={22} />
          <b>{t('Тренировок пока нет')}</b>
          <small>
            {t('Запустите свободную тренировку выше или выберите программу во вкладке «Программы».')}
          </small>
        </div>
      )}
    </div>
  );
}
