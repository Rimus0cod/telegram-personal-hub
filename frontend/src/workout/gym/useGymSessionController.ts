import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { SessionDetail } from '../types';
import type { SetActualFields, StorageLike } from './autosaveQueue';
import {
  getGymSessionController,
  type AddSetExerciseState,
  type AddSetOptions,
  type AddSetResult,
  type ConflictResolution,
  type DeleteSetResult,
  type DeleteSetState,
  type FlushResult,
  type GymSyncStatus,
  type UpdateSetFieldsOptions,
} from './gymSessionStore';

export type {
  AddSetExerciseState,
  AddSetOptions,
  AddSetResult,
  ConflictResolution,
  DeleteSetResult,
  DeleteSetState,
  FlushResult,
  GymSyncStatus,
  UpdateSetFieldsOptions,
};

export interface UseGymSessionControllerOptions {
  session: SessionDetail;
  debounceMs?: number;
  maxConcurrent?: number;
  storage?: StorageLike | null;
  onSessionInvalidated?: () => void;
}

export function useGymSessionController({
  session,
  debounceMs,
  maxConcurrent,
  storage,
  onSessionInvalidated,
}: UseGymSessionControllerOptions) {
  const queryClient = useQueryClient();

  const controller = useMemo(
    () =>
      getGymSessionController({
        sessionId: session.id,
        queryClient,
        debounceMs,
        maxConcurrent,
        storage,
        onSessionInvalidated,
      }),
    [debounceMs, maxConcurrent, onSessionInvalidated, queryClient, session.id, storage],
  );

  useEffect(() => {
    controller.syncServerSession(session);
  }, [controller, session]);

  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );

  const effectiveSession = useMemo(
    () => controller.getEffectiveSession(session),
    // `snapshot.version` invalidates the memo whenever controller drafts/confirmations update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller, session, snapshot.version],
  );

  const updateSetFields = useCallback(
    (setId: number, patch: Partial<SetActualFields>, options?: UpdateSetFieldsOptions) => {
      controller.updateSetFields(setId, patch, options);
    },
    [controller],
  );

  const toggleSetCompleted = useCallback(
    (setId: number, targetCompleted: boolean): boolean =>
      controller.toggleSetCompleted(setId, targetCompleted),
    [controller],
  );

  const resolveConflict = useCallback(
    (setId: number, resolution: ConflictResolution) => {
      controller.resolveConflict(setId, resolution);
    },
    [controller],
  );

  const retryValidationBlocked = useCallback(
    (setId: number) => {
      controller.retryValidationBlocked(setId);
    },
    [controller],
  );

  const flushSet = useCallback(
    (setId: number) => controller.flushSet(setId),
    [controller],
  );

  const flushAll = useCallback(
    (): Promise<FlushResult> => controller.flushAll(),
    [controller],
  );

  const retryAll = useCallback(() => {
    controller.retryAll();
  }, [controller]);

  const clearSessionQueue = useCallback(() => {
    controller.clearSessionQueue();
  }, [controller]);

  const recoverRetryPersistence = useCallback(
    (): Promise<boolean> => controller.recoverRetryPersistence(),
    [controller],
  );

  const acknowledgeUnrecoverableRetryMetadata = useCallback(
    (): boolean => controller.acknowledgeUnrecoverableRetryMetadata(),
    [controller],
  );

  const addSet = useCallback(
    (exerciseId: number, options?: AddSetOptions): Promise<AddSetResult> =>
      controller.addSet(exerciseId, options),
    [controller],
  );

  const retryAddSet = useCallback(
    (exerciseId: number): Promise<AddSetResult> => controller.retryAddSet(exerciseId),
    [controller],
  );

  const dismissAddSetError = useCallback(
    (exerciseId: number): void => {
      controller.dismissAddSetError(exerciseId);
    },
    [controller],
  );

  const deleteSet = useCallback(
    (setId: number): Promise<DeleteSetResult> => controller.deleteSet(setId),
    [controller],
  );

  const reconcileDeleteSet = useCallback(
    (setId: number): Promise<DeleteSetResult> => controller.reconcileDeleteSet(setId),
    [controller],
  );

  const dismissDeleteSetError = useCallback(
    (setId: number): void => {
      controller.dismissDeleteSetError(setId);
    },
    [controller],
  );

  return {
    effectiveSession,
    syncStatus: snapshot.syncStatus,
    lifecycleState: snapshot.lifecycleState,
    isClosing: snapshot.isClosing,
    retryMetadataHealth: snapshot.retryMetadataHealth,
    unrecoverableAcknowledged: snapshot.unrecoverableAcknowledged,
    retryBlockedReasonMessage: snapshot.retryBlockedReasonMessage,
    pendingCount: snapshot.pendingCount,
    setErrors: snapshot.setErrors,
    conflicts: snapshot.conflicts,
    validationBlocked: snapshot.validationBlocked,
    persistenceError: snapshot.persistenceError,
    isPersisted: snapshot.isPersisted,
    isRateLimited: snapshot.isRateLimited,
    pausedUntilMs: snapshot.pausedUntilMs,
    addSetStateByExercise: snapshot.addSetStateByExercise,
    deleteSetStateById: snapshot.deleteSetStateById,
    inFlightSetIds: snapshot.inFlightSetIds,
    isDraftsHydrated: snapshot.isDraftsHydrated,
    updateSetFields,
    toggleSetCompleted,
    resolveConflict,
    retryValidationBlocked,
    flushSet,
    flushAll,
    retryAll,
    clearSessionQueue,
    recoverRetryPersistence,
    acknowledgeUnrecoverableRetryMetadata,
    addSet,
    retryAddSet,
    dismissAddSetError,
    deleteSet,
    reconcileDeleteSet,
    dismissDeleteSetError,
  };
}
