import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  CalendarDays,
  ChevronRight,
  Dumbbell,
  Info,
  Play,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import { getProgramDetail, getSessionsSummary, listPrograms } from './api';
import { formatDurationSeconds, formatVolumeSummary } from './format';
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
  onOpenHistorySession?: (sessionId: number) => void;
}

export default function WorkoutOverview({
  initData,
  activeSession,
  activeSessionLoading,
  startWorkout,
  onOpenActiveSession,
  onOpenHistorySession,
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

  const summaryQuery = useQuery({
    queryKey: workoutKeys.sessions.summary(),
    queryFn: ({ signal }) => getSessionsSummary(signal),
    enabled: !!initData,
  });

  const scheduleState = resolveProgramScheduleState(activeProgramDetail.data);
  const nextScheduled = findNextScheduledWorkout(activeProgramDetail.data);
  const hasScheduledEntries = Boolean(
    activeProgramDetail.data &&
      activeProgramDetail.data.weeks.some(
        (week) =>
          week.week_number >= 1 &&
          week.week_number <= Math.max(1, activeProgramDetail.data.duration_weeks) &&
          week.schedule.some((entry) => entry.day_of_week >= 1 && entry.day_of_week <= 7),
      ),
  );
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
  const summary = summaryQuery.data ?? null;
  const overviewPlannedVolume = summary
    ? formatVolumeSummary(
        {
          volume: summary.planned_volume,
          totalSets: summary.planned_working_sets,
          unknownSets: summary.unknown_planned_sets,
        },
        formatNumber,
        t,
      )
    : null;
  const overviewActualVolume = summary
    ? formatVolumeSummary(
        {
          volume: summary.actual_volume,
          totalSets: summary.completed_working_sets,
          unknownSets: summary.unknown_actual_sets,
        },
        formatNumber,
        t,
      )
    : null;
  const activeSessionVolume = activeSession
    ? formatVolumeSummary(
        {
          volume: activeSession.actual_volume,
          totalSets: activeSession.completed_sets,
          unknownSets: activeSession.unknown_actual_sets,
        },
        formatNumber,
        t,
      )
    : null;
  const latestCompleted = summary?.latest_completed ?? null;

  const hasActiveProgram = Boolean(activePrograms.data?.items.length);
  const isOverviewEmpty =
    !activeSession &&
    !hasActiveProgram &&
    !activePrograms.isLoading &&
    !summaryQuery.isLoading &&
    !summaryQuery.isError &&
    summary !== null &&
    summary.completed_sessions === 0;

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
            {t('Рабочих подходов выполнено: {done} из {total}', {
              done: formatNumber(activeSession.completed_sets),
              total: formatNumber(activeSession.working_sets),
            })}
            {' · '}
            {activeSessionVolume?.text}
            {activeSessionVolume?.isIncomplete
              ? ` · ${t('без веса: {count}', { count: formatNumber(activeSessionVolume.unknownSets) })}`
              : ''}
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
          {nextScheduled.isBeforeProgramStart && formattedProgramStart && (
            <div className="workout-info-banner" role="note">
              <Info size={16} aria-hidden="true" />
              <p>
                {t(
                  'Программа ещё не началась (старт {date}). Вы можете запустить эту тренировку досрочно.',
                  { date: formattedProgramStart },
                )}
              </p>
            </div>
          )}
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
                  : scheduleState?.phase === 'in_progress' && hasScheduledEntries
                    ? t('Все запланированные тренировки этой программы уже прошли.')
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

      {initData && summaryQuery.isLoading && (
        <p className="workout-loading">{t('Загружаем статистику…')}</p>
      )}

      {summaryQuery.isError && (
        <div className="workout-error-box" role="alert">
          <p>
            {t('Не удалось загрузить статистику тренировок: {error}', {
              error: friendlyError(summaryQuery.error, t),
            })}
          </p>
          <button
            type="button"
            className="secondary-button compact"
            disabled={summaryQuery.isFetching}
            onClick={() => void summaryQuery.refetch()}
          >
            {t('Повторить')}
          </button>
        </div>
      )}

      {!summaryQuery.isLoading &&
        !summaryQuery.isError &&
        summary !== null &&
        summary.completed_sessions === 0 &&
        !isOverviewEmpty && (
          <article className="workout-card">
            <div className="workout-card-head">
              <TrendingUp size={20} />
              <h2>{t('Статистика')}</h2>
            </div>
            <p className="workout-muted">{t('Завершённых тренировок пока нет.')}</p>
          </article>
        )}

      {!summaryQuery.isLoading &&
        !summaryQuery.isError &&
        summary !== null &&
        summary.completed_sessions > 0 &&
        overviewPlannedVolume &&
        overviewActualVolume && (
          <article className="workout-card">
            <div className="workout-card-head">
              <TrendingUp size={20} />
              <h2>{t('Статистика')}</h2>
            </div>
            <div className="workout-meta-grid">
              <div>
                <small>{t('Завершённых')}</small>
                <b>{formatNumber(summary.completed_sessions)}</b>
              </div>
              <div>
                <small>{t('Рабочих подходов')}</small>
                <b>
                  {formatNumber(summary.completed_working_sets)} /{' '}
                  {formatNumber(summary.planned_working_sets)}
                </b>
              </div>
              <div>
                <small>{t('План объём')}</small>
                <b>{overviewPlannedVolume.text}</b>
              </div>
              <div>
                <small>{t('Факт объём')}</small>
                <b>{overviewActualVolume.text}</b>
              </div>
            </div>
            {overviewPlannedVolume.isIncomplete && (
              <p className="workout-muted">
                {overviewPlannedVolume.isFullyUnknown
                  ? t('Плановый вес не указан (подходов без веса: {count}).', {
                      count: formatNumber(overviewPlannedVolume.unknownSets),
                    })
                  : t('Плановый объём неполный · подходов без указанного веса: {count}.', {
                      count: formatNumber(overviewPlannedVolume.unknownSets),
                    })}
              </p>
            )}
            {overviewActualVolume.isIncomplete && (
              <p className="workout-muted">
                {overviewActualVolume.isFullyUnknown
                  ? t('Вес не указан (подходов без веса: {count}).', {
                      count: formatNumber(overviewActualVolume.unknownSets),
                    })
                  : t('Объём неполный · подходов без указанного веса: {count}.', {
                      count: formatNumber(overviewActualVolume.unknownSets),
                    })}
              </p>
            )}
            {latestCompleted && (
              <button
                type="button"
                className="workout-list-card"
                onClick={() => onOpenHistorySession?.(latestCompleted.id)}
              >
                <div className="workout-card-top">
                  <strong>{t('Последняя: {name}', { name: latestCompleted.name })}</strong>
                </div>
                <small className="workout-muted">
                  {formatDate(new Date(latestCompleted.started_at), {
                    day: 'numeric',
                    month: 'short',
                  })}
                  {' · '}
                  {formatDurationSeconds(latestCompleted.duration_seconds, formatNumber, t)}
                </small>
                <span className="workout-card-chevron">
                  <ChevronRight size={18} />
                </span>
              </button>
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
