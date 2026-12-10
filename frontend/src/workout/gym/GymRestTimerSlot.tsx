import { useState } from 'react';
import { CheckCircle2, Pause, Play, Settings2, SkipForward, Timer, X } from 'lucide-react';
import { useI18n } from '../../i18n-provider';
import {
  DEFAULT_REST_SECONDS,
  MAX_REST_SECONDS,
  MIN_REST_SECONDS,
  REST_DURATION_PRESETS,
  type RestTimerStatus,
} from './restTimerPersistence';
import { formatRestCountdown } from './useRestTimer';

export interface GymRestTimerSlotProps {
  status?: RestTimerStatus;
  remainingSeconds?: number;
  durationSeconds?: number;
  defaultRestSeconds?: number;
  setNumber?: number | null;
  exerciseName?: string | null;
  storageError?: string | null;
  onPause?: () => void;
  onResume?: () => void;
  onSkip?: () => void;
  onDismissCompleted?: () => void;
  onChangeDefaultSeconds?: (seconds: number) => void;
}

export default function GymRestTimerSlot({
  status = 'idle',
  remainingSeconds = 0,
  durationSeconds = 0,
  defaultRestSeconds = DEFAULT_REST_SECONDS,
  setNumber = null,
  exerciseName = null,
  storageError = null,
  onPause,
  onResume,
  onSkip,
  onDismissCompleted,
  onChangeDefaultSeconds,
}: GymRestTimerSlotProps) {
  const { t, formatNumber } = useI18n();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [customInput, setCustomInput] = useState<string>(() => String(defaultRestSeconds));

  const progressRatio =
    durationSeconds > 0
      ? Math.min(1, Math.max(0, 1 - remainingSeconds / durationSeconds))
      : 0;

  const contextLabel =
    setNumber !== null && exerciseName
      ? `#${formatNumber(setNumber)} · ${exerciseName}`
      : exerciseName ?? null;

  function applyCustomDuration() {
    if (!onChangeDefaultSeconds) return;
    const parsed = Number.parseInt(customInput.trim(), 10);
    if (!Number.isFinite(parsed) || parsed < MIN_REST_SECONDS || parsed > MAX_REST_SECONDS) {
      setCustomInput(String(defaultRestSeconds));
      return;
    }
    onChangeDefaultSeconds(parsed);
    setSettingsOpen(false);
  }

  return (
    <section
      className={`gym-rest-timer-slot is-${status}`}
      aria-label={t('Таймер отдыха')}
    >
      <div className="gym-rest-timer-row">
        <div className="gym-rest-timer-info">
          <div className="gym-rest-timer-heading">
            {status === 'completed' ? (
              <CheckCircle2 size={16} aria-hidden="true" />
            ) : (
              <Timer size={16} aria-hidden="true" />
            )}

            {status === 'running' && (
              <>
                <strong className="gym-rest-timer-clock" role="timer" aria-live="off">
                  {formatRestCountdown(remainingSeconds)}
                </strong>
                <span className="workout-badge accent">{t('Отдых')}</span>
              </>
            )}

            {status === 'paused' && (
              <>
                <strong className="gym-rest-timer-clock" role="timer" aria-live="off">
                  {formatRestCountdown(remainingSeconds)}
                </strong>
                <span className="workout-badge">{t('Пауза')}</span>
              </>
            )}

            {status === 'completed' && (
              <strong role="status" aria-live="polite">
                {t('Отдых завершён')}
              </strong>
            )}

            {status === 'idle' && (
              <span>
                {t('Отдых по умолчанию: {seconds} с', {
                  seconds: formatNumber(defaultRestSeconds),
                })}
              </span>
            )}
          </div>

          {contextLabel && status !== 'idle' && (
            <small className="gym-rest-timer-context">{contextLabel}</small>
          )}
        </div>

        <div className="gym-rest-timer-actions">
          {status === 'running' && onPause && (
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              aria-label={t('Пауза таймера отдыха')}
              onClick={onPause}
            >
              <Pause size={15} aria-hidden="true" />
              <span>{t('Пауза')}</span>
            </button>
          )}

          {status === 'paused' && onResume && (
            <button
              type="button"
              className="primary-button compact gym-touch-target"
              aria-label={t('Продолжить таймер отдыха')}
              onClick={onResume}
            >
              <Play size={15} aria-hidden="true" />
              <span>{t('Продолжить')}</span>
            </button>
          )}

          {(status === 'running' || status === 'paused') && onSkip && (
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              aria-label={t('Пропустить отдых')}
              onClick={onSkip}
            >
              <SkipForward size={15} aria-hidden="true" />
              <span>{t('Пропустить')}</span>
            </button>
          )}

          {status === 'completed' && onDismissCompleted && (
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              aria-label={t('Скрыть уведомление отдыха')}
              onClick={onDismissCompleted}
            >
              <X size={15} aria-hidden="true" />
              <span>{t('Готово')}</span>
            </button>
          )}

          {onChangeDefaultSeconds && (
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              aria-expanded={settingsOpen}
              aria-label={t('Настроить время отдыха')}
              onClick={() => {
                setCustomInput(String(defaultRestSeconds));
                setSettingsOpen((prev) => !prev);
              }}
            >
              <Settings2 size={15} aria-hidden="true" />
              <span>{t('Настроить')}</span>
            </button>
          )}
        </div>
      </div>

      {(status === 'running' || status === 'paused') && durationSeconds > 0 && (
        <div className="gym-rest-timer-bar" aria-hidden="true">
          <div
            className="gym-rest-timer-bar-fill"
            style={{ width: `${Math.round(progressRatio * 100)}%` }}
          />
        </div>
      )}

      {storageError && (
        <p className="workout-muted" role="status">
          {storageError}
        </p>
      )}

      {settingsOpen && onChangeDefaultSeconds && (
        <div className="gym-rest-settings">
          <div className="gym-rest-presets">
            {REST_DURATION_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`secondary-button compact gym-touch-target ${
                  defaultRestSeconds === preset ? 'is-active-preset' : ''
                }`}
                onClick={() => {
                  onChangeDefaultSeconds(preset);
                  setCustomInput(String(preset));
                  setSettingsOpen(false);
                }}
              >
                {t('{seconds} с', { seconds: formatNumber(preset) })}
              </button>
            ))}
          </div>

          <div className="gym-rest-custom">
            <label className="gym-rest-custom-label">
              <span>{t('Своё время (сек)')}</span>
              <input
                type="number"
                min={MIN_REST_SECONDS}
                max={MAX_REST_SECONDS}
                inputMode="numeric"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
              />
            </label>
            <button
              type="button"
              className="primary-button compact gym-touch-target"
              onClick={applyCustomDuration}
            >
              {t('Сохранить')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
