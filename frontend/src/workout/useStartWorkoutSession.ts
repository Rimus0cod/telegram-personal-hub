import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError } from '../api/client';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import {
  createFreeSession,
  createOperationKey,
  createSessionFromSchedule,
  createSessionFromTemplate,
} from './api';
import { workoutKeys } from './queryKeys';
import type { SessionDetail } from './types';

type StartDescriptor =
  | { kind: 'free'; name?: string | null; notes?: string | null }
  | {
      kind: 'template';
      templateId: number;
      name?: string | null;
      notes?: string | null;
      program_id?: number | null;
      program_week_id?: number | null;
    }
  | {
      kind: 'schedule';
      programId: number;
      weekId: number;
      entryId: number;
      name?: string | null;
      notes?: string | null;
    };

export interface StartSessionErrorState {
  message: string;
  isConflict: boolean;
  isAuthExpired: boolean;
  canRetry: boolean;
}

export interface UseStartWorkoutSessionOptions {
  onStarted: (session: SessionDetail) => void;
}

const TRANSIENT_STATUSES = new Set([408, 425, 429]);

function isTransientFailure(error: unknown): boolean {
  if (!(error instanceof ApiError)) return true;
  if (error.status === null) return true;
  return error.status >= 500 || TRANSIENT_STATUSES.has(error.status);
}

function normalizeOptional(value: string | null | undefined): string {
  return value ? value.trim() : '';
}

function computeIntentKey(descriptor: StartDescriptor): string {
  switch (descriptor.kind) {
    case 'free':
      return `free:${normalizeOptional(descriptor.name)}:${normalizeOptional(descriptor.notes)}`;
    case 'template':
      return `template:${descriptor.templateId}:${descriptor.program_id ?? ''}:${descriptor.program_week_id ?? ''}:${normalizeOptional(descriptor.name)}`;
    case 'schedule':
      return `schedule:${descriptor.programId}:${descriptor.weekId}:${descriptor.entryId}:${normalizeOptional(descriptor.name)}`;
  }
}

export function useStartWorkoutSession({ onStarted }: UseStartWorkoutSessionOptions) {
  const { t } = useI18n();
  const queryClient = useQueryClient();

  const inFlightRef = useRef(false);
  const intentKeysRef = useRef<Map<string, string>>(new Map());
  const lastDescriptorRef = useRef<StartDescriptor | null>(null);

  const [isStarting, setIsStarting] = useState(false);
  const [activeIntentKey, setActiveIntentKey] = useState<string | null>(null);
  const [error, setError] = useState<StartSessionErrorState | null>(null);

  const execute = useCallback(
    async (descriptor: StartDescriptor): Promise<SessionDetail | null> => {
      if (inFlightRef.current) return null;

      const cachedActive = queryClient.getQueryData<SessionDetail | null>(
        workoutKeys.sessions.active(),
      );
      if (cachedActive && cachedActive.status === 'in_progress') {
        onStarted(cachedActive);
        return cachedActive;
      }

      const intentKey = computeIntentKey(descriptor);
      let clientId = intentKeysRef.current.get(intentKey);
      if (!clientId) {
        clientId = createOperationKey();
        intentKeysRef.current.set(intentKey, clientId);
      }

      lastDescriptorRef.current = descriptor;
      inFlightRef.current = true;
      setIsStarting(true);
      setActiveIntentKey(intentKey);
      setError(null);

      try {
        let session: SessionDetail;
        if (descriptor.kind === 'free') {
          session = await createFreeSession({
            client_id: clientId,
            name: descriptor.name,
            notes: descriptor.notes,
          });
        } else if (descriptor.kind === 'template') {
          session = await createSessionFromTemplate(descriptor.templateId, {
            client_id: clientId,
            name: descriptor.name,
            notes: descriptor.notes,
            program_id: descriptor.program_id,
            program_week_id: descriptor.program_week_id,
          });
        } else {
          session = await createSessionFromSchedule(
            descriptor.programId,
            descriptor.weekId,
            descriptor.entryId,
            {
              client_id: clientId,
              name: descriptor.name,
              notes: descriptor.notes,
            },
          );
        }

        intentKeysRef.current.delete(intentKey);
        queryClient.setQueryData(workoutKeys.sessions.active(), session);
        queryClient.setQueryData(workoutKeys.sessions.detail(session.id), session);
        await queryClient.invalidateQueries({ queryKey: ['workouts', 'sessions', 'history'] });
        onStarted(session);
        return session;
      } catch (err) {
        const status =
          typeof (err as { status?: unknown })?.status === 'number'
            ? (err as { status: number }).status
            : null;
        const isConflict = status === 409;
        const isAuthExpired = status === 401;
        const canRetry = isTransientFailure(err);

        if (isConflict) {
          const detailText =
            typeof (err as { detail?: unknown })?.detail === 'string'
              ? (err as { detail: string }).detail
              : '';
          if (detailText.includes('client_id')) {
            intentKeysRef.current.delete(intentKey);
          }
          await queryClient.invalidateQueries({ queryKey: workoutKeys.sessions.active() });
        }

        const message = isConflict
          ? t('Уже есть активная тренировка. Завершите или отмените её перед запуском новой.')
          : isAuthExpired
            ? t('Сессия Telegram истекла. Откройте приложение заново через бота.')
            : t('Не удалось начать тренировку: {error}', {
                error: friendlyError(err, t),
              });

        setError({
          message,
          isConflict,
          isAuthExpired,
          canRetry,
        });
        return null;
      } finally {
        inFlightRef.current = false;
        setIsStarting(false);
        setActiveIntentKey(null);
      }
    },
    [onStarted, queryClient, t],
  );

  const startFree = useCallback(
    (input: { name?: string | null; notes?: string | null } = {}) =>
      execute({ kind: 'free', name: input.name, notes: input.notes }),
    [execute],
  );

  const startFromTemplate = useCallback(
    (
      templateId: number,
      input: {
        name?: string | null;
        notes?: string | null;
        program_id?: number | null;
        program_week_id?: number | null;
      } = {},
    ) =>
      execute({
        kind: 'template',
        templateId,
        name: input.name,
        notes: input.notes,
        program_id: input.program_id,
        program_week_id: input.program_week_id,
      }),
    [execute],
  );

  const startFromSchedule = useCallback(
    (
      programId: number,
      weekId: number,
      entryId: number,
      input: { name?: string | null; notes?: string | null } = {},
    ) =>
      execute({
        kind: 'schedule',
        programId,
        weekId,
        entryId,
        name: input.name,
        notes: input.notes,
      }),
    [execute],
  );

  const retryLast = useCallback(() => {
    const last = lastDescriptorRef.current;
    if (!last) return Promise.resolve(null);
    return execute(last);
  }, [execute]);

  const clearError = useCallback(() => setError(null), []);

  return {
    isStarting,
    activeIntentKey,
    error,
    startFree,
    startFromTemplate,
    startFromSchedule,
    retryLast,
    clearError,
  };
}

export type StartWorkoutController = ReturnType<typeof useStartWorkoutSession>;
