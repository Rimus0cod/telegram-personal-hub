import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RefreshCw, RotateCcw, Settings2, SkipForward, Trash2, Volume2, VolumeX, X } from 'lucide-react';
import { FOCUS_MODES, isValidDurationMinutes, modeLabel } from './modes';
import { formatClock, sessionKey, type CompletedSession, type PendingSession } from './timer';
import { newCompletionKeys, playCompletionSound, readSoundEnabled, writeSoundEnabled } from './sound';
import type { FocusTimerController } from './useFocusTimer';
import { useI18n } from '../i18n-provider';
import './FocusTimer.css';

export interface FocusStats {
  sessions?: number;
  focus_minutes?: number;
}

interface FocusTimerProps {
  timer: FocusTimerController;
  stats?: FocusStats;
  statsError?: string | null;
  saveError?: string | null;
  saving?: boolean;
}

function pendingStatus(item: PendingSession, t: (source: string, vars?: Record<string, string | number>) => string): string {
  if (item.lastErrorKind === 'permanent') return t('Сервер отклонил сессию');
  if (item.failedAttempts > 0) {
    return t('Ошибка отправки · попыток: {count}', { count: item.failedAttempts });
  }
  if (item.requiresManualRetry) return t('Ожидает подтверждения');
  return t('Отправляется…');
}

/** Removing an unsaved session is destructive, so it always needs a confirmation. */
function confirmDiscard(timer: FocusTimerController, session: CompletedSession, message: string) {
  const telegram = (
    window as unknown as {
      Telegram?: {
        WebApp?: {
          showConfirm?: (
            message: string,
            callback: (confirmed: boolean) => void,
          ) => void;
        };
      };
    }
  ).Telegram?.WebApp;
  if (telegram?.showConfirm) {
    telegram.showConfirm(message, (confirmed: boolean) => {
      if (confirmed) timer.discardPending(session);
    });
    return;
  }
  if (window.confirm(message)) timer.discardPending(session);
}

export default function FocusTimer({
  timer,
  stats,
  statsError,
  saveError,
  saving = false,
}: FocusTimerProps) {
  const { t, formatDate } = useI18n();
  const primaryLabel = timer.isRunning ? t('Пауза') : timer.isPaused ? t('Продолжить') : t('Старт');
  const notice = timer.restoreNotice;
  const [durationInput, setDurationInput] = useState(String(timer.durationMinutes));
  const [durationError, setDurationError] = useState<string | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(() => readSoundEnabled());
  const knownPendingRef = useRef<Set<string>>(
    new Set(timer.pending.map((item) => sessionKey(item.session))),
  );

  useEffect(() => {
    setDurationInput(String(timer.durationMinutes));
    setDurationError(null);
  }, [timer.mode, timer.durationMinutes]);

  useEffect(() => {
    const fresh = newCompletionKeys(knownPendingRef.current, timer.pending);
    for (const key of fresh) knownPendingRef.current.add(key);
    if (fresh.length > 0 && soundEnabled) playCompletionSound();
  }, [timer.pending, soundEnabled]);

  function handlePrimary() {
    if (timer.isRunning) timer.pause();
    else if (timer.isPaused) timer.resume();
    else timer.start();
  }

  function applyDuration() {
    if (timer.isRunning || timer.isPaused) {
      setDurationError(t('Сначала завершите или сбросьте текущую сессию.'));
      return;
    }
    const minutes = Number(durationInput);
    if (!isValidDurationMinutes(minutes)) {
      setDurationError(t('Введите целое число от 1 до 180 минут.'));
      return;
    }
    if (!timer.setDuration(minutes)) {
      setDurationError(t('Не удалось изменить длительность.'));
      return;
    }
    setDurationError(null);
  }

  function toggleSound() {
    const next = !soundEnabled;
    setSoundEnabled(next);
    writeSoundEnabled(next);
  }

  return (
    <section className="timer">
      <div className="segmented modes">
        {FOCUS_MODES.map((mode) => (
          <button
            key={mode.id}
            className={timer.mode === mode.id ? 'active' : ''}
            onClick={() => timer.setMode(mode.id)}
          >
            {t(mode.label)}
          </button>
        ))}
      </div>
      <div className="timer-mode">
        {t(modeLabel(timer.mode))} · {timer.durationMinutes} {t('мин')}
      </div>
      <div className="timer-clock">{formatClock(timer.remainingSeconds)}</div>
      <div className="timer-controls">
        <button className="primary-button timer-primary" onClick={handlePrimary}>
          {timer.isRunning ? <Pause /> : <Play />}
          {primaryLabel}
        </button>
        <button className="icon timer-reset" onClick={() => timer.reset()} aria-label={t('Сбросить таймер')}>
          <RotateCcw />
        </button>
      </div>
      {timer.status === 'completed' && (
        <p className="timer-complete" role="status">
          {t('Таймер завершён.')}
        </p>
      )}
      <details className="timer-settings">
        <summary><Settings2 size={15} />{t('Настройки')}</summary>
        <div className="timer-settings-body">
          <div className="timer-setting-row">
            <label htmlFor="focus-duration">{t('Длительность')}</label>
            <div className="timer-duration-field">
              <input
                id="focus-duration"
                type="number"
                min="1"
                max="180"
                step="1"
                inputMode="numeric"
                value={durationInput}
                disabled={timer.isRunning || timer.isPaused}
                onChange={(event) => setDurationInput(event.target.value)}
                onBlur={applyDuration}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    applyDuration();
                  }
                  if (event.key === 'Escape') {
                    setDurationInput(String(timer.durationMinutes));
                    setDurationError(null);
                  }
                }}
                aria-label={t('Своя длительность в минутах')}
              />
              <span>{t('мин')}</span>
            </div>
          </div>
          <small className="timer-recommended">
            {t('Рекомендуется: {minutes} мин', { minutes: timer.recommendedMinutes })}
            {timer.isCustomDuration ? t(' · сейчас своя') : ''}
          </small>
          {durationError && <span className="error">{durationError}</span>}
          <button className="sound-toggle" onClick={toggleSound} type="button">
            {soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            {soundEnabled ? t('Звук завершения включён') : t('Звук завершения выключен')}
          </button>
        </div>
      </details>
      {statsError ? (
        <p className="error">{t('Не удалось загрузить статистику: {error}', { error: statsError })}</p>
      ) : (
        <p className="timer-stats">
          {t('{sessions} сессий · {minutes} минут', {
            sessions: stats?.sessions ?? 0,
            minutes: stats?.focus_minutes ?? 0,
          })}
        </p>
      )}
      {notice &&
        (notice.kind === 'error' ? (
          <p className="error">
            {t('Не удалось восстановить таймер. Запущен новый таймер.')}
            <button
              className="icon"
              onClick={() => timer.dismissRestoreNotice()}
              aria-label={t('Скрыть уведомление')}
            >
              <X />
            </button>
          </p>
        ) : (
          <div className="notice">
            <span>
              {[
                notice.timerRestored ? t('Таймер восстановлен.') : null,
                notice.hadPending ? t('Восстановлена несохранённая сессия.') : null,
              ]
                .filter(Boolean)
                .join(' ')}
            </span>
            <button
              className="icon"
              onClick={() => timer.dismissRestoreNotice()}
              aria-label={t('Скрыть уведомление')}
            >
              <X />
            </button>
          </div>
        ))}
      {timer.hasSaveError && (
        <p className="error">
          {saveError
            ? t('Не удалось сохранить сессию: {error} Данные сессии остались в приложении.', { error: saveError })
            : t('Не удалось сохранить сессию. Данные сессии остались в приложении.')}
        </p>
      )}
      {timer.hasPending && (
        <div className="pending">
          <p>
            {timer.pendingCount === 1
              ? t('Завершённая сессия ещё не сохранена.')
              : t('Завершённых сессий без сохранения: {count}.', { count: timer.pendingCount })}
          </p>
          {timer.hasUnprotectedPending && (
            <p className="error">
              {t('Предыдущий запрос мог быть обработан сервером. Повторная отправка может создать дубликат.')}
            </p>
          )}
          <ul className="pending-list">
            {timer.pending.map((item) => (
              <li className="pending-item" key={sessionKey(item.session)}>
                <div>
                  <b>{t(modeLabel(item.session.mode))}</b>
                  <small>{formatDate(item.session.finishedAt, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</small>
                  <small>{pendingStatus(item, t)}</small>
                </div>
                <div className="pending-actions">
                  <button
                    onClick={() => timer.retryPending(item.session)}
                    disabled={saving}
                    aria-label={t('Повторить сохранение сессии {mode}', { mode: t(modeLabel(item.session.mode)) })}
                  >
                    <RefreshCw className={saving ? 'spin' : ''} />
                    {t('Повторить')}
                  </button>
                  {item.lastErrorKind === 'permanent' && timer.retryableCount > 0 && (
                    <button
                      onClick={() => timer.retryNextPending(item.session)}
                      disabled={saving}
                      aria-label={t('Пропустить сессию и повторить следующую')}
                    >
                      <SkipForward />
                      {t('Пропустить')}
                    </button>
                  )}
                  <button
                    className="danger"
                    onClick={() => confirmDiscard(timer, item.session, t('Удалить несохранённую сессию? Она не будет добавлена в статистику.'))}
                    disabled={saving}
                    aria-label={t('Удалить несохранённую сессию {mode}', { mode: t(modeLabel(item.session.mode)) })}
                  >
                    <Trash2 />
                    {t('Удалить')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
          {timer.pendingCount > 1 && timer.retryableCount > 0 && (
            <div className="pending-summary">
              <button onClick={() => timer.retryAllPending()} disabled={saving}>
                <RefreshCw className={saving ? 'spin' : ''} />
                {t('Повторить все ({count})', { count: timer.retryableCount })}
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
