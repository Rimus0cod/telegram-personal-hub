import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowLeft, CalendarDays, ChevronRight, Info, Layers, Play, RefreshCw } from 'lucide-react';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import {
  getProgramDetail,
  getScheduleEntryDetail,
  getTemplateDetail,
  listPrograms,
  listTemplates,
} from './api';
import {
  formatRepRange,
  formatRestSeconds,
  formatRir,
  formatRpe,
  formatVolumeSummary,
  formatWeight,
} from './format';
import {
  DAY_OF_WEEK_LABELS,
  MUSCLE_GROUP_LABELS,
  PROGRAM_STATUS_LABELS,
  SET_TYPE_LABELS,
  WEEK_TYPE_LABELS,
  labelFor,
} from './labels';
import { workoutKeys } from './queryKeys';
import { calendarDateToLocalMidday, resolveProgramScheduleState } from './schedule-utils';
import type {
  ProgramStatusFilter,
  ScheduleSet,
  SessionDetail,
  TemplateSet,
} from './types';
import type { StartWorkoutController } from './useStartWorkoutSession';

export interface WorkoutProgramsProps {
  initData: string;
  activeSession: SessionDetail | null;
  startWorkout: StartWorkoutController;
  onOpenActiveSession: () => void;
}

type ProgramsMode = 'programs' | 'templates';

const PAGE_LIMIT = 20;

function deduplicateById<T extends { id: number }>(items: T[]): T[] {
  const seen = new Set<number>();
  const unique: T[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      unique.push(item);
    }
  }
  return unique;
}

const PROGRAM_STATUS_FILTERS: readonly { id: ProgramStatusFilter; label: string }[] = [
  { id: 'all', label: 'Все' },
  { id: 'active', label: 'Активные' },
  { id: 'draft', label: 'Черновики' },
  { id: 'completed', label: 'Завершённые' },
  { id: 'archived', label: 'Архив' },
];

function PlannedSetRow({
  setItem,
  defaultRestSeconds,
}: {
  setItem: TemplateSet | ScheduleSet;
  defaultRestSeconds: number;
}) {
  const { t, formatNumber } = useI18n();
  const rir = formatRir(setItem.target_rir, formatNumber);
  const rpe = formatRpe(setItem.target_rpe, formatNumber);
  const rest = setItem.rest_seconds !== null ? setItem.rest_seconds : defaultRestSeconds;

  return (
    <div className="workout-set-row">
      <span className="workout-set-num">#{formatNumber(setItem.set_number)}</span>
      <span className="workout-badge">{labelFor(SET_TYPE_LABELS, setItem.set_type, t)}</span>
      <span className="workout-set-metrics">
        {formatRepRange(setItem.target_reps_min, setItem.target_reps_max, formatNumber)}{' '}
        {t('повт.')}
        {' · '}
        {formatWeight(setItem.target_weight, formatNumber, t)}
        {rir ? ` · ${rir}` : ''}
        {rpe ? ` · ${rpe}` : ''}
        {' · '}
        {t('Отдых {time}', { time: formatRestSeconds(rest, formatNumber, t) })}
      </span>
    </div>
  );
}

export default function WorkoutPrograms({
  initData,
  activeSession,
  startWorkout,
  onOpenActiveSession,
}: WorkoutProgramsProps) {
  const { t, formatDate, formatNumber } = useI18n();
  const [mode, setMode] = useState<ProgramsMode>('programs');
  const [statusFilter, setStatusFilter] = useState<ProgramStatusFilter>('all');
  const [selectedProgramId, setSelectedProgramId] = useState<number | null>(null);
  const [selectedWeekId, setSelectedWeekId] = useState<number | null>(null);
  const [selectedEntryId, setSelectedEntryId] = useState<number | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState<number | null>(null);

  const programsQuery = useInfiniteQuery({
    queryKey: workoutKeys.programs.list({ status: statusFilter, limit: PAGE_LIMIT }),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      listPrograms({ status: statusFilter, limit: PAGE_LIMIT, offset: pageParam }, signal),
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.offset + lastPage.limit : undefined,
    enabled: !!initData && mode === 'programs' && selectedProgramId === null,
  });

  const programs = useMemo(
    () => deduplicateById(programsQuery.data?.pages.flatMap((page) => page.items ?? []) ?? []),
    [programsQuery.data],
  );

  const programDetailQuery = useQuery({
    queryKey: workoutKeys.programs.detail(selectedProgramId ?? 0),
    queryFn: ({ signal }) => getProgramDetail(selectedProgramId!, signal),
    enabled: !!initData && mode === 'programs' && selectedProgramId !== null,
  });

  const sortedWeeks = [...(programDetailQuery.data?.weeks ?? [])].sort(
    (a, b) => a.week_number - b.week_number,
  );
  const detailScheduleState = resolveProgramScheduleState(programDetailQuery.data);
  const detailStartMidday = calendarDateToLocalMidday(detailScheduleState?.startDate);
  const detailStartFormatted = detailStartMidday
    ? formatDate(detailStartMidday, { day: 'numeric', month: 'short' })
    : '';

  useEffect(() => {
    if (sortedWeeks.length === 0) {
      setSelectedWeekId(null);
      return;
    }
    if (selectedWeekId === null || !sortedWeeks.some((w) => w.id === selectedWeekId)) {
      const activeWeek =
        detailScheduleState?.phase === 'in_progress' &&
        detailScheduleState.currentWeekNumber !== null
          ? sortedWeeks.find((w) => w.week_number === detailScheduleState.currentWeekNumber)
          : undefined;
      setSelectedWeekId((activeWeek ?? sortedWeeks[0]).id);
    }
  }, [
    programDetailQuery.data?.id,
    sortedWeeks.length,
    detailScheduleState?.phase,
    detailScheduleState?.currentWeekNumber,
  ]);

  const currentWeek =
    sortedWeeks.find((week) => week.id === selectedWeekId) ?? sortedWeeks[0] ?? null;

  const scheduleEntryDetailQuery = useQuery({
    queryKey: workoutKeys.programs.scheduleEntry(
      selectedProgramId ?? 0,
      currentWeek?.id ?? 0,
      selectedEntryId ?? 0,
    ),
    queryFn: ({ signal }) =>
      getScheduleEntryDetail(selectedProgramId!, currentWeek!.id, selectedEntryId!, signal),
    enabled:
      !!initData &&
      mode === 'programs' &&
      selectedProgramId !== null &&
      currentWeek !== null &&
      selectedEntryId !== null,
  });

  const templatesQuery = useInfiniteQuery({
    queryKey: workoutKeys.templates.list({ limit: PAGE_LIMIT }),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      listTemplates({ limit: PAGE_LIMIT, offset: pageParam }, signal),
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.offset + lastPage.limit : undefined,
    enabled: !!initData && mode === 'templates' && selectedTemplateId === null,
  });

  const templates = useMemo(
    () => deduplicateById(templatesQuery.data?.pages.flatMap((page) => page.items ?? []) ?? []),
    [templatesQuery.data],
  );

  const templateDetailQuery = useQuery({
    queryKey: workoutKeys.templates.detail(selectedTemplateId ?? 0),
    queryFn: ({ signal }) => getTemplateDetail(selectedTemplateId!, signal),
    enabled: !!initData && mode === 'templates' && selectedTemplateId !== null,
  });

  function switchMode(nextMode: ProgramsMode) {
    setMode(nextMode);
    setSelectedProgramId(null);
    setSelectedWeekId(null);
    setSelectedEntryId(null);
    setSelectedTemplateId(null);
  }

  return (
    <div className="workout-panel" role="tabpanel">
      <div className="workout-subtabs" role="tablist" aria-label={t('Программы и шаблоны')}>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'programs'}
          className={mode === 'programs' ? 'active' : ''}
          onClick={() => switchMode('programs')}
        >
          {t('Программы')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'templates'}
          className={mode === 'templates' ? 'active' : ''}
          onClick={() => switchMode('templates')}
        >
          {t('Шаблоны')}
        </button>
      </div>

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

      {mode === 'programs' && selectedProgramId === null && (
        <>
          <div className="workout-chip-row" role="group" aria-label={t('Статус программы')}>
            {PROGRAM_STATUS_FILTERS.map((filter) => (
              <button
                key={filter.id}
                type="button"
                className={`workout-chip ${statusFilter === filter.id ? 'active' : ''}`}
                aria-pressed={statusFilter === filter.id}
                onClick={() => setStatusFilter(filter.id)}
              >
                {t(filter.label)}
              </button>
            ))}
          </div>

          {initData && programsQuery.isLoading && (
            <p className="workout-loading">{t('Загружаем программы…')}</p>
          )}

          {programsQuery.isError && !programsQuery.isFetchNextPageError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить программы: {error}', {
                  error: friendlyError(programsQuery.error, t),
                })}
              </p>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => void programsQuery.refetch()}
              >
                {t('Повторить')}
              </button>
            </div>
          )}

          {programsQuery.data && programs.length === 0 && (
            <div className="workout-empty">
              <CalendarDays size={22} />
              <b>{t('Программ пока нет')}</b>
              <small>{t('Программы появятся здесь после создания или смены фильтра.')}</small>
            </div>
          )}

          <div className="workout-list">
            {programs.map((program) => (
              <button
                key={program.id}
                type="button"
                className="workout-list-card"
                onClick={() => {
                  setSelectedProgramId(program.id);
                  setSelectedWeekId(null);
                  setSelectedEntryId(null);
                }}
              >
                <div className="workout-card-top">
                  <strong>{program.name}</strong>
                  <span
                    className={`workout-badge ${program.status === 'active' ? 'accent' : ''}`}
                  >
                    {labelFor(PROGRAM_STATUS_LABELS, program.status, t)}
                  </span>
                </div>
                <small className="workout-muted">
                  {t('Недель: {weeks} (длительность {duration})', {
                    weeks: formatNumber(program.weeks_count),
                    duration: formatNumber(program.duration_weeks),
                  })}
                  {program.goal ? ` · ${program.goal}` : ''}
                  {(() => {
                    const startMidday = calendarDateToLocalMidday(program.start_date);
                    return startMidday
                      ? ` · ${formatDate(startMidday, { day: 'numeric', month: 'short' })}`
                      : '';
                  })()}
                </small>
                <span className="workout-card-chevron">
                  <ChevronRight size={18} />
                </span>
              </button>
            ))}
          </div>

          {programsQuery.isFetchNextPageError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить следующую страницу: {error}', {
                  error: friendlyError(programsQuery.error, t),
                })}
              </p>
              <button
                type="button"
                className="secondary-button compact"
                disabled={programsQuery.isFetchingNextPage}
                onClick={() => {
                  if (!programsQuery.isFetchingNextPage) {
                    void programsQuery.fetchNextPage();
                  }
                }}
              >
                {programsQuery.isFetchingNextPage ? t('Загружаем…') : t('Повторить')}
              </button>
            </div>
          )}

          {programsQuery.hasNextPage && !programsQuery.isFetchNextPageError && (
            <button
              type="button"
              className="secondary-button workout-load-more"
              disabled={programsQuery.isFetchingNextPage}
              onClick={() => {
                if (!programsQuery.isFetchingNextPage) {
                  void programsQuery.fetchNextPage();
                }
              }}
            >
              {programsQuery.isFetchingNextPage ? t('Загружаем…') : t('Загрузить ещё')}
            </button>
          )}
        </>
      )}

      {mode === 'programs' && selectedProgramId !== null && selectedEntryId === null && (
        <div className="workout-detail">
          <button
            type="button"
            className="workout-back-button"
            onClick={() => {
              setSelectedProgramId(null);
              setSelectedWeekId(null);
            }}
          >
            <ArrowLeft size={17} />
            <span>{t('К программам')}</span>
          </button>

          {programDetailQuery.isLoading && (
            <p className="workout-loading">{t('Загружаем программу…')}</p>
          )}

          {programDetailQuery.isError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить программу: {error}', {
                  error: friendlyError(programDetailQuery.error, t),
                })}
              </p>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => void programDetailQuery.refetch()}
              >
                {t('Повторить')}
              </button>
            </div>
          )}

          {programDetailQuery.data && (
            <>
              <article className="workout-card">
                <div className="workout-card-top">
                  <h2>{programDetailQuery.data.name}</h2>
                  <span
                    className={`workout-badge ${programDetailQuery.data.status === 'active' ? 'accent' : ''}`}
                  >
                    {labelFor(PROGRAM_STATUS_LABELS, programDetailQuery.data.status, t)}
                  </span>
                </div>
                {programDetailQuery.data.description && (
                  <p className="workout-muted">{programDetailQuery.data.description}</p>
                )}
                <p className="workout-meta">
                  {t('Недель: {weeks} (длительность {duration})', {
                    weeks: formatNumber(programDetailQuery.data.weeks_count),
                    duration: formatNumber(programDetailQuery.data.duration_weeks),
                  })}
                  {programDetailQuery.data.goal ? ` · ${programDetailQuery.data.goal}` : ''}
                </p>
                {detailScheduleState && detailStartFormatted && (
                  <p className="workout-muted">
                    {detailScheduleState.phase === 'before_start'
                      ? t('Начало программы: {date}', { date: detailStartFormatted })
                      : detailScheduleState.phase === 'in_progress' &&
                          detailScheduleState.currentWeekNumber !== null
                        ? t('Текущая неделя: {week} · старт {date}', {
                            week: formatNumber(detailScheduleState.currentWeekNumber),
                            date: detailStartFormatted,
                          })
                        : t('По датам завершена · старт {date}', {
                            date: detailStartFormatted,
                          })}
                  </p>
                )}
              </article>

              {sortedWeeks.length === 0 ? (
                <div className="workout-empty">
                  <CalendarDays size={22} />
                  <b>{t('В программе пока нет недель')}</b>
                </div>
              ) : (
                <>
                  <div className="workout-chip-row" role="tablist" aria-label={t('Недели')}>
                    {sortedWeeks.map((week) => (
                      <button
                        key={week.id}
                        type="button"
                        role="tab"
                        aria-selected={currentWeek?.id === week.id}
                        className={`workout-chip ${currentWeek?.id === week.id ? 'active' : ''}`}
                        onClick={() => setSelectedWeekId(week.id)}
                      >
                        {t('Неделя {week}', { week: formatNumber(week.week_number) })}
                      </button>
                    ))}
                  </div>

                  {currentWeek && (
                    <article className="workout-card">
                      <div className="workout-card-top">
                        <strong>
                          {currentWeek.name ||
                            t('Неделя {week}', { week: formatNumber(currentWeek.week_number) })}
                        </strong>
                        <span className="workout-badge">
                          {labelFor(WEEK_TYPE_LABELS, currentWeek.week_type, t)}
                        </span>
                      </div>
                      {currentWeek.notes && <p className="workout-muted">{currentWeek.notes}</p>}

                      {currentWeek.schedule.length === 0 ? (
                        <p className="workout-muted">{t('На этой неделе тренировок нет.')}</p>
                      ) : (
                        <div className="workout-list">
                          {[...currentWeek.schedule]
                            .sort(
                              (a, b) =>
                                a.day_of_week - b.day_of_week ||
                                a.sort_order - b.sort_order ||
                                a.id - b.id,
                            )
                            .map((entry) => {
                              const entryVol = formatVolumeSummary(
                                {
                                  volume: entry.planned_volume,
                                  totalSets: entry.working_sets,
                                  unknownSets: entry.unknown_weight_sets,
                                },
                                formatNumber,
                                t,
                              );
                              return (
                                <button
                                  key={entry.id}
                                  type="button"
                                  className="workout-list-card"
                                  onClick={() => setSelectedEntryId(entry.id)}
                                >
                                  <div className="workout-card-top">
                                    <strong>
                                      {entry.title ||
                                        entry.template_name ||
                                        labelFor(DAY_OF_WEEK_LABELS, entry.day_of_week, t)}
                                    </strong>
                                    <span className="workout-badge">
                                      {labelFor(DAY_OF_WEEK_LABELS, entry.day_of_week, t)}
                                    </span>
                                  </div>
                                  <small className="workout-muted">
                                    {t('Упражнений: {exercises} · Подходов: {sets}', {
                                      exercises: formatNumber(entry.exercise_count),
                                      sets: formatNumber(entry.planned_sets),
                                    })}
                                    {' · '}
                                    {entryVol.text}
                                    {entryVol.isIncomplete
                                      ? ` · ${t('без веса: {count}', {
                                          count: formatNumber(entryVol.unknownSets),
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
                      )}
                    </article>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}

      {mode === 'programs' && selectedProgramId !== null && selectedEntryId !== null && (
        <div className="workout-detail">
          <button
            type="button"
            className="workout-back-button"
            onClick={() => setSelectedEntryId(null)}
          >
            <ArrowLeft size={17} />
            <span>{t('К расписанию недели')}</span>
          </button>

          {scheduleEntryDetailQuery.isLoading && (
            <p className="workout-loading">{t('Загружаем тренировку из расписания…')}</p>
          )}

          {scheduleEntryDetailQuery.isError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить тренировку: {error}', {
                  error: friendlyError(scheduleEntryDetailQuery.error, t),
                })}
              </p>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => void scheduleEntryDetailQuery.refetch()}
              >
                {t('Повторить')}
              </button>
            </div>
          )}

          {scheduleEntryDetailQuery.data && currentWeek && (() => {
            const entryDetail = scheduleEntryDetailQuery.data;
            const entryDetailVol = formatVolumeSummary(
              {
                volume: entryDetail.planned_volume,
                totalSets: entryDetail.working_sets,
                unknownSets: entryDetail.unknown_weight_sets,
              },
              formatNumber,
              t,
            );
            return (
              <>
                <article className="workout-card">
                  <div className="workout-card-top">
                    <h2>
                      {entryDetail.title ||
                        entryDetail.template_name ||
                        labelFor(DAY_OF_WEEK_LABELS, entryDetail.day_of_week, t)}
                    </h2>
                    <span className="workout-badge">
                      {labelFor(DAY_OF_WEEK_LABELS, entryDetail.day_of_week, t)}
                    </span>
                  </div>
                  {entryDetail.notes && <p className="workout-muted">{entryDetail.notes}</p>}
                  <p className="workout-meta">
                    {t('Упражнений: {exercises} · Подходов: {sets}', {
                      exercises: formatNumber(entryDetail.exercise_count),
                      sets: formatNumber(entryDetail.planned_sets),
                    })}
                    {' · '}
                    {entryDetailVol.text}
                  </p>
                  {entryDetailVol.isIncomplete && (
                    <p className="workout-muted">
                      {entryDetailVol.isFullyUnknown
                        ? t('Вес не указан (подходов без веса: {count}).', {
                            count: formatNumber(entryDetailVol.unknownSets),
                          })
                        : t('Объём неполный · подходов без указанного веса: {count}.', {
                            count: formatNumber(entryDetailVol.unknownSets),
                          })}
                    </p>
                  )}
                {detailScheduleState?.phase === 'before_start' && detailStartFormatted && (
                  <div className="workout-info-banner" role="note">
                    <Info size={16} aria-hidden="true" />
                    <p>
                      {t(
                        'Программа ещё не началась (старт {date}). Вы можете запустить эту тренировку досрочно.',
                        { date: detailStartFormatted },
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
                      selectedProgramId,
                      currentWeek.id,
                      scheduleEntryDetailQuery.data.id,
                    )
                  }
                >
                  <Play size={16} />
                  <span>
                    {startWorkout.isStarting
                      ? t('Запускаем тренировку…')
                      : activeSession
                        ? t('Сначала завершите активную тренировку')
                        : t('Начать тренировку')}
                  </span>
                </button>
              </article>

              {scheduleEntryDetailQuery.data.exercises.length === 0 ? (
                <div className="workout-empty">
                  <Layers size={22} />
                  <b>{t('Упражнений пока нет')}</b>
                </div>
              ) : (
                scheduleEntryDetailQuery.data.exercises.map((exercise) => (
                  <article key={exercise.id} className="workout-card">
                    <div className="workout-card-top">
                      <h3>{exercise.exercise_name}</h3>
                      <small className="workout-muted">
                        {t('Отдых {time}', {
                          time: formatRestSeconds(exercise.rest_seconds, formatNumber, t),
                        })}
                      </small>
                    </div>
                    {exercise.notes && <p className="workout-muted">{exercise.notes}</p>}
                    <div className="workout-sets-list">
                      {exercise.sets.map((setItem) => (
                        <PlannedSetRow
                          key={setItem.id}
                          setItem={setItem}
                          defaultRestSeconds={exercise.rest_seconds}
                        />
                      ))}
                    </div>
                  </article>
                ))
              )}
              </>
            );
          })()}
        </div>
      )}

      {mode === 'templates' && selectedTemplateId === null && (
        <>
          {initData && templatesQuery.isLoading && (
            <p className="workout-loading">{t('Загружаем шаблоны…')}</p>
          )}

          {templatesQuery.isError && !templatesQuery.isFetchNextPageError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить шаблоны: {error}', {
                  error: friendlyError(templatesQuery.error, t),
                })}
              </p>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => void templatesQuery.refetch()}
              >
                {t('Повторить')}
              </button>
            </div>
          )}

          {templatesQuery.data && templates.length === 0 && (
            <div className="workout-empty">
              <Layers size={22} />
              <b>{t('Шаблонов пока нет')}</b>
              <small>{t('Созданные шаблоны тренировок появятся в этом списке.')}</small>
            </div>
          )}

          <div className="workout-list">
            {templates.map((template) => {
              const templateVol = formatVolumeSummary(
                {
                  volume: template.planned_volume,
                  totalSets: template.working_sets,
                  unknownSets: template.unknown_weight_sets,
                },
                formatNumber,
                t,
              );
              return (
                <button
                  key={template.id}
                  type="button"
                  className="workout-list-card"
                  onClick={() => setSelectedTemplateId(template.id)}
                >
                  <div className="workout-card-top">
                    <strong>{template.name}</strong>
                  </div>
                  <small className="workout-muted">
                    {t('Упражнений: {exercises} · Подходов: {sets}', {
                      exercises: formatNumber(template.exercise_count),
                      sets: formatNumber(template.planned_sets),
                    })}
                    {' · '}
                    {templateVol.text}
                    {templateVol.isIncomplete
                      ? ` · ${t('без веса: {count}', {
                          count: formatNumber(templateVol.unknownSets),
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

          {templatesQuery.isFetchNextPageError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить следующую страницу: {error}', {
                  error: friendlyError(templatesQuery.error, t),
                })}
              </p>
              <button
                type="button"
                className="secondary-button compact"
                disabled={templatesQuery.isFetchingNextPage}
                onClick={() => {
                  if (!templatesQuery.isFetchingNextPage) {
                    void templatesQuery.fetchNextPage();
                  }
                }}
              >
                {templatesQuery.isFetchingNextPage ? t('Загружаем…') : t('Повторить')}
              </button>
            </div>
          )}

          {templatesQuery.hasNextPage && !templatesQuery.isFetchNextPageError && (
            <button
              type="button"
              className="secondary-button workout-load-more"
              disabled={templatesQuery.isFetchingNextPage}
              onClick={() => {
                if (!templatesQuery.isFetchingNextPage) {
                  void templatesQuery.fetchNextPage();
                }
              }}
            >
              {templatesQuery.isFetchingNextPage ? t('Загружаем…') : t('Загрузить ещё')}
            </button>
          )}
        </>
      )}

      {mode === 'templates' && selectedTemplateId !== null && (
        <div className="workout-detail">
          <button
            type="button"
            className="workout-back-button"
            onClick={() => setSelectedTemplateId(null)}
          >
            <ArrowLeft size={17} />
            <span>{t('К шаблонам')}</span>
          </button>

          {templateDetailQuery.isLoading && (
            <p className="workout-loading">{t('Загружаем шаблон…')}</p>
          )}

          {templateDetailQuery.isError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить шаблон: {error}', {
                  error: friendlyError(templateDetailQuery.error, t),
                })}
              </p>
              <button
                type="button"
                className="secondary-button compact"
                onClick={() => void templateDetailQuery.refetch()}
              >
                {t('Повторить')}
              </button>
            </div>
          )}

          {templateDetailQuery.data && (() => {
            const templateDetail = templateDetailQuery.data;
            const templateDetailVol = formatVolumeSummary(
              {
                volume: templateDetail.planned_volume,
                totalSets: templateDetail.working_sets,
                unknownSets: templateDetail.unknown_weight_sets,
              },
              formatNumber,
              t,
            );
            return (
              <>
                <article className="workout-card">
                  <h2>{templateDetail.name}</h2>
                  {templateDetail.description && (
                    <p className="workout-muted">{templateDetail.description}</p>
                  )}
                  <p className="workout-meta">
                    {t('Упражнений: {exercises} · Подходов: {sets}', {
                      exercises: formatNumber(templateDetail.exercise_count),
                      sets: formatNumber(templateDetail.planned_sets),
                    })}
                    {' · '}
                    {templateDetailVol.text}
                  </p>
                  {templateDetailVol.isIncomplete && (
                    <p className="workout-muted">
                      {templateDetailVol.isFullyUnknown
                        ? t('Вес не указан (подходов без веса: {count}).', {
                            count: formatNumber(templateDetailVol.unknownSets),
                          })
                        : t('Объём неполный · подходов без указанного веса: {count}.', {
                            count: formatNumber(templateDetailVol.unknownSets),
                          })}
                    </p>
                  )}
                <button
                  type="button"
                  className="primary-button workout-open-gym"
                  disabled={!initData || Boolean(activeSession) || startWorkout.isStarting}
                  onClick={() => void startWorkout.startFromTemplate(templateDetailQuery.data.id)}
                >
                  <Play size={16} />
                  <span>
                    {startWorkout.isStarting
                      ? t('Запускаем тренировку…')
                      : activeSession
                        ? t('Сначала завершите активную тренировку')
                        : t('Начать из шаблона')}
                  </span>
                </button>
              </article>

              {templateDetailQuery.data.exercises.length === 0 ? (
                <div className="workout-empty">
                  <Layers size={22} />
                  <b>{t('В шаблоне пока нет упражнений')}</b>
                </div>
              ) : (
                templateDetailQuery.data.exercises.map((exercise) => (
                  <article key={exercise.id} className="workout-card">
                    <div className="workout-card-top">
                      <h3>{exercise.exercise_name || t('Упражнение')}</h3>
                      <small className="workout-muted">
                        {t('Отдых {time}', {
                          time: formatRestSeconds(exercise.rest_seconds, formatNumber, t),
                        })}
                      </small>
                    </div>
                    {exercise.primary_muscle_groups.length > 0 && (
                      <div className="workout-tags">
                        {exercise.primary_muscle_groups.map((key) => (
                          <span key={key} className="workout-badge">
                            {labelFor(MUSCLE_GROUP_LABELS, key, t)}
                          </span>
                        ))}
                      </div>
                    )}
                    {exercise.notes && <p className="workout-muted">{exercise.notes}</p>}
                    <div className="workout-sets-list">
                      {exercise.sets.map((setItem) => (
                        <PlannedSetRow
                          key={setItem.id}
                          setItem={setItem}
                          defaultRestSeconds={exercise.rest_seconds}
                        />
                      ))}
                    </div>
                  </article>
                ))
              )}
              </>
            );
          })()}
        </div>
      )}
    </div>
  );
}
