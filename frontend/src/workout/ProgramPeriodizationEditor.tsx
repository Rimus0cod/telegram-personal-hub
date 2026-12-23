import { useEffect, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Copy, Plus, X } from 'lucide-react';
import { friendlyError } from '../i18n';
import { useI18n } from '../i18n-provider';
import CustomSelect from '../CustomSelect';
import { listTemplates } from './api';
import { DAY_OF_WEEK_LABELS, WEEK_TYPE_LABELS, labelFor } from './labels';
import { workoutKeys } from './queryKeys';
import type {
  CreateProgramInput,
  CreateTemplateInput,
  CreateWeekInput,
  ProgramSummary,
  SaveScheduleEntryInput,
  TemplateSummary,
  ProgramWeek,
  WeekType,
} from './types';

const WEEK_TYPE_OPTIONS: readonly WeekType[] = [
  'normal',
  'volume',
  'intensity',
  'deload',
  'recovery',
  'custom',
];

const DAYS_OF_WEEK = [1, 2, 3, 4, 5, 6, 7] as const;

export function ProgramForm({
  initial,
  submitting,
  error,
  onSubmit,
  onCancel,
}: {
  initial?: ProgramSummary | null;
  submitting: boolean;
  error: string | null;
  onSubmit: (input: CreateProgramInput) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [goal, setGoal] = useState(initial?.goal ?? '');
  const [durationWeeks, setDurationWeeks] = useState(String(initial?.duration_weeks ?? 4));
  const [startDate, setStartDate] = useState(initial?.start_date ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    const weeks = Number.parseInt(durationWeeks, 10);
    onSubmit({
      name: trimmed,
      goal: goal.trim() || null,
      duration_weeks: Number.isFinite(weeks) && weeks >= 1 ? Math.min(weeks, 104) : 4,
      start_date: startDate || null,
      description: description.trim() || null,
    });
  }

  return (
    <form className="workout-card workout-builder-form" onSubmit={handleSubmit}>
      <div className="workout-card-head">
        <strong>{initial ? t('Редактировать программу') : t('Новая программа')}</strong>
        <button type="button" className="icon" onClick={onCancel} aria-label={t('Закрыть')}>
          <X size={16} />
        </button>
      </div>
      <label className="workout-field-label">
        <span>{t('Название программы (например, Верх / Низ 4 недели)')}</span>
        <input
          type="text"
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />
      </label>
      <div className="workout-builder-row">
        <label className="workout-field-label">
          <span>{t('Длительность (недель)')}</span>
          <input
            type="number"
            min={1}
            max={104}
            value={durationWeeks}
            onChange={(e) => setDurationWeeks(e.target.value)}
          />
        </label>
        <label className="workout-field-label">
          <span>{t('Дата старта (опц.)')}</span>
          <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
        </label>
      </div>
      <label className="workout-field-label">
        <span>{t('Цель (например, Гипертрофия, Сила)')}</span>
        <input
          type="text"
          maxLength={40}
          value={goal}
          onChange={(e) => setGoal(e.target.value)}
        />
      </label>
      <textarea
        rows={2}
        maxLength={4000}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder={t('Описание или заметки по периодизации (необязательно)')}
      />
      {error && (
        <div className="workout-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}
      <div className="workout-card-actions">
        <button type="button" className="secondary-button compact" onClick={onCancel}>
          {t('Отмена')}
        </button>
        <button
          type="submit"
          className="primary-button compact"
          disabled={submitting || !name.trim()}
        >
          {submitting ? t('Сохраняем…') : t('Сохранить')}
        </button>
      </div>
    </form>
  );
}

export function WeekForm({
  initial,
  defaultWeekNumber,
  maxWeeks,
  submitting,
  error,
  onSubmit,
  onCancel,
}: {
  initial?: ProgramWeek | null;
  defaultWeekNumber: number;
  maxWeeks: number;
  submitting: boolean;
  error: string | null;
  onSubmit: (input: CreateWeekInput) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [weekNumber, setWeekNumber] = useState(
    String(initial?.week_number ?? defaultWeekNumber),
  );
  const [weekType, setWeekType] = useState<WeekType>(
    (initial?.week_type as WeekType) ?? 'normal',
  );
  const [name, setName] = useState(initial?.name ?? '');
  const [notes, setNotes] = useState(initial?.notes ?? '');

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const num = Number.parseInt(weekNumber, 10);
    onSubmit({
      week_number: Number.isFinite(num) && num >= 1 ? Math.min(num, maxWeeks) : defaultWeekNumber,
      week_type: weekType,
      name: name.trim() || null,
      notes: notes.trim() || null,
    });
  }

  return (
    <form className="workout-card workout-builder-form" onSubmit={handleSubmit}>
      <div className="workout-card-head">
        <strong>{initial ? t('Настроить неделю') : t('Новая неделя (периодизация)')}</strong>
        <button type="button" className="icon" onClick={onCancel} aria-label={t('Закрыть')}>
          <X size={16} />
        </button>
      </div>
      <div className="workout-builder-row">
        <label className="workout-field-label">
          <span>{t('Номер недели')}</span>
          <input
            type="number"
            min={1}
            max={maxWeeks}
            value={weekNumber}
            onChange={(e) => setWeekNumber(e.target.value)}
          />
        </label>
        <label className="workout-field-label">
          <span>{t('Тип недели')}</span>
          <CustomSelect
            value={weekType}
            options={WEEK_TYPE_OPTIONS.map((type) => ({
              value: type,
              label: labelFor(WEEK_TYPE_LABELS, type, t),
            }))}
            onChange={(val) => setWeekType(val as WeekType)}
            ariaLabel={t('Тип недели')}
          />
        </label>
      </div>
      <input
        type="text"
        maxLength={80}
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder={t('Название недели (например, Блок накопления, Разгрузка)')}
      />
      <textarea
        rows={2}
        maxLength={4000}
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder={t('План прогрессии на неделю (RIR, объём, интенсивность)')}
      />
      {error && (
        <div className="workout-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}
      <div className="workout-card-actions">
        <button type="button" className="secondary-button compact" onClick={onCancel}>
          {t('Отмена')}
        </button>
        <button type="submit" className="primary-button compact" disabled={submitting}>
          {submitting ? t('Сохраняем…') : t('Сохранить')}
        </button>
      </div>
    </form>
  );
}

interface DayDraft {
  enabled: boolean;
  templateId: string;
  title: string;
}

export function WeekScheduleEditor({
  week,
  submitting,
  error,
  onSave,
  onCancel,
}: {
  week: ProgramWeek;
  submitting: boolean;
  error: string | null;
  onSave: (entries: SaveScheduleEntryInput[]) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const templatesQuery = useQuery({
    queryKey: workoutKeys.templates.list({ limit: 50, offset: 0 }),
    queryFn: ({ signal }) => listTemplates({ limit: 50, offset: 0 }, signal),
  });

  const [days, setDays] = useState<Record<number, DayDraft>>(() => {
    const initial: Record<number, DayDraft> = {};
    for (const day of DAYS_OF_WEEK) {
      const existing = week.schedule.find((entry) => entry.day_of_week === day);
      initial[day] = existing
        ? {
            enabled: true,
            templateId: existing.template_id ? String(existing.template_id) : '',
            title: existing.title ?? '',
          }
        : { enabled: false, templateId: '', title: '' };
    }
    return initial;
  });

  useEffect(() => {
    const next: Record<number, DayDraft> = {};
    for (const day of DAYS_OF_WEEK) {
      const existing = week.schedule.find((entry) => entry.day_of_week === day);
      next[day] = existing
        ? {
            enabled: true,
            templateId: existing.template_id ? String(existing.template_id) : '',
            title: existing.title ?? '',
          }
        : { enabled: false, templateId: '', title: '' };
    }
    setDays(next);
  }, [week]);

  function updateDay(day: number, patch: Partial<DayDraft>) {
    setDays((prev) => ({
      ...prev,
      [day]: { ...prev[day], ...patch },
    }));
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const entries: SaveScheduleEntryInput[] = [];
    let order = 0;
    for (const day of DAYS_OF_WEEK) {
      const draft = days[day];
      if (!draft?.enabled) continue;
      const parsedTemplate = draft.templateId ? Number.parseInt(draft.templateId, 10) : null;
      entries.push({
        day_of_week: day,
        template_id: parsedTemplate && Number.isFinite(parsedTemplate) ? parsedTemplate : null,
        title: draft.title.trim() || null,
        sort_order: order++,
      });
    }
    onSave(entries);
  }

  const templates = templatesQuery.data?.items ?? [];

  return (
    <form className="workout-card workout-builder-form" onSubmit={handleSubmit}>
      <div className="workout-card-head">
        <strong>{t('Расписание на неделю')}</strong>
        <button type="button" className="icon" onClick={onCancel} aria-label={t('Закрыть')}>
          <X size={16} />
        </button>
      </div>
      <p className="workout-muted">
        {t('Выберите тренировочные дни и привяжите шаблон или задайте своё название.')}
      </p>

      <div className="workout-schedule-days">
        {DAYS_OF_WEEK.map((day) => {
          const draft = days[day];
          return (
            <div key={day} className={`workout-day-row ${draft.enabled ? 'is-active' : ''}`}>
              <label className="workout-day-toggle">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => updateDay(day, { enabled: e.target.checked })}
                />
                <strong>{labelFor(DAY_OF_WEEK_LABELS, day, t)}</strong>
              </label>
              {draft.enabled && (
                <div className="workout-day-inputs">
                  <CustomSelect
                    value={draft.templateId}
                    options={[
                      { value: '', label: t('Без шаблона (пустой день)') },
                      ...templates.map((tpl) => ({
                        value: String(tpl.id),
                        label: tpl.name,
                      })),
                    ]}
                    onChange={(val) => updateDay(day, { templateId: val })}
                    ariaLabel={t('Шаблон для {day}', {
                      day: labelFor(DAY_OF_WEEK_LABELS, day, t),
                    })}
                  />
                  <input
                    type="text"
                    maxLength={120}
                    value={draft.title}
                    onChange={(e) => updateDay(day, { title: e.target.value })}
                    placeholder={t('Название дня (опционально)')}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      {templatesQuery.isError && (
        <p className="workout-muted">{friendlyError(templatesQuery.error, t)}</p>
      )}
      {error && (
        <div className="workout-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}
      <div className="workout-card-actions">
        <button type="button" className="secondary-button compact" onClick={onCancel}>
          {t('Отмена')}
        </button>
        <button type="submit" className="primary-button compact" disabled={submitting}>
          {submitting ? t('Сохраняем…') : t('Сохранить расписание')}
        </button>
      </div>
    </form>
  );
}

export function TemplateForm({
  initial,
  submitting,
  error,
  onSubmit,
  onCancel,
}: {
  initial?: TemplateSummary | null;
  submitting: boolean;
  error: string | null;
  onSubmit: (input: CreateTemplateInput) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    onSubmit({
      name: trimmed,
      description: description.trim() || null,
    });
  }

  return (
    <form className="workout-card workout-builder-form" onSubmit={handleSubmit}>
      <div className="workout-card-head">
        <strong>{initial ? t('Редактировать шаблон') : t('Новый шаблон')}</strong>
        <button type="button" className="icon" onClick={onCancel} aria-label={t('Закрыть')}>
          <X size={16} />
        </button>
      </div>
      <input
        type="text"
        maxLength={120}
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label={t('Название шаблона (например, Жим / Верх A)')}
        placeholder={t('Название шаблона (например, Жим / Верх A)')}
        required
      />
      <textarea
        rows={2}
        maxLength={4000}
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder={t('Описание (необязательно)')}
      />
      {error && (
        <div className="workout-error-banner" role="alert">
          <span>{error}</span>
        </div>
      )}
      <div className="workout-card-actions">
        <button type="button" className="secondary-button compact" onClick={onCancel}>
          {t('Отмена')}
        </button>
        <button
          type="submit"
          className="primary-button compact"
          disabled={submitting || !name.trim()}
        >
          {submitting ? t('Сохраняем…') : t('Сохранить')}
        </button>
      </div>
    </form>
  );
}

export function CopyWeekButton({
  disabled,
  nextWeekNumber,
  onCopy,
}: {
  disabled: boolean;
  nextWeekNumber: number;
  onCopy: () => void;
}) {
  const { t, formatNumber } = useI18n();
  return (
    <button
      type="button"
      className="secondary-button compact"
      disabled={disabled}
      onClick={onCopy}
    >
      <Copy size={14} />
      <span>{t('Копировать на неделю {week}', { week: formatNumber(nextWeekNumber) })}</span>
    </button>
  );
}

export function AddWeekButton({
  disabled,
  onClick,
}: {
  disabled: boolean;
  onClick: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="secondary-button compact"
      disabled={disabled}
      onClick={onClick}
    >
      <Plus size={14} />
      <span>{t('Добавить неделю')}</span>
    </button>
  );
}
