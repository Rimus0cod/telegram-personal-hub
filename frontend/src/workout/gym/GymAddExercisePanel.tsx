import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, Plus, RefreshCw, Search, X } from 'lucide-react';
import { friendlyError } from '../../i18n';
import { useI18n } from '../../i18n-provider';
import {
  addSessionExercise,
  createOperationKey,
  listExercises,
  updateSessionExercise,
} from '../api';
import { localizeExerciseName } from '../exerciseI18n';
import { EQUIPMENT_LABELS, MUSCLE_GROUP_LABELS, labelFor } from '../labels';
import { workoutKeys } from '../queryKeys';
import type { Exercise, SessionExercise } from '../types';

export interface GymAddExercisePanelProps {
  sessionId: number;
  disabled?: boolean;
  replaceExercise?: SessionExercise | null;
  onAdded: (exercise: SessionExercise) => void;
  onReplaced?: (exercise: SessionExercise) => void;
  onClose: () => void;
}

export default function GymAddExercisePanel({
  sessionId,
  disabled = false,
  replaceExercise = null,
  onAdded,
  onReplaced,
  onClose,
}: GymAddExercisePanelProps) {
  const isReplaceMode = replaceExercise !== null;
  const { t, language } = useI18n();
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [customName, setCustomName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingOp, setPendingOp] = useState<{
    key: string;
    exerciseId?: number;
    name?: string;
  } | null>(null);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      setDebouncedSearch(searchText.trim());
    }, 250);
    return () => globalThis.clearTimeout(timer);
  }, [searchText]);

  const exercisesQuery = useQuery({
    queryKey: workoutKeys.exercises.list({
      search: debouncedSearch || undefined,
      limit: 20,
      offset: 0,
    }),
    queryFn: ({ signal }) =>
      listExercises(
        {
          search: debouncedSearch || undefined,
          limit: 20,
          offset: 0,
        },
        signal,
      ),
  });

  async function submitExercise(input: { exerciseId?: number; name?: string }) {
    if (disabled || submitting) return;
    const isSamePending =
      pendingOp &&
      pendingOp.exerciseId === input.exerciseId &&
      pendingOp.name === input.name;
    const operationKey = isSamePending ? pendingOp.key : createOperationKey();
    setPendingOp({ key: operationKey, ...input });
    setSubmitting(true);
    setError(null);
    try {
      if (replaceExercise) {
        const updated = await updateSessionExercise(
          sessionId,
          replaceExercise.id,
          input.exerciseId !== undefined
            ? { exercise_id: input.exerciseId }
            : { exercise_id: null, name: input.name },
        );
        setPendingOp(null);
        onReplaced?.(updated);
      } else {
        const created = await addSessionExercise(sessionId, {
          operation_key: operationKey,
          exercise_id: input.exerciseId,
          name: input.name,
        });
        setPendingOp(null);
        onAdded(created);
      }
    } catch (err) {
      setError(friendlyError(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  function handleCustomSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = customName.trim();
    if (!trimmed) return;
    void submitExercise({ name: trimmed });
  }

  const items: Exercise[] = exercisesQuery.data?.items ?? [];

  return (
    <section
      className="workout-card gym-add-exercise-panel"
      aria-label={
        isReplaceMode
          ? t('Заменить упражнение')
          : t('Добавить упражнение в тренировку')
      }
    >
      <div className="workout-card-head">
        <strong>
          {isReplaceMode ? t('Заменить упражнение') : t('Добавить упражнение')}
        </strong>
        <button
          type="button"
          className="icon"
          onClick={onClose}
          disabled={submitting}
          aria-label={t('Закрыть')}
        >
          <X size={17} />
        </button>
      </div>

      <form className="workout-inline-form" onSubmit={handleCustomSubmit}>
        <input
          type="text"
          maxLength={120}
          value={customName}
          onChange={(e) => setCustomName(e.target.value)}
          placeholder={t('Своё название упражнения')}
          disabled={disabled || submitting}
        />
        <button
          type="submit"
          className="primary-button compact"
          disabled={disabled || submitting || !customName.trim()}
        >
          {submitting && !pendingOp?.exerciseId ? (
            <RefreshCw size={14} className="spin" />
          ) : isReplaceMode ? (
            <ArrowLeftRight size={14} />
          ) : (
            <Plus size={14} />
          )}
          <span>{isReplaceMode ? t('Заменить') : t('Добавить')}</span>
        </button>
      </form>

      <label className="search">
        <Search size={16} />
        <input
          type="search"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder={t('Поиск в библиотеке упражнений')}
          disabled={disabled || submitting}
        />
        {searchText && (
          <button
            type="button"
            className="clear-search"
            onClick={() => setSearchText('')}
            aria-label={t('Очистить поиск')}
          >
            <X size={15} />
          </button>
        )}
      </label>

      {error && (
        <div className="workout-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}

      {exercisesQuery.isLoading && (
        <p className="inline-loading">
          <RefreshCw size={14} className="spin" />
          <span>{t('Загружаем упражнения…')}</span>
        </p>
      )}

      {exercisesQuery.isError && (
        <div className="workout-error-banner" role="alert">
          <span>{friendlyError(exercisesQuery.error, t)}</span>
          <button
            type="button"
            className="secondary-button compact"
            onClick={() => void exercisesQuery.refetch()}
          >
            {t('Повторить')}
          </button>
        </div>
      )}

      {!exercisesQuery.isLoading && items.length === 0 && (
        <p className="workout-muted">{t('Упражнения не найдены.')}</p>
      )}

      {items.length > 0 && (
        <div className="gym-exercise-picker-list">
          {items.map((exercise) => {
            const muscles = exercise.muscle_groups.primary
              .map((key) => labelFor(MUSCLE_GROUP_LABELS, key, t))
              .join(', ');
            const equip = exercise.equipment
              ? labelFor(EQUIPMENT_LABELS, exercise.equipment, t)
              : null;
            return (
              <button
                key={exercise.id}
                type="button"
                className="gym-exercise-picker-item"
                disabled={disabled || submitting}
                onClick={() => void submitExercise({ exerciseId: exercise.id })}
              >
                <span className="gym-exercise-picker-main">
                  <strong>{localizeExerciseName(exercise.name, language, exercise.is_system)}</strong>
                  <small>
                    {[muscles, equip].filter(Boolean).join(' · ') || t('Упражнение')}
                  </small>
                </span>
                {isReplaceMode ? <ArrowLeftRight size={16} /> : <Plus size={16} />}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
