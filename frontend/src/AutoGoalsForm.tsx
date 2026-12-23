import type { ReactNode } from 'react';
import CustomSelect from './CustomSelect';
import { useI18n } from './i18n-provider';
import type {
  ActivityLevel,
  BiologicalSex,
  NutritionGoal,
  NutritionTargets,
} from './nutrition-macros';

interface AutoGoalsFormProps {
  sex: BiologicalSex;
  onSexChange: (sex: BiologicalSex) => void;
  age: string;
  onAgeChange: (age: string) => void;
  height: string;
  onHeightChange: (height: string) => void;
  weight: string;
  onWeightChange: (weight: string) => void;
  activity: ActivityLevel;
  onActivityChange: (activity: ActivityLevel) => void;
  goal: NutritionGoal;
  onGoalChange: (goal: NutritionGoal) => void;
  calculated: NutritionTargets | null;
  showFormulaNote?: boolean;
  error?: string;
  footer?: ReactNode;
}

export default function AutoGoalsForm({
  sex,
  onSexChange,
  age,
  onAgeChange,
  height,
  onHeightChange,
  weight,
  onWeightChange,
  activity,
  onActivityChange,
  goal,
  onGoalChange,
  calculated,
  showFormulaNote = false,
  error,
  footer,
}: AutoGoalsFormProps) {
  const { t } = useI18n();

  return (
    <div className="auto-goals-form">
      <div className="segmented" role="group" aria-label={t('Пол')}>
        <button
          type="button"
          className={sex === 'male' ? 'active' : ''}
          onClick={() => onSexChange('male')}
        >
          {t('Мужской')}
        </button>
        <button
          type="button"
          className={sex === 'female' ? 'active' : ''}
          onClick={() => onSexChange('female')}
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
            onChange={(event) => onAgeChange(event.target.value)}
          />
        </label>
        <label>
          {t('Рост, см')}
          <input
            type="number"
            min="120"
            max="240"
            value={height}
            onChange={(event) => onHeightChange(event.target.value)}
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
            onChange={(event) => onWeightChange(event.target.value)}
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
            onChange={(value) => onActivityChange(value as ActivityLevel)}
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
            onChange={(value) => onGoalChange(value as NutritionGoal)}
          />
        </label>
      </div>
      {calculated ? (
        <div className="auto-goals-preview">
          <span>
            {calculated.calories} {t('ккал')}
          </span>
          <span>
            {t('Б')} {calculated.protein}
          </span>
          <span>
            {t('У')} {calculated.carbs}
          </span>
          <span>
            {t('Ж')} {calculated.fat}
          </span>
        </div>
      ) : (
        <small className="error">{t('Укажите корректные возраст, рост и вес.')}</small>
      )}
      {showFormulaNote && (
        <small>{t('Формула Миффлина — Сан-Жеора · ориентир, не медицинская норма')}</small>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {footer}
    </div>
  );
}
