import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LoaderCircle, Sparkles, X } from 'lucide-react';
import { request } from './api/client';
import CustomSelect from './CustomSelect';
import { friendlyError } from './i18n';
import { useI18n } from './i18n-provider';
import {
  calculateAutoNutritionTargets,
  type ActivityLevel,
  type BiologicalSex,
  type NutritionGoal,
} from './nutrition-macros';

export interface OnboardingProfile {
  id?: number;
  calorie_target?: number | null;
  protein_target?: number | null;
  carbs_target?: number | null;
  fat_target?: number | null;
}

export function onboardingStorageKey(userId: number): string {
  return `personal_hub_onboarding_v1:${userId}`;
}

export function isDefaultTargets(profile?: OnboardingProfile | null): boolean {
  if (!profile) return false;
  return (
    profile.calorie_target === 2000 &&
    profile.protein_target === 120 &&
    profile.carbs_target === 250 &&
    profile.fat_target === 70
  );
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

export function shouldShowOnboarding(profile?: OnboardingProfile | null): boolean {
  if (!profile?.id || !isDefaultTargets(profile)) return false;
  return !readStorage(onboardingStorageKey(profile.id));
}

export default function OnboardingCard({
  profile,
  day,
  onSaved,
}: {
  profile: OnboardingProfile;
  day: string;
  onSaved: (message: string) => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [hidden, setHidden] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sex, setSex] = useState<BiologicalSex>('male');
  const [age, setAge] = useState('28');
  const [height, setHeight] = useState('175');
  const [weight, setWeight] = useState('72');
  const [activity, setActivity] = useState<ActivityLevel>('moderate');
  const [goal, setGoal] = useState<NutritionGoal>('maintain');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const weightKg = Number(weight.replace(',', '.'));
  const autoCalculated = useMemo(
    () =>
      calculateAutoNutritionTargets({
        sex,
        age: Number(age),
        heightCm: Number(height),
        weightKg,
        activity,
        goal,
      }),
    [sex, age, height, weightKg, activity, goal],
  );

  useEffect(() => {
    if (!sheetOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) {
        setSheetOpen(false);
        setError('');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sheetOpen, saving]);

  if (hidden || !shouldShowOnboarding(profile)) {
    return null;
  }

  function dismiss() {
    if (profile.id) writeStorage(onboardingStorageKey(profile.id), 'dismissed');
    setSheetOpen(false);
    setHidden(true);
    setError('');
  }

  async function applyGoals() {
    if (!autoCalculated || saving || !profile.id) return;
    setSaving(true);
    setError('');
    try {
      await request('/auth/preferences', {
        method: 'PATCH',
        body: JSON.stringify({
          calorie_target: autoCalculated.calories,
          protein_target: autoCalculated.protein,
          carbs_target: autoCalculated.carbs,
          fat_target: autoCalculated.fat,
        }),
      });
      if (Number.isFinite(weightKg) && weightKg >= 1 && weightKg <= 1000) {
        try {
          await request(`/progress/weight/${day}`, {
            method: 'PUT',
            body: JSON.stringify({ grams: Math.round(weightKg * 1000) }),
          });
        } catch {
          // Best-effort initial weight log; targets are already saved.
        }
      }
      writeStorage(onboardingStorageKey(profile.id), 'done');
      setSheetOpen(false);
      setHidden(true);
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['me'] }),
        qc.invalidateQueries({ queryKey: ['progress', 'weight'] }),
      ]);
      onSaved(t('Цели КБЖУ настроены'));
    } catch (err) {
      setError(friendlyError(err, t));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <section className="hub-panel onboarding-card" aria-label={t('Быстрая настройка целей')}>
        <div className="onboarding-card-head">
          <div className="onboarding-card-title">
            <span className="onboarding-card-icon" aria-hidden="true">
              <Sparkles size={17} />
            </span>
            <b>{t('Настроим цели за 30 секунд')}</b>
          </div>
          <button
            type="button"
            className="icon"
            onClick={dismiss}
            aria-label={t('Закрыть')}
          >
            <X size={17} />
          </button>
        </div>
        <small>{t('Рассчитаем дневную норму калорий и БЖУ под ваш вес и цель.')}</small>
        <div className="onboarding-card-actions">
          <button
            type="button"
            className="primary-button compact"
            onClick={() => {
              setError('');
              setSheetOpen(true);
            }}
          >
            {t('Рассчитать норму')}
          </button>
          <button type="button" className="secondary-button compact" onClick={dismiss}>
            {t('Позже')}
          </button>
        </div>
      </section>

      {sheetOpen && (
        <div
          className="sheet-backdrop"
          onClick={() => {
            if (!saving) {
              setSheetOpen(false);
              setError('');
            }
          }}
        >
          <section
            className="sheet onboarding-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={t('Быстрая настройка целей')}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="sheet-head">
              <div>
                <b>{t('Быстрая настройка целей')}</b>
                <small>{t('Формула Миффлина — Сан-Жеора · ориентир, не медицинская норма')}</small>
              </div>
              <button
                type="button"
                className="icon"
                disabled={saving}
                onClick={() => {
                  setSheetOpen(false);
                  setError('');
                }}
                aria-label={t('Закрыть')}
              >
                <X size={19} />
              </button>
            </div>
            <div className="sheet-body">
              <div className="auto-goals-form">
                <div className="segmented">
                  <button
                    type="button"
                    className={sex === 'male' ? 'active' : ''}
                    onClick={() => setSex('male')}
                  >
                    {t('Мужской')}
                  </button>
                  <button
                    type="button"
                    className={sex === 'female' ? 'active' : ''}
                    onClick={() => setSex('female')}
                  >
                    {t('Женский')}
                  </button>
                </div>
                <div className="auto-goals-grid">
                  <label>
                    {t('Возраст')}
                    <input
                      type="number"
                      min="14"
                      max="100"
                      value={age}
                      onChange={(event) => setAge(event.target.value)}
                    />
                  </label>
                  <label>
                    {t('Рост, см')}
                    <input
                      type="number"
                      min="120"
                      max="240"
                      value={height}
                      onChange={(event) => setHeight(event.target.value)}
                    />
                  </label>
                  <label>
                    {t('Вес, кг')}
                    <input
                      type="number"
                      min="30"
                      max="250"
                      step="0.1"
                      value={weight}
                      onChange={(event) => setWeight(event.target.value)}
                    />
                  </label>
                </div>
                <div className="auto-goals-selects">
                  <label>
                    {t('Активность')}
                    <CustomSelect
                      ariaLabel={t('Активность')}
                      value={activity}
                      options={[
                        { value: 'sedentary', label: t('Минимальная') },
                        { value: 'light', label: t('Лёгкая') },
                        { value: 'moderate', label: t('Средняя') },
                        { value: 'active', label: t('Высокая') },
                      ]}
                      onChange={(value) => setActivity(value as ActivityLevel)}
                    />
                  </label>
                  <label>
                    {t('Цель')}
                    <CustomSelect
                      ariaLabel={t('Цель')}
                      value={goal}
                      options={[
                        { value: 'lose', label: t('Похудение') },
                        { value: 'recomp', label: t('Рекомпозиция') },
                        { value: 'maintain', label: t('Поддержание') },
                        { value: 'gain', label: t('Набор') },
                      ]}
                      onChange={(value) => setGoal(value as NutritionGoal)}
                    />
                  </label>
                </div>
                {autoCalculated ? (
                  <div className="auto-goals-preview">
                    <span>
                      {autoCalculated.calories} {t('ккал')}
                    </span>
                    <span>
                      {t('Б')} {autoCalculated.protein}
                    </span>
                    <span>
                      {t('У')} {autoCalculated.carbs}
                    </span>
                    <span>
                      {t('Ж')} {autoCalculated.fat}
                    </span>
                  </div>
                ) : (
                  <small className="error">{t('Укажите корректные возраст, рост и вес.')}</small>
                )}
                {error && (
                  <p className="error" role="alert">
                    {error}
                  </p>
                )}
              </div>
            </div>
            <div className="sheet-actions onboarding-sheet-actions">
              <button
                type="button"
                className="primary-button"
                disabled={!autoCalculated || saving}
                onClick={() => void applyGoals()}
              >
                {saving && <LoaderCircle className="spin" size={16} />}
                <span>{t('Применить цели')}</span>
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
