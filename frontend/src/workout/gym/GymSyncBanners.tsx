import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useI18n } from '../../i18n-provider';
import type { SetConflictRecord, SetValidationBlockedRecord } from './autosaveQueue';
import type { ConflictResolution, RetryMetadataHealth } from './gymSessionStore';
import type { GymSyncStatus } from './useGymSessionController';

export interface GymSyncBannersProps {
  retryMetadataHealth: RetryMetadataHealth;
  unrecoverableAcknowledged: boolean;
  isPersisted: boolean;
  persistenceError: string | null;
  isRateLimited: boolean;
  pausedUntilMs: number | null;
  conflicts: SetConflictRecord[];
  validationBlocked: SetValidationBlockedRecord[];
  syncStatus: GymSyncStatus;
  pendingCount: number;
  controlErrorMessage: string | null;
  isBackBlocked: boolean;
  onAcknowledgeUnrecoverable: () => boolean;
  onRecoverRetryPersistence: () => Promise<boolean>;
  onResolveConflict: (setId: number, resolution: ConflictResolution) => void;
  onRetryValidationBlocked: (setId: number) => void;
  onRetryAll: () => void;
  onRetryClose: () => void;
}

export default function GymSyncBanners({
  retryMetadataHealth,
  unrecoverableAcknowledged,
  isPersisted,
  persistenceError,
  isRateLimited,
  pausedUntilMs,
  conflicts,
  validationBlocked,
  syncStatus,
  pendingCount,
  controlErrorMessage,
  isBackBlocked,
  onAcknowledgeUnrecoverable,
  onRecoverRetryPersistence,
  onResolveConflict,
  onRetryValidationBlocked,
  onRetryAll,
  onRetryClose,
}: GymSyncBannersProps) {
  const { t, formatNumber } = useI18n();
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() =>
    pausedUntilMs !== null ? Math.max(0, Math.ceil((pausedUntilMs - Date.now()) / 1000)) : 0,
  );

  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useEffect(() => {
    if (!isRateLimited || pausedUntilMs === null) {
      setRemainingSeconds(0);
      return;
    }
    const update = () => {
      setRemainingSeconds(Math.max(0, Math.ceil((pausedUntilMs - Date.now()) / 1000)));
    };
    update();
    const id = window.setInterval(update, 1000);
    return () => {
      window.clearInterval(id);
    };
  }, [isRateLimited, pausedUntilMs]);

  return (
    <div className="gym-banners">
      {!isOnline && (
        <div className="workout-info-banner" role="status">
          <p>
            {!isPersisted
              ? t(
                  'Нет подключения к интернету. Локальное хранилище недоступно — не закрывайте приложение до восстановления связи.',
                )
              : retryMetadataHealth !== 'healthy' || isRateLimited
                ? t(
                    'Нет подключения к интернету. Изменения сохраняются на устройстве, но автоматическая синхронизация приостановлена.',
                  )
                : t(
                    'Нет подключения к интернету. Изменения сохраняются на устройстве и синхронизируются автоматически.',
                  )}
          </p>
        </div>
      )}

      {retryMetadataHealth === 'retry_metadata_unrecoverable' && (
        <div className="workout-error-box" role="alert">
          <p>
            {t(
              'Срок серверного ограничения Retry-After неизвестен. Автоматическая синхронизация приостановлена. Локальные изменения не будут отправлены до безопасного восстановления.',
            )}
          </p>
          {!unrecoverableAcknowledged ? (
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              onClick={() => onAcknowledgeUnrecoverable()}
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

      {retryMetadataHealth === 'transient_io_failed' && persistenceError !== null && (
        <div className="workout-error-box" role="alert">
          <p>{persistenceError}</p>
          <button
            type="button"
            className="secondary-button compact gym-touch-target"
            onClick={() => void onRecoverRetryPersistence()}
          >
            <RefreshCw size={14} />
            <span>{t('Повторить проверку')}</span>
          </button>
        </div>
      )}

      {!isPersisted && (
        <div className="workout-error-box" role="alert">
          <p>
            {persistenceError ??
              t(
                'Не удалось сохранить локальные изменения на устройстве. Не закрывайте приложение, чтобы не потерять данные.',
              )}
          </p>
        </div>
      )}

      {isRateLimited && pausedUntilMs !== null && (
        <div className="workout-info-banner" role="status">
          <p>
            {t('Пауза синхронизации из-за лимита запросов (осталось {seconds} с).', {
              seconds: formatNumber(remainingSeconds),
            })}
          </p>
        </div>
      )}

      {conflicts.map((conflict) => (
        <div key={conflict.setId} className="workout-error-box" role="alert">
          <p>
            {conflict.reason === 'missing_on_server'
              ? t('Подход #{id} больше не существует на сервере.', {
                  id: formatNumber(conflict.setId),
                })
              : t('Конфликт данных для подхода #{id}. Выберите, какую версию сохранить.', {
                  id: formatNumber(conflict.setId),
                })}
          </p>
          <div className="gym-banner-actions">
            {conflict.reason !== 'missing_on_server' && (
              <button
                type="button"
                className="secondary-button compact gym-touch-target"
                onClick={() => onResolveConflict(conflict.setId, 'keep_local')}
              >
                <span>{t('Оставить моё')}</span>
              </button>
            )}
            {conflict.currentServerSet && (
              <button
                type="button"
                className="secondary-button compact gym-touch-target"
                onClick={() => onResolveConflict(conflict.setId, 'accept_server')}
              >
                <span>{t('Принять серверное')}</span>
              </button>
            )}
            {conflict.reason === 'missing_on_server' && (
              <button
                type="button"
                className="secondary-button compact gym-touch-target"
                onClick={() => onResolveConflict(conflict.setId, 'discard_missing')}
              >
                <span>{t('Убрать удалённый')}</span>
              </button>
            )}
          </div>
        </div>
      ))}

      {validationBlocked.map((item) => (
        <div key={item.setId} className="workout-error-box" role="alert">
          <p>
            {item.errorMessage ||
              t('Ошибка проверки подхода #{id}.', { id: formatNumber(item.setId) })}
          </p>
          <button
            type="button"
            className="secondary-button compact gym-touch-target"
            onClick={() => onRetryValidationBlocked(item.setId)}
          >
            <RefreshCw size={14} />
            <span>{t('Повторить отправку')}</span>
          </button>
        </div>
      ))}

      {pendingCount > 0 &&
        (syncStatus === 'offline_queued' || syncStatus === 'error') &&
        !isRateLimited &&
        retryMetadataHealth === 'healthy' && (
          <div className="workout-info-banner gym-banner-row" role="status">
            <p>
              {t('Ожидают синхронизации: {count}.', { count: formatNumber(pendingCount) })}
            </p>
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              onClick={onRetryAll}
            >
              <RefreshCw size={14} />
              <span>{t('Синхронизировать')}</span>
            </button>
          </div>
        )}

      {controlErrorMessage && (
        <div className="workout-error-box" role="alert">
          <p>{controlErrorMessage}</p>
          <button
            type="button"
            className="secondary-button compact gym-touch-target"
            disabled={isBackBlocked}
            onClick={onRetryClose}
          >
            <RefreshCw size={14} />
            <span>{t('Повторить')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
