export type Translator = (source: string, vars?: Record<string, string | number>) => string;

export const MUSCLE_GROUP_LABELS: Record<string, string> = {
  chest: 'Грудь',
  back: 'Спина',
  lats: 'Широчайшие',
  traps: 'Трапеции',
  shoulders: 'Плечи',
  front_delts: 'Передние дельты',
  lateral_delts: 'Средние дельты',
  rear_delts: 'Задние дельты',
  biceps: 'Бицепс',
  triceps: 'Трицепс',
  forearms: 'Предплечья',
  quadriceps: 'Квадрицепсы',
  hamstrings: 'Бицепс бедра',
  glutes: 'Ягодицы',
  calves: 'Икры',
  abs: 'Пресс',
};

export const EQUIPMENT_OPTIONS = [
  'barbell',
  'dumbbell',
  'cable',
  'machine',
  'bodyweight',
] as const;

export const EQUIPMENT_LABELS: Record<string, string> = {
  barbell: 'Штанга',
  dumbbell: 'Гантели',
  cable: 'Блок / трос',
  machine: 'Тренажёр',
  bodyweight: 'Свой вес',
};

export const MOVEMENT_TYPE_LABELS: Record<string, string> = {
  horizontal_push: 'Горизонтальный жим',
  vertical_push: 'Вертикальный жим',
  horizontal_pull: 'Горизонтальная тяга',
  vertical_pull: 'Вертикальная тяга',
  squat: 'Присед',
  hinge: 'Тазово-доминантное',
  lunge: 'Выпады',
  isolation: 'Изоляция',
};

export const PROGRAM_STATUS_LABELS: Record<string, string> = {
  draft: 'Черновик',
  active: 'Активная',
  completed: 'Завершена',
  archived: 'Архив',
};

export const WEEK_TYPE_LABELS: Record<string, string> = {
  normal: 'Обычная',
  volume: 'Объёмная',
  intensity: 'Интенсивная',
  deload: 'Разгрузочная',
  recovery: 'Восстановительная',
  custom: 'Особая',
};

export const SET_TYPE_LABELS: Record<string, string> = {
  warmup: 'Разминка',
  working: 'Рабочий',
  drop: 'Дроп-сет',
  failure: 'До отказа',
};

export const SESSION_STATUS_LABELS: Record<string, string> = {
  in_progress: 'В процессе',
  completed: 'Завершена',
  abandoned: 'Отменена',
};

export const SESSION_EXERCISE_STATUS_LABELS: Record<string, string> = {
  pending: 'Ожидает',
  completed: 'Выполнено',
  skipped: 'Пропущено',
};

export const EXERCISE_SCOPE_LABELS: Record<string, string> = {
  all: 'Все',
  system: 'Базовые',
  personal: 'Мои',
};

export const DAY_OF_WEEK_LABELS: Record<number, string> = {
  1: 'Понедельник',
  2: 'Вторник',
  3: 'Среда',
  4: 'Четверг',
  5: 'Пятница',
  6: 'Суббота',
  7: 'Воскресенье',
};

export const DAY_OF_WEEK_SHORT_LABELS: Record<number, string> = {
  1: 'Пн',
  2: 'Вт',
  3: 'Ср',
  4: 'Чт',
  5: 'Пт',
  6: 'Сб',
  7: 'Вс',
};

export function labelFor(
  map: Record<string, string> | Record<number, string>,
  key: string | number | null | undefined,
  t: Translator,
): string {
  if (key === null || key === undefined || key === '') return '—';
  const lookup = (map as Record<string | number, string | undefined>)[key];
  return lookup ? t(lookup) : String(key);
}
