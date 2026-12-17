import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import ActiveSessionScreen from './ActiveSessionScreen';
import WorkoutHistory from './WorkoutHistory';
import WorkoutLibrary from './WorkoutLibrary';
import WorkoutOverview from './WorkoutOverview';
import WorkoutPrograms from './WorkoutPrograms';
import { getActiveSession } from './api';
import { workoutKeys } from './queryKeys';
import type { SessionDetail } from './types';
import type { SessionClosedResult } from './useActiveSessionControl';
import { useStartWorkoutSession } from './useStartWorkoutSession';
import './workout.css';

export type WorkoutSection = 'overview' | 'programs' | 'library' | 'history';

export const WORKOUT_SECTIONS = [
  { id: 'overview', label: 'Обзор' },
  { id: 'programs', label: 'Программы' },
  { id: 'library', label: 'Упражнения' },
  { id: 'history', label: 'История' },
] as const;

export interface WorkoutHomeProps {
  widgetLink?: {target:string}|null;
  initData: string;
  activeSession?: SessionDetail | null;
  activeSessionLoading?: boolean;
  activeSessionError?: unknown;
  onOpenActiveSession?: () => void;
  onFullscreenChange?: (fullscreen: boolean) => void;
}

function isSessionDetail(value: unknown): value is SessionDetail {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as { id?: unknown }).id === 'number' &&
      typeof (value as { name?: unknown }).name === 'string',
  );
}

export default function WorkoutHome({
  widgetLink,
  initData,
  activeSession = null,
  activeSessionLoading = false,
  activeSessionError = null,
  onOpenActiveSession,
  onFullscreenChange,
}: WorkoutHomeProps) {
  const { t } = useI18n();
  const [section, setSection] = useState<WorkoutSection>('overview');
  const [historySessionId, setHistorySessionId] = useState<number | null>(null);
  const [dismissedSessionId, setDismissedSessionId] = useState<number | null>(null);
  const [sessionNotice, setSessionNotice] = useState('');
  const [pendingFocusAfterClose, setPendingFocusAfterClose] = useState(false);
  useEffect(()=>{
    if(widgetLink?.target!=='workout' && widgetLink?.target!=='history') return;
    setDismissedSessionId(null);
    setHistorySessionId(null);
    setSection(widgetLink.target==='history'?'history':'overview');
  },[widgetLink]);

  const lastNotifiedClosedIdRef = useRef<number | null>(null);
  const shellRef = useRef<HTMLElement | null>(null);
  const noticeRef = useRef<HTMLDivElement | null>(null);

  const activeQuery = useQuery({
    queryKey: workoutKeys.sessions.active(),
    queryFn: ({ signal }) => getActiveSession(signal),
    enabled: !!initData,
    retry: false,
    refetchOnMount: 'always',
  });

  const resolvedActiveSession: SessionDetail | null =
    activeQuery.data !== undefined
      ? isSessionDetail(activeQuery.data)
        ? activeQuery.data
        : null
      : activeSession;

  const resolvedLoading = activeSessionLoading || (Boolean(initData) && activeQuery.isLoading);
  const resolvedError = activeQuery.error ?? activeSessionError;

  const isActiveScreenOpen = Boolean(
    resolvedActiveSession && dismissedSessionId !== resolvedActiveSession.id,
  );

  const openActiveScreen = useCallback(() => {
    setDismissedSessionId(null);
    setSessionNotice('');
    setHistorySessionId(null);
    setSection('overview');
    onOpenActiveSession?.();
  }, [onOpenActiveSession]);

  const handleOpenHistorySession = useCallback((sessionId: number) => {
    setHistorySessionId(sessionId);
    setSection('history');
  }, []);

  const handleClearInitialHistorySession = useCallback(() => {
    setHistorySessionId(null);
  }, []);

  const handleBackFromActive = useCallback(() => {
    if (resolvedActiveSession) {
      setDismissedSessionId(resolvedActiveSession.id);
    }
    setSection('overview');
  }, [resolvedActiveSession]);

  const handleSessionClosed = useCallback(
    (result: SessionClosedResult) => {
      setDismissedSessionId(null);
      setSection('overview');
      if (lastNotifiedClosedIdRef.current === result.sessionId) {
        return;
      }
      lastNotifiedClosedIdRef.current = result.sessionId;
      setSessionNotice(
        result.action === 'finish'
          ? t('Тренировка завершена и сохранена в истории.')
          : t('Тренировка отменена.'),
      );
      setPendingFocusAfterClose(true);
    },
    [t],
  );

  useEffect(() => {
    if (!pendingFocusAfterClose || isActiveScreenOpen) return;
    const target = noticeRef.current ?? shellRef.current;
    target?.focus();
    setPendingFocusAfterClose(false);
  }, [pendingFocusAfterClose, isActiveScreenOpen]);

  useEffect(() => {
    onFullscreenChange?.(isActiveScreenOpen);
  }, [isActiveScreenOpen, onFullscreenChange]);

  useEffect(() => {
    return () => {
      onFullscreenChange?.(false);
    };
  }, [onFullscreenChange]);

  const startWorkout = useStartWorkoutSession({
    onStarted: () => {
      lastNotifiedClosedIdRef.current = null;
      openActiveScreen();
    },
  });

  const isAuthExpired =
    typeof (resolvedError as { status?: unknown })?.status === 'number' &&
    (resolvedError as { status: number }).status === 401;

  if (isActiveScreenOpen && resolvedActiveSession) {
    return (
      <ActiveSessionScreen
        key={resolvedActiveSession.id}
        session={resolvedActiveSession}
        onBack={handleBackFromActive}
        onClosed={handleSessionClosed}
      />
    );
  }

  return (
    <section
      ref={shellRef}
      tabIndex={-1}
      className="workout-shell"
      aria-label={t('Тренировки')}
    >
      <div className="workout-tabs" role="tablist" aria-label={t('Разделы тренировок')}>
        {WORKOUT_SECTIONS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={section === item.id}
            className={section === item.id ? 'active' : ''}
            onClick={() => {
              setHistorySessionId(null);
              setSection(item.id);
            }}
          >
            {t(item.label)}
          </button>
        ))}
      </div>

      {!initData && (
        <p className="workout-notice" role="status">
          {t('Откройте Mini App через Telegram, чтобы управлять тренировками.')}
        </p>
      )}

      {sessionNotice && (
        <div
          ref={noticeRef}
          tabIndex={-1}
          className="workout-success-notice"
          role="status"
        >
          <span>{sessionNotice}</span>
          <button
            type="button"
            className="workout-notice-close"
            aria-label={t('Скрыть уведомление')}
            onClick={() => setSessionNotice('')}
          >
            <X size={16} />
          </button>
        </div>
      )}

      {Boolean(resolvedError) && (
        <p className="workout-error" role="alert">
          {isAuthExpired
            ? t('Сессия Telegram истекла. Откройте приложение заново через бота.')
            : t('Не удалось загрузить активную тренировку: {error}', {
                error: friendlyError(resolvedError, t),
              })}
        </p>
      )}

      {section === 'overview' && (
        <WorkoutOverview
          initData={initData}
          activeSession={resolvedActiveSession}
          activeSessionLoading={resolvedLoading}
          startWorkout={startWorkout}
          onOpenActiveSession={openActiveScreen}
          onOpenHistorySession={handleOpenHistorySession}
        />
      )}

      {section === 'programs' && (
        <WorkoutPrograms
          initData={initData}
          activeSession={resolvedActiveSession}
          startWorkout={startWorkout}
          onOpenActiveSession={openActiveScreen}
        />
      )}

      {section === 'library' && <WorkoutLibrary initData={initData} />}

      {section === 'history' && (
        <WorkoutHistory
          initData={initData}
          initialSessionId={historySessionId}
          onClearInitialSession={handleClearInitialHistorySession}
        />
      )}
    </section>
  );
}
