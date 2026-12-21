/** Client-side macro calculator for the existing Nutrition targets. */

export interface MacroPercentages {
  protein: number;
  carbs: number;
  fat: number;
}

export interface MacroGrams {
  protein: number;
  carbs: number;
  fat: number;
}

export const MACRO_CALORIES_PER_GRAM = {
  protein: 4,
  carbs: 4,
  fat: 9,
} as const;

/** A deliberately simple starting point, not a medical recommendation. */
export const DEFAULT_MACRO_PERCENTAGES: MacroPercentages = {
  protein: 30,
  carbs: 40,
  fat: 30,
};

export const MIN_CALORIE_TARGET = 500;
export const MAX_CALORIE_TARGET = 10_000;
export const MAX_PROTEIN_TARGET = 1_000;
export const MAX_CARBS_TARGET = 1_500;
export const MAX_FAT_TARGET = 500;

export interface NutritionTargets {
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
}

export function isValidCalorieTarget(value: number): boolean {
  return (
    Number.isInteger(value) && value >= MIN_CALORIE_TARGET && value <= MAX_CALORIE_TARGET
  );
}

/** A validation failure is a stable key plus numeric parameters. */
export interface ValidationIssue {
  key: string;
  params?: Record<string, string | number>;
}

/** Mirrors the backend preference constraints before a PATCH is attempted. */
export function validateNutritionTargets(targets: NutritionTargets): ValidationIssue | null {
  if (!isValidCalorieTarget(targets.calories)) {
    return {
      key: 'nutrition.validation.caloriesInvalid',
      params: { min: MIN_CALORIE_TARGET, max: MAX_CALORIE_TARGET },
    };
  }
  const macroLimits: [keyof Omit<NutritionTargets, 'calories'>, string, number][] = [
    ['protein', 'nutrition.validation.proteinInvalid', MAX_PROTEIN_TARGET],
    ['carbs', 'nutrition.validation.carbsInvalid', MAX_CARBS_TARGET],
    ['fat', 'nutrition.validation.fatInvalid', MAX_FAT_TARGET],
  ];
  for (const [key, messageKey, maximum] of macroLimits) {
    const value = targets[key];
    if (!Number.isInteger(value) || value < 0 || value > maximum) {
      return { key: messageKey, params: { max: maximum } };
    }
  }
  return null;
}

export function validateMacroPercentages(percentages: MacroPercentages): ValidationIssue | null {
  const values = [percentages.protein, percentages.carbs, percentages.fat];
  if (values.some((value) => !Number.isFinite(value) || value < 0 || value > 100)) {
    return { key: 'nutrition.validation.percentageInvalid' };
  }
  const total = values.reduce((sum, value) => sum + value, 0);
  if (Math.abs(total - 100) > 0.01) {
    return {
      key: 'nutrition.validation.percentageSum',
      params: { total: Math.round(total * 10) / 10 },
    };
  }
  return null;
}

/** Calories represented by the current grams. */
export function macroCalories(grams: MacroGrams): number {
  return (
    grams.protein * MACRO_CALORIES_PER_GRAM.protein +
    grams.carbs * MACRO_CALORIES_PER_GRAM.carbs +
    grams.fat * MACRO_CALORIES_PER_GRAM.fat
  );
}

/**
 * Convert calorie percentages into whole grams. Rounding is done once on each
 * macro; the returned calorie total reflects the rounded values and can differ
 * slightly from the target.
 */
export function calculateMacroGrams(
  calories: number,
  percentages: MacroPercentages,
): (MacroGrams & { caloriesFromMacros: number }) | null {
  if (!isValidCalorieTarget(calories) || validateMacroPercentages(percentages) !== null) {
    return null;
  }

  const protein = Math.round(
    (calories * percentages.protein) / 100 / MACRO_CALORIES_PER_GRAM.protein,
  );
  const carbs = Math.round(
    (calories * percentages.carbs) / 100 / MACRO_CALORIES_PER_GRAM.carbs,
  );
  const fat = Math.round(
    (calories * percentages.fat) / 100 / MACRO_CALORIES_PER_GRAM.fat,
  );

  return {
    protein,
    carbs,
    fat,
    caloriesFromMacros: macroCalories({ protein, carbs, fat }),
  };
}

export type BiologicalSex = 'male' | 'female';
export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active';
export type NutritionGoal = 'lose' | 'recomp' | 'maintain' | 'gain';

export interface BodyProfileInput {
  sex: BiologicalSex;
  age: number;
  heightCm: number;
  weightKg: number;
  activity: ActivityLevel;
  goal: NutritionGoal;
}

const ACTIVITY_MULTIPLIERS: Record<ActivityLevel, number> = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
};

const GOAL_ADJUSTMENTS: Record<NutritionGoal, { kcalDelta: number; proteinPerKg: number; fatShare: number }> = {
  lose: { kcalDelta: -400, proteinPerKg: 2.0, fatShare: 0.25 },
  recomp: { kcalDelta: -150, proteinPerKg: 2.0, fatShare: 0.25 },
  maintain: { kcalDelta: 0, proteinPerKg: 1.6, fatShare: 0.28 },
  gain: { kcalDelta: 300, proteinPerKg: 1.8, fatShare: 0.25 },
};

/** Estimate daily calorie & macro targets with Mifflin-St Jeor (reference only). */
export function calculateAutoNutritionTargets(input: BodyProfileInput): NutritionTargets | null {
  const { sex, age, heightCm, weightKg, activity, goal } = input;
  if (
    !Number.isFinite(age) || age < 14 || age > 100 ||
    !Number.isFinite(heightCm) || heightCm < 120 || heightCm > 240 ||
    !Number.isFinite(weightKg) || weightKg < 30 || weightKg > 250
  ) {
    return null;
  }
  const bmr = 10 * weightKg + 6.25 * heightCm - 5 * age + (sex === 'male' ? 5 : -161);
  const tdee = bmr * ACTIVITY_MULTIPLIERS[activity];
  const cfg = GOAL_ADJUSTMENTS[goal];
  const rawCalories = Math.round((tdee + cfg.kcalDelta) / 10) * 10;
  const calories = Math.min(MAX_CALORIE_TARGET, Math.max(1200, rawCalories));
  const protein = Math.min(MAX_PROTEIN_TARGET, Math.max(40, Math.round(weightKg * cfg.proteinPerKg)));
  const fat = Math.min(
    MAX_FAT_TARGET,
    Math.max(30, Math.round((calories * cfg.fatShare) / MACRO_CALORIES_PER_GRAM.fat)),
  );
  const remainingKcal = Math.max(0, calories - protein * 4 - fat * 9);
  const carbs = Math.min(MAX_CARBS_TARGET, Math.round(remainingKcal / MACRO_CALORIES_PER_GRAM.carbs));
  return { calories, protein, carbs, fat };
}
