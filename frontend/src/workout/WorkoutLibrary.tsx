import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { ArrowLeft, ChevronRight, Layers, Search, X } from 'lucide-react';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import { getExerciseDetail, listExercises, listMuscleGroups } from './api';
import {
  EQUIPMENT_LABELS,
  EQUIPMENT_OPTIONS,
  EXERCISE_SCOPE_LABELS,
  MOVEMENT_TYPE_LABELS,
  MUSCLE_GROUP_LABELS,
  labelFor,
} from './labels';
import { workoutKeys } from './queryKeys';
import type { Exercise, ExerciseScope } from './types';

export interface WorkoutLibraryProps {
  initData: string;
}

const PAGE_LIMIT = 20;
const SCOPE_OPTIONS: readonly ExerciseScope[] = ['all', 'system', 'personal'];

function deduplicateById(items: Exercise[]): Exercise[] {
  const seen = new Set<number>();
  const unique: Exercise[] = [];
  for (const item of items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      unique.push(item);
    }
  }
  return unique;
}

export default function WorkoutLibrary({ initData }: WorkoutLibraryProps) {
  const { t } = useI18n();
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [scope, setScope] = useState<ExerciseScope>('all');
  const [muscleGroup, setMuscleGroup] = useState<string>('');
  const [equipment, setEquipment] = useState<string>('');
  const [selectedExerciseId, setSelectedExerciseId] = useState<number | null>(null);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      setDebouncedSearch(searchText.trim());
    }, 300);
    return () => globalThis.clearTimeout(timer);
  }, [searchText]);

  const muscleGroupsQuery = useQuery({
    queryKey: workoutKeys.muscleGroups(),
    queryFn: ({ signal }) => listMuscleGroups(signal),
    enabled: !!initData,
  });

  const filters = useMemo(
    () => ({
      search: debouncedSearch || undefined,
      scope,
      muscle_group: muscleGroup || undefined,
      equipment: equipment || undefined,
      limit: PAGE_LIMIT,
    }),
    [debouncedSearch, scope, muscleGroup, equipment],
  );

  const exercisesQuery = useInfiniteQuery({
    queryKey: workoutKeys.exercises.list(filters),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      listExercises({ ...filters, offset: pageParam }, signal),
    getNextPageParam: (lastPage) =>
      lastPage.has_more ? lastPage.offset + lastPage.limit : undefined,
    enabled: !!initData && selectedExerciseId === null,
  });

  const allExercises = useMemo(
    () => deduplicateById(exercisesQuery.data?.pages.flatMap((page) => page.items) ?? []),
    [exercisesQuery.data],
  );

  const cachedSelection = useMemo(
    () => allExercises.find((item) => item.id === selectedExerciseId),
    [allExercises, selectedExerciseId],
  );

  const detailQuery = useQuery({
    queryKey: workoutKeys.exercises.detail(selectedExerciseId ?? 0),
    queryFn: ({ signal }) => getExerciseDetail(selectedExerciseId!, signal),
    enabled: !!initData && selectedExerciseId !== null,
    placeholderData: cachedSelection,
  });

  const hasActiveFilters = Boolean(
    debouncedSearch || scope !== 'all' || muscleGroup || equipment,
  );

  function resetFilters() {
    setSearchText('');
    setDebouncedSearch('');
    setScope('all');
    setMuscleGroup('');
    setEquipment('');
  }

  if (selectedExerciseId !== null) {
    const exercise = detailQuery.data;
    return (
      <div className="workout-panel" role="tabpanel">
        <div className="workout-detail">
          <button
            type="button"
            className="workout-back-button"
            onClick={() => setSelectedExerciseId(null)}
          >
            <ArrowLeft size={17} />
            <span>{t('К упражнениям')}</span>
          </button>

          {detailQuery.isLoading && !exercise && (
            <p className="workout-loading">{t('Загружаем упражнение…')}</p>
          )}

          {detailQuery.isError && (
            <div className="workout-error-box" role="alert">
              <p>
                {t('Не удалось загрузить упражнение: {error}', {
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

          {exercise && (
            <article className="workout-card">
              <div className="workout-card-top">
                <h2>{exercise.name}</h2>
                <span className="workout-badge">
                  {exercise.is_system ? t('Базовое') : t('Моё')}
                </span>
              </div>

              <div className="workout-meta-grid">
                <div>
                  <small>{t('Оборудование')}</small>
                  <b>{labelFor(EQUIPMENT_LABELS, exercise.equipment, t)}</b>
                </div>
                <div>
                  <small>{t('Тип движения')}</small>
                  <b>{labelFor(MOVEMENT_TYPE_LABELS, exercise.movement_type, t)}</b>
                </div>
              </div>

              <div className="workout-detail-block">
                <small>{t('Основные мышцы')}</small>
                {exercise.muscle_groups.primary.length > 0 ? (
                  <div className="workout-tags">
                    {exercise.muscle_groups.primary.map((key) => (
                      <span key={key} className="workout-badge accent">
                        {labelFor(MUSCLE_GROUP_LABELS, key, t)}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="workout-muted">—</span>
                )}
              </div>

              <div className="workout-detail-block">
                <small>{t('Вспомогательные мышцы')}</small>
                {exercise.muscle_groups.secondary.length > 0 ? (
                  <div className="workout-tags">
                    {exercise.muscle_groups.secondary.map((key) => (
                      <span key={key} className="workout-badge">
                        {labelFor(MUSCLE_GROUP_LABELS, key, t)}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="workout-muted">—</span>
                )}
              </div>

              <div className="workout-detail-block">
                <small>{t('Описание')}</small>
                <p className="workout-muted">
                  {exercise.description || t('Описание пока не добавлено.')}
                </p>
              </div>
            </article>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="workout-panel" role="tabpanel">
      <label className="search">
        <Search size={17} />
        <input
          value={searchText}
          onChange={(event) => setSearchText(event.target.value)}
          placeholder={t('Поиск упражнений')}
          aria-label={t('Поиск упражнений')}
        />
        {searchText && (
          <button
            type="button"
            className="clear-search"
            onClick={() => {
              setSearchText('');
              setDebouncedSearch('');
            }}
            aria-label={t('Очистить поиск')}
          >
            <X size={16} />
          </button>
        )}
      </label>

      <div className="workout-chip-row" role="group" aria-label={t('Источник упражнений')}>
        {SCOPE_OPTIONS.map((option) => (
          <button
            key={option}
            type="button"
            className={`workout-chip ${scope === option ? 'active' : ''}`}
            aria-pressed={scope === option}
            onClick={() => setScope(option)}
          >
            {labelFor(EXERCISE_SCOPE_LABELS, option, t)}
          </button>
        ))}
      </div>

      {muscleGroupsQuery.data && muscleGroupsQuery.data.length > 0 && (
        <div className="workout-chip-row" role="group" aria-label={t('Группы мышц')}>
          <button
            type="button"
            className={`workout-chip ${muscleGroup === '' ? 'active' : ''}`}
            aria-pressed={muscleGroup === ''}
            onClick={() => setMuscleGroup('')}
          >
            {t('Все мышцы')}
          </button>
          {muscleGroupsQuery.data.map((group) => (
            <button
              key={group.key}
              type="button"
              className={`workout-chip ${muscleGroup === group.key ? 'active' : ''}`}
              aria-pressed={muscleGroup === group.key}
              onClick={() =>
                setMuscleGroup((current) => (current === group.key ? '' : group.key))
              }
            >
              {labelFor(MUSCLE_GROUP_LABELS, group.key, t)}
            </button>
          ))}
        </div>
      )}

      <div className="workout-chip-row" role="group" aria-label={t('Оборудование')}>
        <button
          type="button"
          className={`workout-chip ${equipment === '' ? 'active' : ''}`}
          aria-pressed={equipment === ''}
          onClick={() => setEquipment('')}
        >
          {t('Любое оборудование')}
        </button>
        {EQUIPMENT_OPTIONS.map((item) => (
          <button
            key={item}
            type="button"
            className={`workout-chip ${equipment === item ? 'active' : ''}`}
            aria-pressed={equipment === item}
            onClick={() => setEquipment((current) => (current === item ? '' : item))}
          >
            {labelFor(EQUIPMENT_LABELS, item, t)}
          </button>
        ))}
      </div>

      {initData && exercisesQuery.isLoading && (
        <p className="workout-loading">{t('Загружаем упражнения…')}</p>
      )}

      {exercisesQuery.isError && (
        <div className="workout-error-box" role="alert">
          <p>
            {t('Не удалось загрузить упражнения: {error}', {
              error: friendlyError(exercisesQuery.error, t),
            })}
          </p>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void exercisesQuery.refetch()}
          >
            {t('Повторить')}
          </button>
        </div>
      )}

      {exercisesQuery.data && allExercises.length === 0 && (
        <div className="workout-empty">
          <Layers size={22} />
          <b>{t('Упражнения не найдены')}</b>
          <small>{t('Попробуйте изменить запрос или сбросить фильтры.')}</small>
          {hasActiveFilters && (
            <button
              type="button"
              className="secondary-button compact"
              onClick={resetFilters}
            >
              {t('Сбросить фильтры')}
            </button>
          )}
        </div>
      )}

      <div className="workout-list">
        {allExercises.map((exercise) => (
          <button
            key={exercise.id}
            type="button"
            className="workout-list-card"
            onClick={() => setSelectedExerciseId(exercise.id)}
          >
            <div className="workout-card-top">
              <strong>{exercise.name}</strong>
              <span className="workout-badge">
                {exercise.is_system ? t('Базовое') : t('Моё')}
              </span>
            </div>
            <small className="workout-muted">
              {exercise.equipment ? labelFor(EQUIPMENT_LABELS, exercise.equipment, t) : '—'}
              {exercise.muscle_groups.primary.length > 0
                ? ` · ${exercise.muscle_groups.primary
                    .map((key) => labelFor(MUSCLE_GROUP_LABELS, key, t))
                    .join(', ')}`
                : ''}
            </small>
            <span className="workout-card-chevron">
              <ChevronRight size={18} />
            </span>
          </button>
        ))}
      </div>

      {exercisesQuery.hasNextPage && (
        <button
          type="button"
          className="secondary-button workout-load-more"
          disabled={exercisesQuery.isFetchingNextPage}
          onClick={() => void exercisesQuery.fetchNextPage()}
        >
          {exercisesQuery.isFetchingNextPage ? t('Загружаем…') : t('Загрузить ещё')}
        </button>
      )}
    </div>
  );
}
