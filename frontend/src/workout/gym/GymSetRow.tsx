import { memo, useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronUp, RefreshCw, Trash2, Pencil, Copy } from 'lucide-react';
import { useI18n } from '../../i18n-provider';
import {
  formatRepRange,
  formatReps,
  formatRestSeconds,
  formatRir,
  formatRpe,
  formatWeight,
} from '../format';
import { SET_TYPE_LABELS, labelFor } from '../labels';
import type { SessionSet } from '../types';
import {
  parseDecimalInput,
  parseIntInput,
  type SetActualFields,
  type SetConflictRecord,
  type SetValidationBlockedRecord,
} from './autosaveQueue';
import type { DeleteSetState, GymSyncStatus } from './useGymSessionController';

function requiresDeleteConfirmation(setItem: SessionSet): boolean {
  return (
    setItem.completed ||
    setItem.actual_reps !== null ||
    setItem.actual_weight !== null ||
    setItem.actual_rir !== null ||
    setItem.actual_rpe !== null ||
    (setItem.notes !== null && setItem.notes.trim() !== '')
  );
}

type SetInputField = 'weight' | 'reps' | 'rir' | 'rpe';

function formatEditableNumber(value: number | null): string {
  return value === null ? '' : String(value);
}

type Result = Pick<SessionSet, 'actual_reps'|'actual_weight'>;

export interface GymSetRowProps {
  previousSet?: Result;
  previousWorkout?: Result;
  setItem: SessionSet;
  syncStatus: GymSyncStatus;
  isClosing: boolean;
  isRateLimited?: boolean;
  isSetInFlight?: boolean;
  setError?: string;
  conflict?: SetConflictRecord;
  validationBlocked?: SetValidationBlockedRecord;
  deleteState?: DeleteSetState;
  onUpdateFields: (setId: number, patch: Partial<SetActualFields>) => void;
  onFlushSet: (setId: number) => Promise<void>;
  onToggleCompleted: (setId: number, targetCompleted: boolean) => boolean;
  onRetryValidationBlocked: (setId: number) => void;
  onDeleteSet?: (setId: number) => void;
  onReconcileDeleteSet?: (setId: number) => void;
  onDismissDeleteSetError?: (setId: number) => void;
}

const GymSetRow = memo(function GymSetRow({
  setItem,
  previousSet,
  previousWorkout,
  syncStatus,
  isClosing,
  isRateLimited = false,
  isSetInFlight = false,
  setError,
  conflict,
  validationBlocked,
  deleteState,
  onUpdateFields,
  onFlushSet,
  onToggleCompleted,
  onRetryValidationBlocked,
  onDeleteSet,
  onReconcileDeleteSet,
  onDismissDeleteSetError,
}: GymSetRowProps) {
  const { t, formatNumber } = useI18n();

  const [editing,setEditing] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);

  const [focusedField, setFocusedField] = useState<SetInputField | null>(null);
  const [weightRaw, setWeightRaw] = useState<string>(() =>
    formatEditableNumber(setItem.actual_weight),
  );
  const [repsRaw, setRepsRaw] = useState<string>(() =>
    formatEditableNumber(setItem.actual_reps),
  );
  const [rirRaw, setRirRaw] = useState<string>(() =>
    formatEditableNumber(setItem.actual_rir),
  );
  const [rpeRaw, setRpeRaw] = useState<string>(() =>
    formatEditableNumber(setItem.actual_rpe),
  );
  const [localError, setLocalError] = useState<string | null>(null);
  const [showExtraMetrics, setShowExtraMetrics] = useState<boolean>(
    () =>
      setItem.target_rir !== null ||
      setItem.target_rpe !== null ||
      setItem.actual_rir !== null ||
      setItem.actual_rpe !== null,
  );

  // Sync from effectiveSession whenever the corresponding field is not actively focused.
  useEffect(() => {
    if (focusedField !== 'weight') {
      setWeightRaw(formatEditableNumber(setItem.actual_weight));
    }
    if (focusedField !== 'reps') {
      setRepsRaw(formatEditableNumber(setItem.actual_reps));
    }
    if (focusedField !== 'rir') {
      setRirRaw(formatEditableNumber(setItem.actual_rir));
    }
    if (focusedField !== 'rpe') {
      setRpeRaw(formatEditableNumber(setItem.actual_rpe));
    }
  }, [
    focusedField,
    setItem.actual_weight,
    setItem.actual_reps,
    setItem.actual_rir,
    setItem.actual_rpe,
  ]);

  const hasTarget =
    setItem.target_reps_min !== null ||
    setItem.target_reps_max !== null ||
    setItem.target_weight !== null ||
    setItem.target_rir !== null ||
    setItem.target_rpe !== null ||
    setItem.rest_seconds !== null;

  const targetRir = formatRir(setItem.target_rir, formatNumber);
  const targetRpe = formatRpe(setItem.target_rpe, formatNumber);
  const actualRir = formatRir(setItem.actual_rir, formatNumber);
  const actualRpe = formatRpe(setItem.actual_rpe, formatNumber);

  const hasActualSummary =
    setItem.completed ||
    setItem.actual_reps !== null ||
    setItem.actual_weight !== null ||
    setItem.actual_rir !== null ||
    setItem.actual_rpe !== null;

  const isDeleting = deleteState?.status === 'deleting';
  const isAmbiguousDelete = deleteState?.status === 'ambiguous_unresolved';
  const isRowLocked = isClosing || isDeleting || isAmbiguousDelete;
  const deleteDisabled =
    !onDeleteSet ||
    isRowLocked ||
    isRateLimited ||
    isSetInFlight ||
    Boolean(conflict) ||
    Boolean(validationBlocked);

  useEffect(() => {
    if (isRowLocked) {
      setConfirmDeleteOpen(false);
    }
  }, [isRowLocked, setItem.id]);

  let stateBadgeLabel: string | null = null;
  let stateBadgeTone: 'ok' | 'busy' | 'warn' | 'err' = 'ok';
  if (isDeleting) {
    stateBadgeLabel = t('Удаление…');
    stateBadgeTone = 'busy';
  } else if (isAmbiguousDelete) {
    stateBadgeLabel = t('Проверка удаления');
    stateBadgeTone = 'warn';
  } else if (conflict) {
    stateBadgeLabel = t('Конфликт');
    stateBadgeTone = 'err';
  } else if (validationBlocked) {
    stateBadgeLabel = t('Заблокировано');
    stateBadgeTone = 'err';
  } else if (setError || deleteState?.status === 'error') {
    stateBadgeLabel = t('Ошибка');
    stateBadgeTone = 'err';
  } else if (syncStatus === 'saving') {
    stateBadgeLabel = t('Синхронизируется…');
    stateBadgeTone = 'busy';
  } else if (syncStatus === 'offline_queued') {
    stateBadgeLabel = t('В очереди');
    stateBadgeTone = 'warn';
  } else if (setItem.completed) {
    stateBadgeLabel = t('Выполнен');
    stateBadgeTone = 'ok';
  }

  function handleFieldChange(
    raw: string,
    setRaw: (val: string) => void,
    parser: (val: string) => number | null | undefined,
    patchKey: keyof SetActualFields,
    rangeHint: string,
  ) {
    setRaw(raw);
    const parsed = parser(raw);
    if (parsed === undefined) {
      setLocalError(rangeHint);
      return;
    }
    setLocalError(null);
    onUpdateFields(setItem.id, { [patchKey]: parsed });
  }

  function handleFieldBlur(
    field: SetInputField,
    raw: string,
    setRaw: (val: string) => void,
    parser: (val: string) => number | null | undefined,
    serverValue: number | null,
  ) {
    setFocusedField((current) => (current === field ? null : current));
    const parsed = parser(raw);
    if (parsed === undefined) {
      setRaw(formatEditableNumber(serverValue));
      setLocalError(null);
      return;
    }
    setRaw(formatEditableNumber(parsed));
    setLocalError(null);
    if (!isClosing) {
      void onFlushSet(setItem.id);
    }
  }

  const actionsLocked = isRowLocked || Boolean(conflict || validationBlocked) || confirmDeleteOpen;
  const number = formatNumber(setItem.set_number);
  function fill(source: Result | undefined, label: string) {
    if (!source || setItem.completed) return null;
    const patch: Partial<Result> = {};
    if (setItem.actual_weight === null && source.actual_weight !== null) patch.actual_weight = source.actual_weight;
    if (setItem.actual_reps === null && source.actual_reps !== null) patch.actual_reps = source.actual_reps;
    if (!Object.keys(patch).length) return null;
    return <button type="button" disabled={actionsLocked} className="secondary-button compact"
      aria-label={label+' · #'+number} onClick={()=>onUpdateFields(setItem.id,patch)}>
      <Copy size={14}/>{label}
    </button>;
  }
  const displayedError =
    deleteState?.errorMessage ?? validationBlocked?.errorMessage ?? setError ?? localError;

  return (
    <div
      className={`gym-set-row ${setItem.completed ? 'is-completed' : ''} ${
        conflict || validationBlocked || setError || deleteState?.status === 'error' || isAmbiguousDelete
          ? 'has-error'
          : ''
      }`}
    >
      <div className="gym-set-row-top">
        <div className="gym-set-row-title">
          <span className="workout-set-num">#{formatNumber(setItem.set_number)}</span>
          <span className="workout-badge">
            {labelFor(SET_TYPE_LABELS, setItem.set_type, t)}
          </span>
          {stateBadgeLabel && (
            <span className={`gym-sync-pill tone-${stateBadgeTone}`}>
              {stateBadgeLabel}
            </span>
          )}
        </div>

        <div className="gym-set-row-actions">
          {onDeleteSet && (
            <button
              type="button"
              className="secondary-button compact gym-set-delete-btn"
              aria-label={t('Удалить подход #{num}', { num: formatNumber(setItem.set_number) })}
              disabled={deleteDisabled}
              onClick={() => {
                if (requiresDeleteConfirmation(setItem)) {
                  setConfirmDeleteOpen(true);
                } else {
                  onDeleteSet(setItem.id);
                }
              }}
            >
              <Trash2 size={16} />
            </button>
          )}
          <button
            type="button"
            className={`gym-set-complete-btn ${setItem.completed ? 'is-completed' : ''}`}
            aria-pressed={setItem.completed}
            aria-label={
              setItem.completed
                ? t('Отменить выполнение подхода #{num}', { num: formatNumber(setItem.set_number) })
                : t('Отметить подход #{num} выполненным', { num: formatNumber(setItem.set_number) })
            }
            disabled={isRowLocked}
            onClick={() => onToggleCompleted(setItem.id, !setItem.completed)}
          >
            <Check size={18} />
          </button>
        </div>
      </div>

      {confirmDeleteOpen && onDeleteSet && (
        <div className="gym-set-delete-confirm" role="region" aria-label={t('Подтверждение удаления подхода')}>
          <span>
            {setItem.completed
              ? t('Удалить выполненный подход?')
              : t('Удалить подход с введёнными данными?')}
          </span>
          <div className="gym-set-delete-confirm-actions">
            <button
              type="button"
              className="workout-danger-button compact gym-touch-target"
              disabled={deleteDisabled}
              onClick={() => {
                setConfirmDeleteOpen(false);
                onDeleteSet(setItem.id);
              }}
            >
              {t('Удалить')}
            </button>
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              onClick={() => setConfirmDeleteOpen(false)}
            >
              {t('Отмена')}
            </button>
          </div>
        </div>
      )}

      <div className="gym-set-plan">
        <small>{t('План')}:</small>{' '}
        <span>
          {hasTarget ? (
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

      {hasActualSummary && (
        <div className="gym-set-actual-summary">
          <small>{t('Факт')}:</small>{' '}
          <span>
            {formatReps(setItem.actual_reps, formatNumber)}
            {' × '}
            {formatWeight(setItem.actual_weight, formatNumber, t)}
            {actualRir ? ` · ${actualRir}` : ''}
            {actualRpe ? ` · ${actualRpe}` : ''}
          </span>
        </div>
      )}

      <div className="gym-set-inputs">
        <label className="gym-set-field">
          <span>{t('Вес (кг)')}</span>
          <input
            type="text"
            inputMode="decimal"
            aria-label={t('Фактический вес, подход #{num}', {
              num: formatNumber(setItem.set_number),
            })}
            placeholder="—"
            value={weightRaw}
            disabled={isRowLocked}
            onFocus={() => setFocusedField('weight')}
            onChange={(e) =>
              handleFieldChange(
                e.target.value,
                setWeightRaw,
                (v) => parseDecimalInput(v, 0, 1000),
                'actual_weight',
                t('Вес: от 0 до 1000 кг.'),
              )
            }
            onBlur={(e) =>
              handleFieldBlur(
                'weight',
                e.target.value,
                setWeightRaw,
                (v) => parseDecimalInput(v, 0, 1000),
                setItem.actual_weight,
              )
            }
          />
        </label>

        <label className="gym-set-field">
          <span>{t('Повторы')}</span>
          <input
            type="text"
            inputMode="numeric"
            aria-label={t('Фактические повторения, подход #{num}', {
              num: formatNumber(setItem.set_number),
            })}
            placeholder="—"
            value={repsRaw}
            disabled={isRowLocked}
            onFocus={() => setFocusedField('reps')}
            onChange={(e) =>
              handleFieldChange(
                e.target.value,
                setRepsRaw,
                (v) => parseIntInput(v, 0, 100),
                'actual_reps',
                t('Повторения: целое число от 0 до 100.'),
              )
            }
            onBlur={(e) =>
              handleFieldBlur(
                'reps',
                e.target.value,
                setRepsRaw,
                (v) => parseIntInput(v, 0, 100),
                setItem.actual_reps,
              )
            }
          />
        </label>
      </div>

      <div className="gym-set-extra-toggle-row gym-tools">
        {fill(previousSet,t('Как в прошлом подходе'))}
        {fill(previousWorkout,t('Как в прошлый раз'))}
        {fill({actual_weight:setItem.target_weight,actual_reps:setItem.target_reps_min??setItem.target_reps_max},t('По плану'))}
        <button type="button" className="secondary-button compact" aria-expanded={editing}
          aria-label={t('Правка подхода #{num}',{num:number})} onClick={()=>setEditing(v=>!v)}>
          <Pencil size={15}/>{t('Правка')}
        </button>
        <button
          type="button"
          className="secondary-button compact gym-touch-target"
          aria-expanded={showExtraMetrics}
          onClick={() => setShowExtraMetrics((prev) => !prev)}
        >
          <span>RIR / RPE</span>
          {showExtraMetrics ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
      </div>

      {showExtraMetrics && (
        <div className="gym-set-inputs">
          <label className="gym-set-field">
            <span>RIR</span>
            <input
              type="text"
              inputMode="numeric"
              aria-label={t('Фактический RIR, подход #{num}', {
                num: formatNumber(setItem.set_number),
              })}
              placeholder="—"
              value={rirRaw}
              disabled={isRowLocked}
              onFocus={() => setFocusedField('rir')}
              onChange={(e) =>
                handleFieldChange(
                  e.target.value,
                  setRirRaw,
                  (v) => parseIntInput(v, 0, 10),
                  'actual_rir',
                  t('RIR: целое число от 0 до 10.'),
                )
              }
              onBlur={(e) =>
                handleFieldBlur(
                  'rir',
                  e.target.value,
                  setRirRaw,
                  (v) => parseIntInput(v, 0, 10),
                  setItem.actual_rir,
                )
              }
            />
          </label>

          <label className="gym-set-field">
            <span>RPE</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label={t('Фактический RPE, подход #{num}', {
                num: formatNumber(setItem.set_number),
              })}
              placeholder="—"
              value={rpeRaw}
              disabled={isRowLocked}
              onFocus={() => setFocusedField('rpe')}
              onChange={(e) =>
                handleFieldChange(
                  e.target.value,
                  setRpeRaw,
                  (v) => parseDecimalInput(v, 1, 10),
                  'actual_rpe',
                  t('RPE: число от 1 до 10.'),
                )
              }
              onBlur={(e) =>
                handleFieldBlur(
                  'rpe',
                  e.target.value,
                  setRpeRaw,
                  (v) => parseDecimalInput(v, 1, 10),
                  setItem.actual_rpe,
                )
              }
            />
          </label>
        </div>
      )}

      {editing && <div className="gym-adjust">
        <div>
          {([-2.5,2.5,-1,1] as const).map(delta=>{
            const weight=Math.abs(delta)>1;
            const current=weight?setItem.actual_weight:setItem.actual_reps;
            const next=Number(((current??0)+delta).toFixed(3));
            const label=(delta>0?'+':'')+formatNumber(delta)+' '+(weight?t('кг'):t('повт.'));
            return <button type="button" key={delta} className="secondary-button compact"
              aria-label={label+' · #'+number}
              disabled={actionsLocked||next<0||next>(weight?1000:100)}
              onClick={()=>onUpdateFields(setItem.id,weight?{actual_weight:next}:{actual_reps:next})}>
              {label}
            </button>
          })}
        </div>
        <textarea disabled={actionsLocked} rows={2} maxLength={4000}
          aria-label={t('Заметка к подходу #{num}',{num:number})}
          placeholder={t('Заметка к подходу')} value={setItem.notes??''}
          onChange={e=>onUpdateFields(setItem.id,{notes:e.target.value||null})}
          onBlur={()=>{if(!actionsLocked)void onFlushSet(setItem.id)}}/>
      </div>}
      {!editing && setItem.notes && <p className="workout-muted">{setItem.notes}</p>}

      {displayedError && (
        <div className="gym-set-error" role="alert">
          <span>{displayedError}</span>
          {validationBlocked && (
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              onClick={() => onRetryValidationBlocked(setItem.id)}
            >
              <RefreshCw size={13} />
              <span>{t('Повторить отправку')}</span>
            </button>
          )}
          {isAmbiguousDelete && onReconcileDeleteSet && (
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              disabled={isClosing}
              onClick={() => onReconcileDeleteSet(setItem.id)}
            >
              <RefreshCw size={13} />
              <span>{t('Проверить')}</span>
            </button>
          )}
          {deleteState?.status === 'error' && onDismissDeleteSetError && (
            <button
              type="button"
              className="secondary-button compact gym-touch-target"
              onClick={() => onDismissDeleteSetError(setItem.id)}
            >
              <span>{t('Скрыть')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
});

export default GymSetRow;
