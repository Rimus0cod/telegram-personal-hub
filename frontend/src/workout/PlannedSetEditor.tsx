import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, Plus, RefreshCw, Search, Trash2, X } from 'lucide-react';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import CustomSelect from '../CustomSelect';
import { listExercises, listTemplates } from './api';
import { localizeExerciseName } from './exerciseI18n';
import { EQUIPMENT_LABELS, MUSCLE_GROUP_LABELS, SET_TYPE_LABELS, labelFor } from './labels';
import { workoutKeys } from './queryKeys';
import type { AddTemplateSetInput, Exercise, SetType, TemplateSummary } from './types';

export interface PlannedExercisePickerProps {
  disabled?: boolean;
  onSelect: (exercise: Exercise, restSeconds: number) => Promise<void>;
  onClose: () => void;
}

export function PlannedExercisePicker({
  disabled = false,
  onSelect,
  onClose,
}: PlannedExercisePickerProps) {
  const { t, language } = useI18n();
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [restSeconds, setRestSeconds] = useState('90');
  const [submittingId, setSubmittingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = globalThis.setTimeout(() => {
      setDebouncedSearch(searchText.trim());
    }, 250);
    return () => globalThis.clearTimeout(timer);
  }, [searchText]);

  const exercisesQuery = useQuery({
    queryKey: workoutKeys.exercises.list({
      search: debouncedSearch || undefined,
      limit: 20,
      offset: 0,
    }),
    queryFn: ({ signal }) =>
      listExercises(
        {
          search: debouncedSearch || undefined,
          limit: 20,
          offset: 0,
        },
        signal,
      ),
  });

  async function handlePick(exercise: Exercise) {
    if (disabled || submittingId !== null) return;
    const parsedRest = Number.parseInt(restSeconds, 10);
    const safeRest = Number.isFinite(parsedRest) && parsedRest >= 0 ? Math.min(parsedRest, 3600) : 90;
    setSubmittingId(exercise.id);
    setError(null);
    try {
      await onSelect(exercise, safeRest);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error && err.name === 'ImportPersistenceError'
          ? err.message
          : friendlyError(err, t),
      );
    } finally {
      setSubmittingId(null);
    }
  }

  const items = exercisesQuery.data?.items ?? [];

  return (
    <section className="workout-card workout-builder-form" aria-label={t('Добавить упражнение')}>
      <div className="workout-card-head">
        <strong>{t('Добавить упражнение')}</strong>
        <button type="button" className="icon" onClick={onClose} aria-label={t('Закрыть')}>
          <X size={16} />
        </button>
      </div>

      <label className="workout-field-label">
        <span>{t('Отдых по умолчанию (сек)')}</span>
        <input
          type="number"
          min={0}
          max={3600}
          value={restSeconds}
          onChange={(e) => setRestSeconds(e.target.value)}
        />
      </label>

      <label className="search">
        <Search size={16} />
        <input
          type="search"
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder={t('Поиск в библиотеке упражнений')}
        />
        {searchText && (
          <button
            type="button"
            className="clear-search"
            onClick={() => setSearchText('')}
            aria-label={t('Очистить поиск')}
          >
            <X size={15} />
          </button>
        )}
      </label>

      {error && (
        <div className="workout-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}

      {exercisesQuery.isLoading && (
        <p className="inline-loading">
          <RefreshCw size={14} className="spin" />
          <span>{t('Загружаем упражнения…')}</span>
        </p>
      )}

      {!exercisesQuery.isLoading && items.length === 0 && (
        <p className="workout-muted">{t('Упражнения не найдены.')}</p>
      )}

      {items.length > 0 && (
        <div className="gym-exercise-picker-list">
          {items.map((exercise) => {
            const muscles = exercise.muscle_groups.primary
              .map((key) => labelFor(MUSCLE_GROUP_LABELS, key, t))
              .join(', ');
            const equip = exercise.equipment
              ? labelFor(EQUIPMENT_LABELS, exercise.equipment, t)
              : null;
            return (
              <button
                key={exercise.id}
                type="button"
                className="gym-exercise-picker-item"
                disabled={disabled || submittingId !== null}
                onClick={() => void handlePick(exercise)}
              >
                <span className="gym-exercise-picker-main">
                  <strong>{localizeExerciseName(exercise.name, language, exercise.is_system)}</strong>
                  <small>
                    {[muscles, equip].filter(Boolean).join(' · ') || t('Упражнение')}
                  </small>
                </span>
                {submittingId === exercise.id ? (
                  <RefreshCw size={15} className="spin" />
                ) : (
                  <Plus size={16} />
                )}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export interface AddPlannedSetFormProps {
  disabled?: boolean;
  onAdd: (input: AddTemplateSetInput) => Promise<void>;
}

const SET_TYPES: readonly SetType[] = ['working', 'warmup', 'drop', 'failure'];

export function AddPlannedSetForm({ disabled = false, onAdd }: AddPlannedSetFormProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [setType, setSetType] = useState<SetType>('working');
  const [repsMin, setRepsMin] = useState('8');
  const [repsMax, setRepsMax] = useState('12');
  const [weight, setWeight] = useState('');
  const [rir, setRir] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (disabled || submitting) return;
    const min = Number.parseInt(repsMin, 10);
    const max = Number.parseInt(repsMax || repsMin, 10);
    if (!Number.isFinite(min) || min < 1 || !Number.isFinite(max) || max < min) {
      setError(t('Укажите корректный диапазон повторений.'));
      return;
    }
    const parsedWeight = weight.trim() === '' ? null : Number.parseFloat(weight);
    if (parsedWeight !== null && (!Number.isFinite(parsedWeight) || parsedWeight < 0)) {
      setError(t('Укажите корректный вес.'));
      return;
    }
    const parsedRir = rir.trim() === '' ? null : Number.parseInt(rir, 10);
    if (parsedRir !== null && (!Number.isFinite(parsedRir) || parsedRir < 0 || parsedRir > 10)) {
      setError(t('RIR должен быть от 0 до 10.'));
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onAdd({
        set_type: setType,
        target_reps_min: min,
        target_reps_max: max,
        target_weight: parsedWeight,
        target_rir: parsedRir,
      });
      setOpen(false);
    } catch (err) {
      setError(
        err instanceof Error && err.name === 'ImportPersistenceError'
          ? err.message
          : friendlyError(err, t),
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="secondary-button compact"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Plus size={14} />
        <span>{t('Добавить подход')}</span>
      </button>
    );
  }

  return (
    <form className="workout-set-builder" onSubmit={handleSubmit}>
      <div className="workout-builder-row">
        <CustomSelect
          value={setType}
          options={SET_TYPES.map((type) => ({
            value: type,
            label: labelFor(SET_TYPE_LABELS, type, t),
          }))}
          onChange={(val) => setSetType(val as SetType)}
          ariaLabel={t('Тип подхода')}
        />
        <input
          type="number"
          min={1}
          max={100}
          value={repsMin}
          onChange={(e) => setRepsMin(e.target.value)}
          placeholder={t('От повт.')}
          aria-label={t('Минимум повторений')}
        />
        <input
          type="number"
          min={1}
          max={100}
          value={repsMax}
          onChange={(e) => setRepsMax(e.target.value)}
          placeholder={t('До повт.')}
          aria-label={t('Максимум повторений')}
        />
      </div>
      <div className="workout-builder-row">
        <input
          type="number"
          min={0}
          max={1000}
          step="0.5"
          value={weight}
          onChange={(e) => setWeight(e.target.value)}
          placeholder={t('Вес, кг (опц.)')}
          aria-label={t('Плановый вес')}
        />
        <input
          type="number"
          min={0}
          max={10}
          value={rir}
          onChange={(e) => setRir(e.target.value)}
          placeholder={t('RIR (опц.)')}
          aria-label={t('Плановый RIR')}
        />
      </div>
      {error && (
        <div className="workout-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}
      <div className="workout-card-actions">
        <button
          type="button"
          className="secondary-button compact"
          onClick={() => setOpen(false)}
          disabled={submitting}
        >
          {t('Отмена')}
        </button>
        <button type="submit" className="primary-button compact" disabled={submitting}>
          {submitting ? t('Сохраняем…') : t('Добавить')}
        </button>
      </div>
    </form>
  );
}

export function DeleteIconButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="icon danger-icon"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Trash2 size={14} />
    </button>
  );
}

export function TemplateImportPicker({
  disabled = false,
  onImport,
  onClose,
}: {
  disabled?: boolean;
  onImport: (template: TemplateSummary) => Promise<void>;
  onClose: () => void;
}) {
  const { t, formatNumber } = useI18n();
  const [importingId, setImportingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const templatesQuery = useQuery({
    queryKey: workoutKeys.templates.list({ limit: 50, offset: 0 }),
    queryFn: ({ signal }) => listTemplates({ limit: 50, offset: 0 }, signal),
  });

  async function handleSelect(template: TemplateSummary) {
    if (disabled || importingId !== null) return;
    setImportingId(template.id);
    setError(null);
    try {
      await onImport(template);
      onClose();
    } catch (err) {
      setError(
        err instanceof Error && err.name === 'ImportPersistenceError'
          ? err.message
          : friendlyError(err, t),
      );
    } finally {
      setImportingId(null);
    }
  }

  const items = templatesQuery.data?.items ?? [];

  return (
    <section
      className="workout-card workout-builder-form"
      aria-label={t('Импорт из шаблона')}
    >
      <div className="workout-card-head">
        <strong>{t('Импорт из шаблона')}</strong>
        <button
          type="button"
          className="icon"
          onClick={onClose}
          disabled={importingId !== null}
          aria-label={t('Закрыть')}
        >
          <X size={16} />
        </button>
      </div>

      <p className="workout-muted">
        {t('Упражнения и плановые подходы выбранного шаблона будут добавлены в этот день.')}
      </p>

      {error && (
        <div className="workout-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}

      {templatesQuery.isLoading && (
        <p className="inline-loading">
          <RefreshCw size={14} className="spin" />
          <span>{t('Загружаем шаблоны…')}</span>
        </p>
      )}

      {templatesQuery.isError && (
        <div className="workout-error-banner" role="alert">
          <span>{friendlyError(templatesQuery.error, t)}</span>
        </div>
      )}

      {!templatesQuery.isLoading && items.length === 0 && (
        <p className="workout-muted">
          {t('Шаблонов пока нет. Сначала создайте шаблон на вкладке «Шаблоны».')}
        </p>
      )}

      {items.length > 0 && (
        <div className="gym-exercise-picker-list">
          {items.map((template) => (
            <button
              key={template.id}
              type="button"
              className="gym-exercise-picker-item"
              disabled={disabled || importingId !== null}
              onClick={() => void handleSelect(template)}
            >
              <span className="gym-exercise-picker-main">
                <strong>{template.name}</strong>
                <small>
                  {t('Упражнений: {exercises} · Подходов: {sets}', {
                    exercises: formatNumber(template.exercise_count),
                    sets: formatNumber(template.planned_sets),
                  })}
                </small>
              </span>
              {importingId === template.id ? (
                <RefreshCw size={15} className="spin" />
              ) : (
                <Download size={16} />
              )}
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
