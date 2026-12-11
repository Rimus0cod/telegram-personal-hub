import { Check, Dumbbell } from 'lucide-react';
import { useI18n } from '../../i18n-provider';
import { hasCanonicalSystemExerciseName, localizeExerciseName } from '../exerciseI18n';
import type { SessionExercise } from '../types';
import { useSystemExerciseIds } from '../useSystemExerciseIds';

export function sortSessionExercises(
  exercises: readonly SessionExercise[],
): SessionExercise[] {
  return exercises
    .map((exercise, index) => ({ exercise, index }))
    .sort((a, b) => a.exercise.sort_order - b.exercise.sort_order || a.index - b.index)
    .map((item) => item.exercise);
}

export function getDefaultExerciseId(exercises: readonly SessionExercise[]): number | null {
  if (exercises.length === 0) return null;
  const firstIncomplete = exercises.find(
    (exercise) =>
      exercise.status !== 'completed' || exercise.sets.some((setItem) => !setItem.completed),
  );
  return (firstIncomplete ?? exercises[0]).id;
}

export interface GymExerciseStripProps {
  exercises: readonly SessionExercise[];
  selectedExerciseId: number | null;
  systemExerciseIds?: ReadonlySet<number>;
  onSelectExercise: (exerciseId: number) => void;
}

export default function GymExerciseStrip({
  exercises,
  selectedExerciseId,
  systemExerciseIds,
  onSelectExercise,
}: GymExerciseStripProps) {
  const { t, language, formatNumber } = useI18n();
  const fallbackSystemIds = useSystemExerciseIds(
    systemExerciseIds === undefined &&
      exercises.some(
        (ex) =>
          ex.source_exercise_id !== null &&
          hasCanonicalSystemExerciseName(ex.exercise_name),
      ),
  );
  const resolvedSystemIds = systemExerciseIds ?? fallbackSystemIds;

  if (exercises.length === 0) {
    return (
      <div className="workout-empty">
        <Dumbbell size={22} />
        <b>{t('Упражнений пока нет')}</b>
        <small>{t('Эта тренировка начата без заранее заданных упражнений.')}</small>
      </div>
    );
  }

  return (
    <nav className="gym-exercise-strip" aria-label={t('Упражнения тренировки')}>
      {exercises.map((exercise, index) => {
        const isCurrent = exercise.id === selectedExerciseId;
        const isCompleted = exercise.status === 'completed';
        const completedSets = exercise.sets.filter((setItem) => setItem.completed).length;
        const totalSets = exercise.sets.length;
        const statusClass = isCurrent
          ? 'is-current'
          : isCompleted
            ? 'is-completed'
            : 'is-pending';

        return (
          <button
            key={exercise.id}
            type="button"
            aria-pressed={isCurrent}
            className={`gym-exercise-chip ${statusClass}`}
            onClick={() => onSelectExercise(exercise.id)}
          >
            <span className="gym-exercise-chip-title">
              {isCompleted && <Check size={13} aria-hidden="true" />}
              <span>
                {formatNumber(index + 1)}.{' '}
                {localizeExerciseName(
                  exercise.exercise_name,
                  language,
                  exercise.source_exercise_id !== null &&
                    resolvedSystemIds.has(exercise.source_exercise_id),
                )}
              </span>
            </span>
            <span className="gym-exercise-chip-count">
              {formatNumber(completedSets)} / {formatNumber(totalSets)}
            </span>
          </button>
        );
      })}
    </nav>
  );
}
