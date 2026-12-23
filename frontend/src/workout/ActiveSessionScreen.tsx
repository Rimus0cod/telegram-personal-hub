import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useVisibleWorkout } from '../native/homeWidgets';
import { Ban, CheckCircle2, Plus, RefreshCw } from 'lucide-react';
import { useTelegramBackButton } from '../api/telegram';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import { reorderSessionExercises } from './api';
import { hasCanonicalSystemExerciseName } from './exerciseI18n';
import { formatSessionPlannedVolume, formatVolumeSummary } from './format';
import { workoutKeys } from './queryKeys';
import type { SessionDetail, SessionExercise } from './types';
import {
  useActiveSessionControl,
  type SessionCloseAction,
  type SessionClosedResult,
} from './useActiveSessionControl';
import GymAddExercisePanel from './gym/GymAddExercisePanel';
import GymExerciseStrip, {
  getDefaultExerciseId,
  sortSessionExercises,
} from './gym/GymExerciseStrip';
import GymExerciseWorkspace from './gym/GymExerciseWorkspace';
import GymHeader from './gym/GymHeader';
import GymRestTimerSlot from './gym/GymRestTimerSlot';
import GymSyncBanners from './gym/GymSyncBanners';
import { clearRestTimerState } from './gym/restTimerPersistence';
import { useGymSessionController } from './gym/useGymSessionController';
import { useRestTimer } from './gym/useRestTimer';
import { useSystemExerciseIds } from './useSystemExerciseIds';

export interface ActiveSessionScreenProps {
  session: SessionDetail;
  onBack: () => void;
  onClosed: (result: SessionClosedResult) => void;
}

interface SessionConfirmation {
  action: SessionCloseAction;
  sessionId: number;
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"]):not([disabled])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.hasAttribute('disabled') && element.tabIndex >= 0,
  );
}

export default function ActiveSessionScreen({
  session,
  onBack,
  onClosed,
}: ActiveSessionScreenProps) {
  const { t, formatDate, formatNumber } = useI18n();
  const queryClient = useQueryClient();
  const [confirmation, setConfirmation] = useState<SessionConfirmation | null>(null);
  const [addExerciseOpen, setAddExerciseOpen] = useState(false);
  const [replacingExercise, setReplacingExercise] = useState<SessionExercise | null>(null);
  const [reordering, setReordering] = useState(false);
  const [reorderError, setReorderError] = useState<string | null>(null);

  const confirmLockSessionIdRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const triggerElRef = useRef<HTMLButtonElement | null>(null);
  const wasDialogOpenRef = useRef(false);

  const handleSessionClosed = useCallback(
    (result: SessionClosedResult) => {
      clearRestTimerState(result.sessionId);
      onClosed(result);
    },
    [onClosed],
  );

  const control = useActiveSessionControl({
    activeSessionId: session.id,
    onClosed: handleSessionClosed,
  });
  const gym = useGymSessionController({ session });
  const effectiveSession = gym.effectiveSession;
  const blockedCompletionSetIds = useMemo(
    () =>
      gym.validationBlocked
        .filter((item) => item.localCompleted === true && item.currentServerSet?.completed !== true)
        .map((item) => item.setId),
    [gym.validationBlocked],
  );
  const restTimer = useRestTimer({
    session: effectiveSession,
    blockedSetIds: blockedCompletionSetIds,
    isReady: gym.isDraftsHydrated,
    notificationTitle: t('Отдых завершён'),
    notificationBody: t('Можно начинать следующий подход'),
  });
  const systemExerciseIds = useSystemExerciseIds(
    effectiveSession.exercises.some(
      (ex) =>
        ex.source_exercise_id !== null &&
        hasCanonicalSystemExerciseName(ex.exercise_name),
    ),
  );

  const sortedExercises = useMemo(
    () => sortSessionExercises(effectiveSession.exercises),
    [effectiveSession.exercises],
  );
  const [selectedExerciseId, setSelectedExerciseId] = useState<number | null>(() =>
    getDefaultExerciseId(sortedExercises),
  );

  // Reset selected exercise only when switching to another session.
  useEffect(() => {
    setSelectedExerciseId(getDefaultExerciseId(sortSessionExercises(gym.effectiveSession.exercises)));
    setAddExerciseOpen(false);
    setReplacingExercise(null);
    setReorderError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  const activeExercise = useMemo(() => {
    if (sortedExercises.length === 0) return null;
    if (selectedExerciseId !== null) {
      const found = sortedExercises.find((ex) => ex.id === selectedExerciseId);
      if (found) return found;
    }
    const defaultId = getDefaultExerciseId(sortedExercises);
    return sortedExercises.find((ex) => ex.id === defaultId) ?? sortedExercises[0];
  }, [selectedExerciseId, sortedExercises]);
  useVisibleWorkout(effectiveSession,activeExercise?.id);

  // Only a confirmation explicitly bound to the currently displayed session.id is valid.
  const activeConfirmation =
    confirmation !== null && confirmation.sessionId === session.id ? confirmation : null;
  const confirmAction = activeConfirmation?.action ?? null;

  const isBackBlocked = control.isSubmitting;
  const isBackBlockedSync = useCallback(
    () =>
      confirmLockSessionIdRef.current === session.id ||
      control.isInFlightForSession(session.id) ||
      control.isSubmitting,
    [control, session.id],
  );

  // Reset stale confirmation, lock, focus refs, and errors whenever session.id changes.
  useEffect(() => {
    setConfirmation((prev) => (prev && prev.sessionId !== session.id ? null : prev));
    if (confirmLockSessionIdRef.current !== null && confirmLockSessionIdRef.current !== session.id) {
      confirmLockSessionIdRef.current = null;
    }
    triggerElRef.current = null;
    wasDialogOpenRef.current = false;
    control.clearError();
  }, [session.id, control.clearError]);

  const closeConfirm = useCallback(() => {
    if (isBackBlockedSync()) return;
    setConfirmation(null);
    control.clearError();
  }, [control, isBackBlockedSync]);

  const handleBackRequest = useCallback(() => {
    if (isBackBlockedSync()) return;
    if (activeConfirmation !== null) {
      closeConfirm();
      return;
    }
    onBack();
  }, [activeConfirmation, closeConfirm, isBackBlockedSync, onBack]);

  useTelegramBackButton(!isBackBlocked, handleBackRequest);

  useEffect(() => {
    return () => {
      triggerElRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (activeConfirmation !== null && !wasDialogOpenRef.current) {
      wasDialogOpenRef.current = true;
      const target = cancelButtonRef.current ?? dialogRef.current;
      target?.focus();
    } else if (activeConfirmation === null && wasDialogOpenRef.current) {
      wasDialogOpenRef.current = false;
      const trigger = triggerElRef.current;
      triggerElRef.current = null;
      if (trigger && trigger.isConnected) {
        trigger.focus();
      }
    }
  }, [activeConfirmation]);

  useEffect(() => {
    if (activeConfirmation === null) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (!isBackBlockedSync()) {
          closeConfirm();
        }
        return;
      }

      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusables = getFocusableElements(dialog);
      if (focusables.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];

      if (!active || !dialog.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }

      if (event.shiftKey) {
        if (active === first || active === dialog) {
          event.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    const onFocusIn = (event: FocusEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      const target = event.target as Node | null;
      if (target && !dialog.contains(target)) {
        const focusables = getFocusableElements(dialog);
        (focusables[0] ?? dialog).focus();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [activeConfirmation, closeConfirm, isBackBlockedSync]);

  function openConfirm(action: SessionCloseAction, triggerElement: HTMLButtonElement) {
    if (isBackBlockedSync()) return;
    triggerElRef.current = triggerElement;
    control.clearError();
    setConfirmation({ action, sessionId: session.id });
  }

  async function handleConfirm() {
    const target = activeConfirmation;
    if (!target || target.sessionId !== session.id || isBackBlockedSync()) return;

    const targetSessionId = target.sessionId;
    confirmLockSessionIdRef.current = targetSessionId;
    try {
      if (target.action === 'finish') {
        await control.finish(targetSessionId);
      } else {
        await control.abandon(targetSessionId);
      }
    } finally {
      if (confirmLockSessionIdRef.current === targetSessionId) {
        confirmLockSessionIdRef.current = null;
      }
    }
  }

  const hasKnownStats =
    typeof effectiveSession.working_sets === 'number' &&
    typeof effectiveSession.completed_sets === 'number';
  const plannedVolumeSummary = formatSessionPlannedVolume(effectiveSession, formatNumber, t);
  const actualVolumeSummary = formatVolumeSummary(
    {
      volume: effectiveSession.actual_volume,
      totalSets: effectiveSession.completed_sets,
      unknownSets: effectiveSession.unknown_actual_sets,
    },
    formatNumber,
    t,
  );

  const activeExerciseId = activeExercise?.id ?? null;

  const handleAddSet = useCallback(() => {
    if (activeExerciseId !== null) {
      void gym.addSet(activeExerciseId);
    }
  }, [activeExerciseId, gym.addSet]);

  const handleRetryAddSet = useCallback(() => {
    if (activeExerciseId !== null) {
      void gym.retryAddSet(activeExerciseId);
    }
  }, [activeExerciseId, gym.retryAddSet]);

  const handleDismissAddSetError = useCallback(() => {
    if (activeExerciseId !== null) {
      gym.dismissAddSetError(activeExerciseId);
    }
  }, [activeExerciseId, gym.dismissAddSetError]);

  const handleDeleteSet = useCallback(
    (setId: number) => {
      void gym.deleteSet(setId);
    },
    [gym.deleteSet],
  );

  const handleReconcileDeleteSet = useCallback(
    (setId: number) => {
      void gym.reconcileDeleteSet(setId);
    },
    [gym.reconcileDeleteSet],
  );

  const visibleControlError =
    control.error && control.error.sessionId === session.id && !activeConfirmation
      ? control.error.message
      : null;

  const handleExerciseAdded = useCallback(
    (created: SessionExercise) => {
      setSelectedExerciseId(created.id);
      setAddExerciseOpen(false);
      void queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
      void queryClient.invalidateQueries({
        queryKey: workoutKeys.sessions.previousResults(session.id),
      });
    },
    [queryClient, session.id],
  );

  const handleExerciseReplaced = useCallback(
    (_updated: SessionExercise) => {
      setReplacingExercise(null);
      void queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
      void queryClient.invalidateQueries({
        queryKey: workoutKeys.sessions.previousResults(session.id),
      });
    },
    [queryClient, session.id],
  );

  const handleMoveExercise = useCallback(
    async (exerciseId: number, direction: -1 | 1) => {
      if (reordering) return;
      const idx = sortedExercises.findIndex((item) => item.id === exerciseId);
      const nextIdx = idx + direction;
      if (idx < 0 || nextIdx < 0 || nextIdx >= sortedExercises.length) return;
      const nextOrder = [...sortedExercises];
      const [moved] = nextOrder.splice(idx, 1);
      nextOrder.splice(nextIdx, 0, moved);
      setReordering(true);
      setReorderError(null);
      try {
        const updatedSession = await reorderSessionExercises(
          effectiveSession.id,
          nextOrder.map((item) => item.id),
        );
        queryClient.setQueryData(workoutKeys.sessions.active(), updatedSession);
        void queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
      } catch (err) {
        setReorderError(friendlyError(err, t));
      } finally {
        setReordering(false);
      }
    },
    [effectiveSession.id, queryClient, reordering, sortedExercises, t],
  );

  const activeExerciseIndex = activeExercise
    ? sortedExercises.findIndex((item) => item.id === activeExercise.id)
    : -1;

  const canAddExercise =
    !gym.isClosing &&
    !gym.isRateLimited &&
    gym.retryMetadataHealth !== 'retry_metadata_unrecoverable';

  return (
    <section className="workout-active-screen" aria-label={t('Активная тренировка')}>
      <GymHeader
        session={effectiveSession}
        syncStatus={gym.syncStatus}
        pendingCount={gym.pendingCount}
        conflictCount={gym.conflicts.length}
        validationBlockedCount={gym.validationBlocked.length}
        isPersisted={gym.isPersisted}
        retryMetadataHealth={gym.retryMetadataHealth}
        persistenceError={gym.persistenceError}
        isRateLimited={gym.isRateLimited}
        isBackBlocked={isBackBlocked}
        onBack={handleBackRequest}
        onRequestFinish={(trigger) => openConfirm('finish', trigger)}
      />

      <article className="workout-active-card">
        <p className="workout-meta">
          {t('Начало: {date}', {
            date: formatDate(new Date(effectiveSession.started_at), {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            }),
          })}
        </p>

        {effectiveSession.notes && <p className="workout-muted">{effectiveSession.notes}</p>}

        {hasKnownStats && (
          <>
            <div className="workout-stats-grid">
              <div className="workout-stat">
                <b>
                  {formatNumber(effectiveSession.completed_sets)} /{' '}
                  {formatNumber(effectiveSession.working_sets)}
                </b>
                <span>{t('Рабочих подходов')}</span>
              </div>
              <div className="workout-stat">
                <b>{plannedVolumeSummary.text}</b>
                <span>{t('План объём')}</span>
              </div>
              <div className="workout-stat">
                <b>{actualVolumeSummary.text}</b>
                <span>{t('Факт объём')}</span>
              </div>
            </div>
            {plannedVolumeSummary.isIncomplete && (
              <p className="workout-muted">
                {plannedVolumeSummary.isFullyUnknown
                  ? t('Плановый вес не указан (подходов без веса: {count}).', {
                      count: formatNumber(plannedVolumeSummary.unknownSets),
                    })
                  : t('Плановый объём неполный · подходов без указанного веса: {count}.', {
                      count: formatNumber(plannedVolumeSummary.unknownSets),
                    })}
              </p>
            )}
            {actualVolumeSummary.isIncomplete && (
              <p className="workout-muted">
                {actualVolumeSummary.isFullyUnknown
                  ? t('Вес не указан (подходов без веса: {count}).', {
                      count: formatNumber(actualVolumeSummary.unknownSets),
                    })
                  : t('Объём неполный · подходов без указанного веса: {count}.', {
                      count: formatNumber(actualVolumeSummary.unknownSets),
                    })}
              </p>
            )}
          </>
        )}
      </article>

      <GymSyncBanners
        retryMetadataHealth={gym.retryMetadataHealth}
        unrecoverableAcknowledged={gym.unrecoverableAcknowledged}
        isPersisted={gym.isPersisted}
        persistenceError={gym.persistenceError}
        isRateLimited={gym.isRateLimited}
        pausedUntilMs={gym.pausedUntilMs}
        conflicts={gym.conflicts}
        validationBlocked={gym.validationBlocked}
        syncStatus={gym.syncStatus}
        pendingCount={gym.pendingCount}
        controlErrorMessage={visibleControlError}
        isBackBlocked={isBackBlocked}
        onAcknowledgeUnrecoverable={gym.acknowledgeUnrecoverableRetryMetadata}
        onRecoverRetryPersistence={gym.recoverRetryPersistence}
        onResolveConflict={gym.resolveConflict}
        onRetryValidationBlocked={gym.retryValidationBlocked}
        onRetryAll={gym.retryAll}
        onRetryClose={() => void control.retry(session.id)}
      />

      <GymRestTimerSlot
        status={restTimer.status}
        remainingSeconds={restTimer.remainingSeconds}
        durationSeconds={restTimer.durationSeconds}
        defaultRestSeconds={restTimer.defaultRestSeconds}
        soundEnabled={restTimer.soundEnabled}
        vibrationEnabled={restTimer.vibrationEnabled}
        nativeCapabilities={restTimer.nativeCapabilities}
        setNumber={restTimer.setNumber}
        exerciseName={restTimer.exerciseName}
        storageError={restTimer.storageError}
        onPause={restTimer.pause}
        onResume={restTimer.resume}
        onSkip={restTimer.skip}
        onDismissCompleted={restTimer.dismissCompleted}
        onChangeDefaultSeconds={restTimer.updateDefaultRestSeconds}
        onChangeAlertSettings={restTimer.updateAlertSettings}
        onRequestNativePermissions={() => void restTimer.requestNativePermissions()}
        onOpenNativeExactAlarms={() => void restTimer.openNativeExactAlarms()}
      />

      <GymExerciseStrip
        exercises={sortedExercises}
        selectedExerciseId={activeExercise?.id ?? null}
        systemExerciseIds={systemExerciseIds}
        onSelectExercise={(id) => {
          setSelectedExerciseId(id);
          setReplacingExercise(null);
        }}
      />

      {!addExerciseOpen && !replacingExercise && (
        <button
          type="button"
          className="secondary-button workout-action-button"
          disabled={!canAddExercise}
          onClick={() => setAddExerciseOpen(true)}
        >
          <Plus size={16} />
          <span>{t('Добавить упражнение')}</span>
        </button>
      )}

      {addExerciseOpen && (
        <GymAddExercisePanel
          sessionId={effectiveSession.id}
          disabled={!canAddExercise}
          onAdded={handleExerciseAdded}
          onClose={() => setAddExerciseOpen(false)}
        />
      )}

      {replacingExercise && (
        <GymAddExercisePanel
          sessionId={effectiveSession.id}
          disabled={!canAddExercise}
          replaceExercise={replacingExercise}
          onAdded={handleExerciseAdded}
          onReplaced={handleExerciseReplaced}
          onClose={() => setReplacingExercise(null)}
        />
      )}

      {reorderError && (
        <div className="workout-error-banner" role="alert">
          <span>{reorderError}</span>
        </div>
      )}

      {activeExercise && (
        <GymExerciseWorkspace
          sessionId={effectiveSession.id}
          exercise={activeExercise}
          systemExerciseIds={systemExerciseIds}
          syncStatus={gym.syncStatus}
          isClosing={gym.isClosing}
          isRateLimited={gym.isRateLimited}
          isMetadataUnrecoverable={gym.retryMetadataHealth === 'retry_metadata_unrecoverable'}
          setErrors={gym.setErrors}
          conflicts={gym.conflicts}
          validationBlocked={gym.validationBlocked}
          addSetState={gym.addSetStateByExercise[activeExercise.id]}
          deleteSetStateById={gym.deleteSetStateById}
          inFlightSetIds={gym.inFlightSetIds}
          onUpdateFields={gym.updateSetFields}
          onFlushSet={gym.flushSet}
          onToggleCompleted={gym.toggleSetCompleted}
          onRetryValidationBlocked={gym.retryValidationBlocked}
          onAddSet={handleAddSet}
          onRetryAddSet={handleRetryAddSet}
          onDismissAddSetError={handleDismissAddSetError}
          onDeleteSet={handleDeleteSet}
          onReconcileDeleteSet={handleReconcileDeleteSet}
          onDismissDeleteSetError={gym.dismissDeleteSetError}
          canMoveEarlier={activeExerciseIndex > 0}
          canMoveLater={
            activeExerciseIndex >= 0 && activeExerciseIndex < sortedExercises.length - 1
          }
          isReordering={reordering}
          onMoveEarlier={() => void handleMoveExercise(activeExercise.id, -1)}
          onMoveLater={() => void handleMoveExercise(activeExercise.id, 1)}
          onRequestReplace={() => {
            setAddExerciseOpen(false);
            setReplacingExercise(activeExercise);
          }}
        />
      )}

      <div className="workout-session-actions">
        <button
          type="button"
          className="primary-button workout-action-button"
          disabled={isBackBlocked}
          onClick={(event) => openConfirm('finish', event.currentTarget)}
        >
          <CheckCircle2 size={17} />
          <span>{t('Завершить тренировку')}</span>
        </button>

        <button
          type="button"
          className="workout-danger-button workout-action-button"
          disabled={isBackBlocked}
          onClick={(event) => openConfirm('abandon', event.currentTarget)}
        >
          <Ban size={17} />
          <span>{t('Отменить тренировку')}</span>
        </button>
      </div>

      {activeConfirmation && confirmAction && (
        <div className="workout-confirm-backdrop" onClick={closeConfirm}>
          <section
            ref={dialogRef}
            className="workout-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="workout-confirm-title"
            aria-describedby="workout-confirm-description"
            tabIndex={-1}
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="workout-confirm-title">
              {confirmAction === 'finish'
                ? t('Завершить тренировку?')
                : t('Отменить тренировку?')}
            </h2>

            <p id="workout-confirm-description" className="workout-muted">
              {confirmAction === 'finish'
                ? t('Тренировка будет завершена и сохранена в истории.')
                : t(
                    'Тренировка будет отменена со статусом «Отменена» и убрана из активных. После этого можно будет начать новую.',
                  )}
            </p>

            {control.error &&
              control.error.sessionId === activeConfirmation.sessionId &&
              control.error.action === confirmAction && (
                <div className="workout-error-box" role="alert">
                  <p>{control.error.message}</p>
                </div>
              )}

            <div className="workout-confirm-actions">
              <button
                ref={cancelButtonRef}
                type="button"
                className="secondary-button workout-action-button"
                disabled={isBackBlocked}
                onClick={closeConfirm}
              >
                {t('Назад')}
              </button>

              <button
                type="button"
                className={
                  confirmAction === 'finish'
                    ? 'primary-button workout-action-button'
                    : 'workout-danger-button workout-action-button'
                }
                disabled={isBackBlocked}
                onClick={() => void handleConfirm()}
              >
                {control.isSubmitting ? (
                  <>
                    <RefreshCw className="spin" size={16} />
                    <span>
                      {confirmAction === 'finish'
                        ? t('Завершаем…')
                        : t('Отменяем…')}
                    </span>
                  </>
                ) : control.error &&
                  control.error.sessionId === activeConfirmation.sessionId &&
                  control.error.action === confirmAction ? (
                  <>
                    <RefreshCw size={16} />
                    <span>{t('Повторить')}</span>
                  </>
                ) : confirmAction === 'finish' ? (
                  <span>{t('Подтвердить завершение')}</span>
                ) : (
                  <span>{t('Подтвердить отмену')}</span>
                )}
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
