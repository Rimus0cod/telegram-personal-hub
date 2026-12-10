import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  Dumbbell,
  Info,
  RefreshCw,
} from 'lucide-react';
import { useTelegramBackButton } from '../api/telegram';
import { useI18n } from '../i18n-provider';
import {
  formatRepRange,
  formatReps,
  formatRestSeconds,
  formatRir,
  formatRpe,
  formatSessionPlannedVolume,
  formatVolumeSummary,
  formatWeight,
} from './format';
import {
  SESSION_EXERCISE_STATUS_LABELS,
  SESSION_STATUS_LABELS,
  SET_TYPE_LABELS,
  labelFor,
} from './labels';
import type { SessionDetail, SessionSet } from './types';
import {
  useActiveSessionControl,
  type SessionCloseAction,
  type SessionClosedResult,
} from './useActiveSessionControl';
import { useGymSessionController } from './gym/useGymSessionController';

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

function ActiveSessionSetRow({ setItem }: { setItem: SessionSet }) {
  const { t, formatNumber } = useI18n();
  const targetRir = formatRir(setItem.target_rir, formatNumber);
  const targetRpe = formatRpe(setItem.target_rpe, formatNumber);
  const actualRir = formatRir(setItem.actual_rir, formatNumber);
  const actualRpe = formatRpe(setItem.actual_rpe, formatNumber);

  const hasPlan =
    setItem.target_reps_min !== null ||
    setItem.target_reps_max !== null ||
    setItem.target_weight !== null ||
    targetRir !== null ||
    targetRpe !== null ||
    setItem.rest_seconds !== null;

  const hasActual =
    setItem.completed ||
    setItem.actual_reps !== null ||
    setItem.actual_weight !== null ||
    actualRir !== null ||
    actualRpe !== null;

  return (
    <div className={`workout-history-set ${setItem.completed ? 'is-completed' : ''}`}>
      <div className="workout-history-set-head">
        <span className="workout-set-num">#{formatNumber(setItem.set_number)}</span>
        <span className="workout-badge">{labelFor(SET_TYPE_LABELS, setItem.set_type, t)}</span>
        {setItem.completed && (
          <span className="workout-set-state">
            <CheckCircle2 size={14} />
            <span>{t('Выполнено')}</span>
          </span>
        )}
      </div>

      <div className="workout-compare-grid">
        <div className="workout-compare-col">
          <small>{t('План')}</small>
          <span>
            {hasPlan ? (
              <>
                {formatRepRange(setItem.target_reps_min, setItem.target_reps_max, formatNumber)}
                {' × '}
                {formatWeight(setItem.target_weight, formatNumber, t)}
                {targetRir ? ` · ${targetRir}` : ''}
                {targetRpe ? ` · ${targetRpe}` : ''}
                {setItem.rest_seconds !== null
                  ? ` · ${formatRestSeconds(setItem.rest_seconds, formatNumber, t)}`
                  : ''}
              </>
            ) : (
              '—'
            )}
          </span>
        </div>

        {hasActual && (
          <div className="workout-compare-col">
            <small>{t('Факт')}</small>
            <span>
              {formatReps(setItem.actual_reps, formatNumber)}
              {' × '}
              {formatWeight(setItem.actual_weight, formatNumber, t)}
              {actualRir ? ` · ${actualRir}` : ''}
              {actualRpe ? ` · ${actualRpe}` : ''}
            </span>
          </div>
        )}
      </div>

      {setItem.notes && <p className="workout-muted">{setItem.notes}</p>}
    </div>
  );
}

export default function ActiveSessionScreen({
  session,
  onBack,
  onClosed,
}: ActiveSessionScreenProps) {
  const { t, formatDate, formatNumber } = useI18n();
  const [confirmation, setConfirmation] = useState<SessionConfirmation | null>(null);

  const confirmLockSessionIdRef = useRef<number | null>(null);
  const dialogRef = useRef<HTMLElement | null>(null);
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  const triggerElRef = useRef<HTMLButtonElement | null>(null);
  const wasDialogOpenRef = useRef(false);

  const control = useActiveSessionControl({
    activeSessionId: session.id,
    onClosed,
  });
  const gym = useGymSessionController({ session });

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
    typeof session.working_sets === 'number' && typeof session.completed_sets === 'number';
  const plannedVolumeSummary = formatSessionPlannedVolume(session, formatNumber, t);
  const actualVolumeSummary = formatVolumeSummary(
    {
      volume: session.actual_volume,
      totalSets: session.completed_sets,
      unknownSets: session.unknown_actual_sets,
    },
    formatNumber,
    t,
  );

  return (
    <section className="workout-active-screen" aria-label={t('Активная тренировка')}>
      <div className="workout-fullscreen-bar">
        <button
          type="button"
          className="workout-back-button"
          onClick={handleBackRequest}
          disabled={isBackBlocked}
        >
          <ArrowLeft size={17} />
          <span>{t('К обзору')}</span>
        </button>
        <span className="workout-badge accent">
          {labelFor(SESSION_STATUS_LABELS, session.status, t)}
        </span>
      </div>

      <article className="workout-active-card">
        <div className="workout-active-head">
          <Dumbbell size={20} />
          <div>
            <span className="workout-eyebrow">{t('Активная тренировка')}</span>
            <h1>{session.name}</h1>
          </div>
        </div>

        <p className="workout-meta">
          {t('Начало: {date}', {
            date: formatDate(new Date(session.started_at), {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
              hour: '2-digit',
              minute: '2-digit',
            }),
          })}
        </p>

        {session.notes && <p className="workout-muted">{session.notes}</p>}

        {hasKnownStats && (
          <>
            <div className="workout-stats-grid">
              <div className="workout-stat">
                <b>
                  {formatNumber(session.completed_sets)} / {formatNumber(session.working_sets)}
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

      <div className="workout-info-banner" role="note">
        <Info size={18} />
        <p>
          {t(
            'Полноценный Gym Mode (ввод фактических подходов и таймер отдыха) пока не реализован. Здесь можно просмотреть план и завершить или отменить текущую тренировку.',
          )}
        </p>
      </div>

      {gym.retryMetadataHealth === 'retry_metadata_unrecoverable' && (
        <div className="workout-error-box" role="alert">
          <p>
            {t(
              'Срок серверного ограничения Retry-After неизвестен. Автоматическая синхронизация приостановлена. Локальные изменения не будут отправлены до безопасного восстановления.',
            )}
          </p>
          {!gym.unrecoverableAcknowledged ? (
            <button
              type="button"
              className="secondary-button compact"
              onClick={() => gym.acknowledgeUnrecoverableRetryMetadata()}
            >
              <span>{t('Понятно')}</span>
            </button>
          ) : (
            <p className="workout-muted">
              {t('Ознакомление подтверждено. Автоматическая отправка по-прежнему заблокирована.')}
            </p>
          )}
        </div>
      )}

      {!gym.isPersisted && (
        <div className="workout-error-box" role="alert">
          <p>
            {gym.persistenceError ??
              t(
                'Не удалось сохранить локальные изменения на устройстве. Не закрывайте приложение, чтобы не потерять данные.',
              )}
          </p>
        </div>
      )}

      {control.error && control.error.sessionId === session.id && !activeConfirmation && (
        <div className="workout-error-box" role="alert">
          <p>{control.error.message}</p>
          <button
            type="button"
            className="secondary-button compact"
            disabled={isBackBlocked}
            onClick={() => void control.retry(session.id)}
          >
            <RefreshCw size={14} />
            <span>{t('Повторить')}</span>
          </button>
        </div>
      )}

      {session.exercises.length === 0 ? (
        <div className="workout-empty">
          <Dumbbell size={22} />
          <b>{t('Упражнений пока нет')}</b>
          <small>
            {t('Эта тренировка начата без заранее заданных упражнений.')}
          </small>
        </div>
      ) : (
        <div className="workout-detail">
          {session.exercises.map((exercise) => (
            <article key={exercise.id} className="workout-card">
              <div className="workout-card-top">
                <h3>{exercise.exercise_name}</h3>
                <span className="workout-badge">
                  {labelFor(SESSION_EXERCISE_STATUS_LABELS, exercise.status, t)}
                </span>
              </div>
              {exercise.notes && <p className="workout-muted">{exercise.notes}</p>}
              {exercise.sets.length === 0 ? (
                <p className="workout-muted">{t('Подходы не заданы.')}</p>
              ) : (
                <div className="workout-sets-list">
                  {exercise.sets.map((setItem) => (
                    <ActiveSessionSetRow key={setItem.id} setItem={setItem} />
                  ))}
                </div>
              )}
            </article>
          ))}
        </div>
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
