import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  History,
  Plus,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { useI18n } from '../../i18n-provider';
import { hasCanonicalSystemExerciseName, localizeExerciseName } from '../exerciseI18n';
import ExerciseProgressChart from '../ExerciseProgressChart';
import { formatReps, formatRir, formatRpe, formatWeight } from '../format';
import { SESSION_EXERCISE_STATUS_LABELS, labelFor } from '../labels';
import type { SessionExercise, SessionExercisePreviousResult } from '../types';
import { useSystemExerciseIds } from '../useSystemExerciseIds';
import type {
  SetActualFields,
  SetConflictRecord,
  SetValidationBlockedRecord,
} from './autosaveQueue';
import GymSetRow from './GymSetRow';
import type {
  AddSetExerciseState,
  DeleteSetState,
  GymSyncStatus,
} from './useGymSessionController';
import { useSessionPreviousResults } from './useSessionPreviousResults';

function findPreviousResultForExercise(
  exercise: SessionExercise,
  items: readonly SessionExercisePreviousResult[] | undefined,
): SessionExercisePreviousResult | null {
  if (!Array.isArray(items)) return null;
  const bySessionExerciseId = items.find(
    (item) => item.session_exercise_id === exercise.id,
  );
  if (bySessionExerciseId) return bySessionExerciseId;
  if (exercise.source_exercise_id !== null) {
    return (
      items.find((item) => item.exercise_id === exercise.source_exercise_id) ?? null
    );
  }
  return null;
}

export interface GymExerciseWorkspaceProps {
  sessionId: number;
  exercise: SessionExercise;
  systemExerciseIds?: ReadonlySet<number>;
  syncStatus: GymSyncStatus;
  isClosing: boolean;
  isRateLimited?: boolean;
  isMetadataUnrecoverable?: boolean;
  setErrors: Record<number, string>;
  conflicts: SetConflictRecord[];
  validationBlocked: SetValidationBlockedRecord[];
  addSetState?: AddSetExerciseState;
  deleteSetStateById?: Record<number, DeleteSetState>;
  inFlightSetIds?: number[];
  onUpdateFields: (setId: number, patch: Partial<SetActualFields>) => void;
  onFlushSet: (setId: number) => Promise<void>;
  onToggleCompleted: (setId: number, targetCompleted: boolean) => boolean;
  onRetryValidationBlocked: (setId: number) => void;
  onAddSet?: () => void;
  onRetryAddSet?: () => void;
  onDismissAddSetError?: () => void;
  onDeleteSet?: (setId: number) => void;
  onReconcileDeleteSet?: (setId: number) => void;
  onDismissDeleteSetError?: (setId: number) => void;
  canMoveEarlier?: boolean;
  canMoveLater?: boolean;
  isReordering?: boolean;
  onMoveEarlier?: () => void;
  onMoveLater?: () => void;
  onRequestReplace?: () => void;
}

export default function GymExerciseWorkspace({
  sessionId,
  exercise,
  systemExerciseIds,
  syncStatus,
  isClosing,
  isRateLimited = false,
  isMetadataUnrecoverable = false,
  setErrors,
  conflicts,
  validationBlocked,
  addSetState,
  deleteSetStateById = {},
  inFlightSetIds = [],
  onUpdateFields,
  onFlushSet,
  onToggleCompleted,
  onRetryValidationBlocked,
  onAddSet,
  onRetryAddSet,
  onDismissAddSetError,
  onDeleteSet,
  onReconcileDeleteSet,
  onDismissDeleteSetError,
  canMoveEarlier = false,
  canMoveLater = false,
  isReordering = false,
  onMoveEarlier,
  onMoveLater,
  onRequestReplace,
}: GymExerciseWorkspaceProps) {
  const { t, language, formatDate, formatNumber } = useI18n();
  const [progressOpen, setProgressOpen] = useState(false);
  useEffect(() => {
    setProgressOpen(false);
  }, [exercise.id]);
  const fallbackSystemIds = useSystemExerciseIds(
    systemExerciseIds === undefined &&
      exercise.source_exercise_id !== null &&
      hasCanonicalSystemExerciseName(exercise.exercise_name),
  );
  const resolvedSystemIds = systemExerciseIds ?? fallbackSystemIds;
  const previousQuery = useSessionPreviousResults(sessionId);

  const sortedSets = [...exercise.sets].sort(
    (a, b) => a.set_number - b.set_number || a.id - b.id,
  );
  const inFlightSetIdSet = new Set(inFlightSetIds);
  const isAddingSet = addSetState?.status === 'in_flight';
  const addDisabled =
    !onAddSet || isAddingSet || isClosing || isRateLimited || isMetadataUnrecoverable;

  const previousForExercise = previousQuery.data
    ? findPreviousResultForExercise(exercise, previousQuery.data.items)
    : null;

  const displayExerciseName = localizeExerciseName(
    exercise.exercise_name,
    language,
    exercise.source_exercise_id !== null &&
      resolvedSystemIds.has(exercise.source_exercise_id),
  );

  return (
    <section className="gym-workspace" aria-label={displayExerciseName}>
      <article className="workout-card">
        <div className="workout-card-top">
          <h3>{displayExerciseName}</h3>
          <span className="workout-badge">
            {labelFor(SESSION_EXERCISE_STATUS_LABELS, exercise.status, t)}
          </span>
        </div>

        <p className="workout-meta">
          {t('Целевых подходов: {count}', { count: formatNumber(sortedSets.length) })}
        </p>

        {(onMoveEarlier || onMoveLater || onRequestReplace || exercise.source_exercise_id !== null) && (
          <div className="gym-exercise-tools">
            {onMoveEarlier && (
              <button
                type="button"
                className="secondary-button compact gym-touch-target"
                disabled={
                  !canMoveEarlier ||
                  isReordering ||
                  isClosing ||
                  isRateLimited ||
                  isMetadataUnrecoverable
                }
                aria-label={t('Переместить раньше')}
                title={t('Переместить раньше')}
                onClick={onMoveEarlier}
              >
                <ArrowLeft size={14} />
              </button>
            )}
            {onMoveLater && (
              <button
                type="button"
                className="secondary-button compact gym-touch-target"
                disabled={
                  !canMoveLater ||
                  isReordering ||
                  isClosing ||
                  isRateLimited ||
                  isMetadataUnrecoverable
                }
                aria-label={t('Переместить позже')}
                title={t('Переместить позже')}
                onClick={onMoveLater}
              >
                <ArrowRight size={14} />
              </button>
            )}
            {onRequestReplace && (
              <button
                type="button"
                className="secondary-button compact gym-touch-target"
                disabled={isClosing || isRateLimited || isMetadataUnrecoverable}
                onClick={onRequestReplace}
              >
                <ArrowLeftRight size={14} />
                <span>{t('Заменить')}</span>
              </button>
            )}
            {exercise.source_exercise_id !== null && (
              <button
                type="button"
                className={`secondary-button compact gym-touch-target ${progressOpen ? 'active' : ''}`}
                aria-pressed={progressOpen}
                onClick={() => setProgressOpen((open) => !open)}
              >
                <TrendingUp size={14} />
                <span>{t('Прогресс')}</span>
              </button>
            )}
          </div>
        )}

        {progressOpen && exercise.source_exercise_id !== null && (
          <ExerciseProgressChart exerciseId={exercise.source_exercise_id} compact />
        )}

        {exercise.notes && <p className="workout-muted">{exercise.notes}</p>}

        <div className="gym-prev-box">
          <div className="gym-prev-head">
            <History size={14} aria-hidden="true" />
            <strong>{t('Прошлый результат')}</strong>
          </div>

          {previousQuery.isLoading ? (
            <p className="workout-muted">{t('Загружаем прошлые результаты…')}</p>
          ) : previousQuery.isError ? (
            <div className="gym-prev-error">
              <p className="workout-muted">{t('Не удалось загрузить прошлые результаты.')}</p>
              <button
                type="button"
                className="secondary-button compact gym-touch-target"
                onClick={() => void previousQuery.refetch()}
              >
                <RefreshCw size={13} />
                <span>{t('Повторить')}</span>
              </button>
            </div>
          ) : !previousForExercise ||
            previousForExercise.previous_session_id === null ||
            previousForExercise.sets.length === 0 ? (
            <p className="workout-muted">{t('Прошлых результатов по этому упражнению нет.')}</p>
          ) : (
            <div className="gym-prev-content">
              {previousForExercise.previous_session_date && (
                <small className="workout-muted">
                  {formatDate(new Date(previousForExercise.previous_session_date), {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric',
                  })}
                  {previousForExercise.previous_session_name
                    ? ` · ${previousForExercise.previous_session_name}`
                    : ''}
                </small>
              )}
              <div className="gym-prev-sets">
                {previousForExercise.sets.map((prevSet) => {
                  const rir = formatRir(prevSet.actual_rir, formatNumber);
                  const rpe = formatRpe(prevSet.actual_rpe, formatNumber);
                  return (
                    <span key={prevSet.set_number} className="gym-prev-chip">
                      #{formatNumber(prevSet.set_number)}:{' '}
                      {formatReps(prevSet.actual_reps, formatNumber)}
                      {' × '}
                      {formatWeight(prevSet.actual_weight, formatNumber, t)}
                      {rir ? ` · ${rir}` : ''}
                      {rpe ? ` · ${rpe}` : ''}
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {sortedSets.length === 0 ? (
          <p className="workout-muted">{t('Подходы не заданы.')}</p>
        ) : (
          <div className="workout-sets-list">
            {sortedSets.map((setItem, index) => (
              <GymSetRow
                key={setItem.id}
                setItem={setItem}
                previousSet={sortedSets.slice(0,index).reverse().find(row =>
                  row.completed && row.set_type === setItem.set_type)}
                previousWorkout={previousForExercise?.sets.find(row =>
                  row.completed && row.set_number === setItem.set_number && row.set_type === setItem.set_type)}
                syncStatus={syncStatus}
                isClosing={isClosing}
                isRateLimited={isRateLimited}
                isSetInFlight={inFlightSetIdSet.has(setItem.id)}
                setError={setErrors[setItem.id]}
                conflict={conflicts.find((c) => c.setId === setItem.id)}
                validationBlocked={validationBlocked.find((v) => v.setId === setItem.id)}
                deleteState={deleteSetStateById[setItem.id]}
                onUpdateFields={onUpdateFields}
                onFlushSet={onFlushSet}
                onToggleCompleted={onToggleCompleted}
                onRetryValidationBlocked={onRetryValidationBlocked}
                onDeleteSet={onDeleteSet}
                onReconcileDeleteSet={onReconcileDeleteSet}
                onDismissDeleteSetError={onDismissDeleteSetError}
              />
            ))}
          </div>
        )}

        {addSetState &&
          (addSetState.status === 'failed_ambiguous' || addSetState.status === 'failed_error') && (
            <div className="gym-set-error-box" role="alert">
              <p className="workout-error">
                {addSetState.errorMessage ?? t('Не удалось добавить подход.')}
              </p>
              <div className="gym-set-error-actions">
                {onRetryAddSet && (
                  <button
                    type="button"
                    className="secondary-button compact gym-touch-target"
                    disabled={isClosing || isRateLimited || isMetadataUnrecoverable}
                    onClick={onRetryAddSet}
                  >
                    <RefreshCw size={13} />
                    <span>{t('Повторить')}</span>
                  </button>
                )}
                {addSetState.status === 'failed_error' && onDismissAddSetError && (
                  <button
                    type="button"
                    className="secondary-button compact gym-touch-target"
                    onClick={onDismissAddSetError}
                  >
                    <span>{t('Скрыть')}</span>
                  </button>
                )}
              </div>
            </div>
          )}

        {onAddSet && (
          <div className="gym-workspace-actions">
            <button
              type="button"
              className="secondary-button gym-touch-target gym-add-set-btn"
              disabled={addDisabled}
              onClick={onAddSet}
            >
              <Plus size={16} />
              <span>{isAddingSet ? t('Добавляем подход…') : t('Добавить подход')}</span>
            </button>
          </div>
        )}
      </article>
    </section>
  );
}
