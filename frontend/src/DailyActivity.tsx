import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Droplet, SlidersHorizontal, Undo2 } from 'lucide-react';
import { request } from './api/client';
import { upsertWaterCache, type WaterRow } from './api/waterCache';
import HealthSteps from './native/HealthSteps';
import { useI18n } from './i18n-provider';

function valid(n: number, max: number) {
  return Number.isSafeInteger(n) && n > 0 && n <= max;
}

function loadStepsGoal(goalsKey: string): number {
  try {
    const parsed = JSON.parse(localStorage.getItem(goalsKey) ?? '{}');
    if (valid(parsed.steps, 100000)) return parsed.steps;
  } catch { /* ignore */ }
  return 8000;
}

function saveStepsGoal(goalsKey: string, steps: number): void {
  try {
    const current = JSON.parse(localStorage.getItem(goalsKey) ?? '{}');
    localStorage.setItem(goalsKey, JSON.stringify({ ...current, steps }));
  } catch { /* ignore */ }
}

// App remounts this view when the authenticated account or local day changes.
export default function DailyActivity({ owner, day, android }: { owner: number; day: string; android: boolean }) {
  const { t, formatNumber: num } = useI18n();
  const qc = useQueryClient();
  const goalsKey = 'hub.daily.goals.' + owner;
  const [stepsGoal, setStepsGoal] = useState(() => loadStepsGoal(goalsKey));
  const [undoStack, setUndoStack] = useState<number[]>([]);
  const [panel, setPanel] = useState<'goals' | 'amount' | null>(null);
  const [error, setError] = useState(false);

  const waterQuery = useQuery({
    queryKey: ['progress', 'water'],
    queryFn: () => request('/progress/water') as Promise<WaterRow[]>,
    retry: false,
  });
  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: () => request('/auth/me') as Promise<{ water_target_ml?: number }>,
    retry: false,
  });

  const waterTarget = meQuery.data?.water_target_ml && valid(meQuery.data.water_target_ml, 10000)
    ? meQuery.data.water_target_ml
    : 2200;
  const total = waterQuery.data?.find(row => row.day === day)?.ml ?? 0;

  const updateWater = useMutation({
    mutationFn: (delta_ml: number) =>
      request(`/progress/water/${day}/add`, {
        method: 'POST',
        body: JSON.stringify({ delta_ml }),
      }) as Promise<WaterRow>,
    onSuccess: (res, delta_ml) => {
      upsertWaterCache(qc, res);
      if (delta_ml > 0) setUndoStack(prev => [...prev, delta_ml]);
      else setUndoStack(prev => prev.slice(0, -1));
      setError(false);
      setPanel(null);
    },
    onError: () => setError(true),
  });

  const saveGoal = useMutation({
    mutationFn: (water_target_ml: number) =>
      request('/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({ water_target_ml }),
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['me'] });
      setError(false);
      setPanel(null);
    },
    onError: () => setError(true),
  });

  const loadFailed = waterQuery.isError;
  const last = undoStack.at(-1) ?? (total > 0 ? Math.min(200, total) : 0);
  const busy = updateWater.isPending || saveGoal.isPending;
  const isAmount = panel === 'amount';

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const water = Number(fields.get('water'));
    if (isAmount) {
      if (valid(water, 5000)) updateWater.mutate(water);
      return;
    }
    if (android) {
      const nextSteps = Number(fields.get('steps'));
      if (valid(nextSteps, 100000)) {
        setStepsGoal(nextSteps);
        saveStepsGoal(goalsKey, nextSteps);
      }
    }
    if (valid(water, 10000) && water >= 500) saveGoal.mutate(water);
  }

  return <section className="hub-panel daily-activity">
    <div className="hub-row">
      <b><Droplet size={18} />{t('Вода')}</b>
      <output aria-live="polite">{loadFailed ? '—' : num(total)} <span className="daily-target">/ {num(waterTarget)} {t('мл')}</span></output>
      <button
        type="button"
        className="icon"
        aria-label={t('Цели дня')}
        aria-expanded={panel === 'goals'}
        onClick={() => setPanel(panel === 'goals' ? null : 'goals')}
      >
        <SlidersHorizontal size={18} />
      </button>
    </div>
    <progress aria-label={t('Вода')} max={waterTarget} value={loadFailed ? 0 : Math.min(total, waterTarget)} />
    <div className="drink-actions">
      {[250, 500].map(n => (
        <button
          type="button"
          className="secondary-button"
          key={n}
          disabled={busy || loadFailed}
          onClick={() => updateWater.mutate(n)}
        >
          +{n} {t('мл')}
        </button>
      ))}
      <button
        type="button"
        className="secondary-button"
        aria-label={t('Другой объём')}
        aria-expanded={panel === 'amount'}
        disabled={busy || loadFailed}
        onClick={() => setPanel(panel === 'amount' ? null : 'amount')}
      >
        …
      </button>
      <button
        type="button"
        className="icon"
        disabled={busy || loadFailed || total <= 0}
        aria-label={t('Убрать последние {amount} мл', { amount: last })}
        onClick={() => updateWater.mutate(-last)}
      >
        <Undo2 size={18} />
      </button>
    </div>
    {panel && <form key={panel} onSubmit={handleSubmit}>
      <label>
        {isAmount ? t('Другой объём') + ' (' + t('мл') + ')' : t('Вода, мл')}
        <input
          name="water"
          type="number"
          inputMode="numeric"
          required
          min={isAmount ? 1 : 500}
          max={isAmount ? 5000 : 10000}
          defaultValue={isAmount ? undefined : waterTarget}
        />
      </label>
      {!isAmount && android && <label>
        {t('Шаги')}
        <input name="steps" type="number" inputMode="numeric" required min={1} max={100000} defaultValue={stepsGoal} />
      </label>}
      <div className="hub-row">
        <button type="button" className="secondary-button" onClick={() => setPanel(null)}>{t('Отмена')}</button>
        <button className="primary-button" disabled={busy}>{isAmount ? t('Добавить') : t('Сохранить')}</button>
      </div>
    </form>}
    {loadFailed && <div className="hub-row" role="alert">
      <small>{t('Не удалось загрузить данные')}</small>
      <button
        type="button"
        className="secondary-button"
        onClick={() => {
          void waterQuery.refetch();
          void meQuery.refetch();
        }}
      >
        {t('Повторить')}
      </button>
    </div>}
    {error && <small role="alert">{t('Не удалось сохранить воду')}</small>}
    {android && <HealthSteps owner={owner} day={day} goal={stepsGoal} />}
  </section>;
}
