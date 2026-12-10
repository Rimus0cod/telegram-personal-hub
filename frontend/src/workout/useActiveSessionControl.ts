import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import { abandonSession, finishSession, getActiveSession } from './api';
import {
  abortSessionClose,
  beginSessionClose,
  confirmSessionClosed,
  flushSessionBeforeFinish,
  hasPendingInFlightBeforeAbandon,
  hasPendingWorkBeforeFinish,
  markSessionCloseSubmitting,
  waitForSessionInFlightBeforeAbandon,
} from './gym/gymSessionStore';
import { invalidateWorkoutSessionClosed, workoutKeys } from './queryKeys';
import type { SessionDetail } from './types';

export type SessionCloseAction = 'finish' | 'abandon';

export interface SessionClosedResult {
  action: SessionCloseAction;
  sessionId: number;
  session: SessionDetail | null;
  reconciled: boolean;
}

export interface ActiveSessionErrorState {
  action: SessionCloseAction;
  sessionId: number;
  message: string;
  isConflict: boolean;
  isAuthExpired: boolean;
}

export interface UseActiveSessionControlOptions {
  activeSessionId: number;
  onClosed: (result: SessionClosedResult) => void;
}

interface PendingOperation {
  action: SessionCloseAction;
  sessionId: number;
}

export function useActiveSessionControl({
  activeSessionId,
  onClosed,
}: UseActiveSessionControlOptions) {
  const { t } = useI18n();
  const queryClient = useQueryClient();

  const activeSessionIdRef = useRef(activeSessionId);
  activeSessionIdRef.current = activeSessionId;

  const inFlightSessionsRef = useRef<Set<number>>(new Set());
  const lastRequestRef = useRef<PendingOperation | null>(null);
  const notifiedSessionIdsRef = useRef<Set<number>>(new Set());

  const [pending, setPending] = useState<PendingOperation | null>(null);
  const [rawError, setRawError] = useState<ActiveSessionErrorState | null>(null);

  useEffect(() => {
    setRawError((prev) => (prev && prev.sessionId !== activeSessionId ? null : prev));
    if (lastRequestRef.current && lastRequestRef.current.sessionId !== activeSessionId) {
      lastRequestRef.current = null;
    }
  }, [activeSessionId]);

  const emitClosed = useCallback(
    (result: SessionClosedResult) => {
      if (notifiedSessionIdsRef.current.has(result.sessionId)) return;
      notifiedSessionIdsRef.current.add(result.sessionId);
      onClosed(result);
    },
    [onClosed],
  );

  const invalidateClosedLists = useCallback(
    async (sessionId: number) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.summary() }),
        queryClient.invalidateQueries({ queryKey: ['workouts', 'sessions', 'history'] }),
        queryClient.invalidateQueries({ queryKey: workoutKeys.programs.all() }),
        queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.detail(sessionId) }),
      ]);
    },
    [queryClient],
  );

  const execute = useCallback(
    async (action: SessionCloseAction, sessionId: number): Promise<SessionDetail | null> => {
      if (inFlightSessionsRef.current.has(sessionId)) return null;
      if (activeSessionIdRef.current !== sessionId) return null;
      if (!beginSessionClose(sessionId, action)) return null;

      inFlightSessionsRef.current.add(sessionId);
      lastRequestRef.current = { action, sessionId };
      setPending({ action, sessionId });
      setRawError((prev) => (prev && prev.sessionId === sessionId ? null : prev));

      try {
        if (action === 'finish') {
          if (hasPendingWorkBeforeFinish(sessionId)) {
            const flush = await flushSessionBeforeFinish(sessionId, queryClient);
            if (!flush.ok) {
              if (flush.reason === 'session_invalidated') {
                const beforeReconcile = queryClient.getQueryData<SessionDetail | null>(
                  workoutKeys.sessions.active(),
                );
                try {
                  const reconciled = await queryClient.fetchQuery({
                    queryKey: workoutKeys.sessions.active(),
                    queryFn: ({ signal }) => getActiveSession(signal),
                    staleTime: 0,
                  });
                  if (
                    reconciled !== null &&
                    reconciled !== undefined &&
                    reconciled.id === sessionId
                  ) {
                    abortSessionClose(sessionId, {
                      confirmedStillActive: true,
                      clearInvalidated: true,
                    });
                    if (activeSessionIdRef.current === sessionId) {
                      setRawError({
                        action,
                        sessionId,
                        message: t('Не удалось завершить тренировку: {error}', {
                          error:
                            flush.errorMessage ??
                            t('Не удалось сохранить изменения подходов перед завершением.'),
                        }),
                        isConflict: false,
                        isAuthExpired: false,
                      });
                    }
                    return null;
                  }
                  const sameSessionBefore =
                    beforeReconcile === null ||
                    beforeReconcile === undefined ||
                    beforeReconcile.id === sessionId;
                  if (reconciled === null && sameSessionBefore) {
                    confirmSessionClosed(sessionId);
                    await invalidateClosedLists(sessionId);
                    emitClosed({
                      action,
                      sessionId,
                      session: null,
                      reconciled: true,
                    });
                    return null;
                  }
                  // Different active session: preserve old drafts, keep old session fail-closed,
                  // and surface conflict without touching the new active session.
                  abortSessionClose(sessionId, { confirmedStillActive: false });
                  if (activeSessionIdRef.current === sessionId) {
                    setRawError({
                      action,
                      sessionId,
                      message: t('Эта тренировка уже завершена или отменена.'),
                      isConflict: true,
                      isAuthExpired: false,
                    });
                  }
                  return null;
                } catch {
                  abortSessionClose(sessionId, { confirmedStillActive: false });
                  if (activeSessionIdRef.current === sessionId) {
                    setRawError({
                      action,
                      sessionId,
                      message: t('Не удалось завершить тренировку: {error}', {
                        error:
                          flush.errorMessage ??
                          t('Не удалось сохранить изменения подходов перед завершением.'),
                      }),
                      isConflict: true,
                      isAuthExpired: false,
                    });
                  }
                  return null;
                }
              }

              abortSessionClose(sessionId, { confirmedStillActive: true });
              if (activeSessionIdRef.current === sessionId) {
                const isAuthExpired = flush.reason === 'auth_expired';
                const message = isAuthExpired
                  ? t('Сессия Telegram истекла. Откройте приложение заново через бота.')
                  : t('Не удалось завершить тренировку: {error}', {
                      error:
                        flush.errorMessage ??
                        t('Не удалось сохранить изменения подходов перед завершением.'),
                    });
                setRawError({
                  action,
                  sessionId,
                  message,
                  isConflict: false,
                  isAuthExpired,
                });
              }
              return null;
            }
          }
          markSessionCloseSubmitting(sessionId);
        } else if (hasPendingInFlightBeforeAbandon(sessionId)) {
          await waitForSessionInFlightBeforeAbandon(sessionId);
        }

        const updated =
          action === 'finish'
            ? await finishSession(sessionId)
            : await abandonSession(sessionId);

        confirmSessionClosed(sessionId);
        queryClient.setQueryData(workoutKeys.sessions.detail(updated.id), updated);

        const currentActive = queryClient.getQueryData<SessionDetail | null>(
          workoutKeys.sessions.active(),
        );
        const hasDifferentActive =
          currentActive !== null &&
          currentActive !== undefined &&
          currentActive.id !== sessionId;

        if (hasDifferentActive) {
          // A newer/different session is already active in cache: never clobber it
          // with null from a late response for sessionId, and never close screen B.
          await invalidateWorkoutSessionClosed(queryClient, updated.id);
          return updated;
        }

        queryClient.setQueryData(workoutKeys.sessions.active(), null);
        await invalidateWorkoutSessionClosed(queryClient, updated.id);
        emitClosed({
          action,
          sessionId: updated.id,
          session: updated,
          reconciled: false,
        });
        return updated;
      } catch (err) {
        const status =
          typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : null;
        const isConflict = status === 409;
        const isAuthExpired = status === 401;
        const isAmbiguous =
          (err instanceof ApiError &&
            (err.code === 'timeout' || err.code === 'network')) ||
          status === null ||
          status >= 500;

        const message = isConflict
          ? t('Эта тренировка уже завершена или отменена.')
          : isAuthExpired
            ? t('Сессия Telegram истекла. Откройте приложение заново через бота.')
            : action === 'finish'
              ? t('Не удалось завершить тренировку: {error}', {
                  error: friendlyError(err, t),
                })
              : t('Не удалось отменить тренировку: {error}', {
                  error: friendlyError(err, t),
                });

        // Never leak a late error from session A onto a newer displayed session B.
        if (activeSessionIdRef.current === sessionId) {
          setRawError({
            action,
            sessionId,
            message,
            isConflict,
            isAuthExpired,
          });
        }

        // Never clear active session cache on error. On ambiguous or conflict
        // outcomes, reconcile against server truth; only notify closure and refresh
        // closed lists if a successful refetch confirmed active === null and the
        // cache did not already belong to a different active session.
        if (isConflict || status === 404 || isAmbiguous) {
          const beforeReconcile = queryClient.getQueryData<SessionDetail | null>(
            workoutKeys.sessions.active(),
          );
          await queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
          const activeState = queryClient.getQueryState(workoutKeys.sessions.active());
          const reconciled = queryClient.getQueryData<SessionDetail | null>(
            workoutKeys.sessions.active(),
          );
          const sameSessionBefore =
            beforeReconcile === null ||
            beforeReconcile === undefined ||
            beforeReconcile.id === sessionId;

          if (
            sameSessionBefore &&
            activeState?.status === 'success' &&
            !activeState.error &&
            reconciled === null
          ) {
            confirmSessionClosed(sessionId);
            await invalidateClosedLists(sessionId);
            emitClosed({
              action,
              sessionId,
              session: null,
              reconciled: true,
            });
          } else if (
            activeState?.status === 'success' &&
            !activeState.error &&
            reconciled !== null &&
            reconciled !== undefined &&
            reconciled.id === sessionId
          ) {
            abortSessionClose(sessionId, { confirmedStillActive: true });
          } else {
            abortSessionClose(sessionId, { confirmedStillActive: false });
          }
        } else {
          abortSessionClose(sessionId, { confirmedStillActive: true });
        }

        return null;
      } finally {
        inFlightSessionsRef.current.delete(sessionId);
        setPending((prev) => (prev && prev.sessionId === sessionId ? null : prev));
      }
    },
    [emitClosed, invalidateClosedLists, queryClient, t],
  );

  const finish = useCallback(
    (sessionId: number) => execute('finish', sessionId),
    [execute],
  );

  const abandon = useCallback(
    (sessionId: number) => execute('abandon', sessionId),
    [execute],
  );

  const retry = useCallback(
    (expectedSessionId?: number) => {
      const last = lastRequestRef.current;
      if (!last) return Promise.resolve(null);
      if (expectedSessionId !== undefined && last.sessionId !== expectedSessionId) {
        return Promise.resolve(null);
      }
      if (last.sessionId !== activeSessionIdRef.current) {
        return Promise.resolve(null);
      }
      return execute(last.action, last.sessionId);
    },
    [execute],
  );

  const clearError = useCallback(() => setRawError(null), []);

  const isInFlightForSession = useCallback(
    (sessionId: number) => inFlightSessionsRef.current.has(sessionId),
    [],
  );

  const pendingAction =
    pending !== null && pending.sessionId === activeSessionId ? pending.action : null;
  const error =
    rawError !== null && rawError.sessionId === activeSessionId ? rawError : null;

  return {
    pendingAction,
    isSubmitting: pendingAction !== null,
    isInFlightForSession,
    error,
    finish,
    abandon,
    retry,
    clearError,
  };
}
