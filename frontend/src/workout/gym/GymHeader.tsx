import { ArrowLeft, CheckCircle2, Clock, Dumbbell } from 'lucide-react';
import { useI18n } from '../../i18n-provider';
import { SESSION_STATUS_LABELS, labelFor } from '../labels';
import type { SessionDetail } from '../types';
import { formatElapsedDuration, useElapsedSeconds } from './useElapsedSeconds';
import type { RetryMetadataHealth } from './gymSessionStore';
import type { GymSyncStatus } from './useGymSessionController';

export interface GymHeaderProps {
  session: SessionDetail;
  syncStatus: GymSyncStatus;
  pendingCount: number;
  conflictCount: number;
  validationBlockedCount: number;
  isPersisted: boolean;
  retryMetadataHealth: RetryMetadataHealth;
  persistenceError: string | null;
  isRateLimited: boolean;
  isBackBlocked: boolean;
  onBack: () => void;
  onRequestFinish: (triggerElement: HTMLButtonElement) => void;
}

export default function GymHeader({
  session,
  syncStatus,
  pendingCount,
  conflictCount,
  validationBlockedCount,
  isPersisted,
  retryMetadataHealth,
  persistenceError,
  isRateLimited,
  isBackBlocked,
  onBack,
  onRequestFinish,
}: GymHeaderProps) {
  const { t, formatNumber } = useI18n();
  const elapsedSeconds = useElapsedSeconds(session.started_at, session.status === 'in_progress');
  const formattedElapsed = formatElapsedDuration(elapsedSeconds);

  const hasConfirmedRetryIoFailure =
    retryMetadataHealth === 'retry_metadata_unrecoverable' ||
    (retryMetadataHealth === 'transient_io_failed' && persistenceError !== null);

  let syncLabel: string;
  let syncTone: 'ok' | 'busy' | 'warn' | 'err';
  if (hasConfirmedRetryIoFailure) {
    syncLabel = t('Ошибка синхронизации');
    syncTone = 'err';
  } else if (syncStatus === 'conflict' || conflictCount > 0) {
    syncLabel = t('Конфликт ({count})', { count: formatNumber(conflictCount) });
    syncTone = 'err';
  } else if (syncStatus === 'error' || validationBlockedCount > 0) {
    syncLabel = t('Ошибка синхронизации');
    syncTone = 'err';
  } else if (!isPersisted) {
    syncLabel = t('Не сохранено локально');
    syncTone = 'err';
  } else if (syncStatus === 'saving') {
    syncLabel = t('Сохраняется…');
    syncTone = 'busy';
  } else if (syncStatus === 'offline_queued') {
    syncLabel = isRateLimited
      ? t('Пауза (лимит)')
      : t('В очереди ({count})', { count: formatNumber(pendingCount) });
    syncTone = 'warn';
  } else {
    syncLabel = t('Сохранено');
    syncTone = 'ok';
  }

  return (
    <header className="gym-header">
      <div className="gym-header-top">
        <button
          type="button"
          className="workout-back-button"
          onClick={onBack}
          disabled={isBackBlocked}
        >
          <ArrowLeft size={17} />
          <span>{t('К обзору')}</span>
        </button>

        <div className="gym-header-right">
          <span className="workout-badge accent">
            {labelFor(SESSION_STATUS_LABELS, session.status, t)}
          </span>
          <button
            type="button"
            className="primary-button gym-header-finish"
            disabled={isBackBlocked}
            onClick={(event) => onRequestFinish(event.currentTarget)}
          >
            <CheckCircle2 size={15} />
            <span>{t('Завершить')}</span>
          </button>
        </div>
      </div>

      <div className="gym-header-main">
        <div className="gym-header-title-row">
          <Dumbbell size={18} />
          <h1>{session.name}</h1>
        </div>

        <div className="gym-header-meta-row">
          <span className="gym-meta-chip" aria-label={t('Время тренировки')}>
            <Clock size={13} />
            <span>{formattedElapsed}</span>
          </span>

          <span className="gym-meta-chip" aria-label={t('Прогресс подходов')}>
            <span>
              {t('{done} / {total} подх.', {
                done: formatNumber(session.completed_sets),
                total: formatNumber(session.working_sets),
              })}
            </span>
          </span>

          <span className={`gym-sync-pill tone-${syncTone}`} role="status" aria-live="polite">
            {syncLabel}
          </span>
        </div>
      </div>
    </header>
  );
}
