import type { Language } from '../i18n';

interface LocalizedExerciseCopy {
  ru: { name: string; description: string };
  uk: { name: string; description: string };
  en: { name: string; description: string };
}

export const SYSTEM_EXERCISE_TRANSLATIONS: Record<string, LocalizedExerciseCopy> = {
  'Bench Press': {
    ru: { name: 'Жим лёжа', description: 'Жим штанги лёжа на горизонтальной скамье.' },
    uk: { name: 'Жим лежачи', description: 'Жим штанги лежачи на горизонтальній лаві.' },
    en: { name: 'Bench Press', description: 'Barbell bench press.' },
  },
  'Incline Bench Press': {
    ru: { name: 'Жим на наклонной скамье', description: 'Жим штанги лёжа на наклонной скамье.' },
    uk: { name: 'Жим на похилій лаві', description: 'Жим штанги лежачи на похилій лаві.' },
    en: { name: 'Incline Bench Press', description: 'Incline barbell press.' },
  },
  'Dumbbell Fly': {
    ru: { name: 'Разведение гантелей лёжа', description: 'Разведение гантелей на горизонтальной скамье.' },
    uk: { name: 'Розведення гантелей лежачи', description: 'Розведення гантелей на горизонтальній лаві.' },
    en: { name: 'Dumbbell Fly', description: 'Flat dumbbell fly.' },
  },
  'Push-Up': {
    ru: { name: 'Отжимания от пола', description: 'Классические отжимания с собственным весом.' },
    uk: { name: 'Віджимання від підлоги', description: 'Класичні віджимання з власною вагою.' },
    en: { name: 'Push-Up', description: 'Bodyweight push-up.' },
  },
  'Overhead Press': {
    ru: { name: 'Армейский жим', description: 'Жим штанги стоя над головой.' },
    uk: { name: 'Армійський жим', description: 'Жим штанги стоячи над головою.' },
    en: { name: 'Overhead Press', description: 'Standing barbell overhead press.' },
  },
  'Lateral Raise': {
    ru: { name: 'Махи гантелями в стороны', description: 'Отведение гантелей в стороны стоя.' },
    uk: { name: 'Махи гантелями в сторони', description: 'Відведення гантелей у сторони стоячи.' },
    en: { name: 'Lateral Raise', description: 'Standing lateral raise.' },
  },
  'Pull-Up': {
    ru: { name: 'Подтягивания', description: 'Подтягивания на турнике прямым хватом.' },
    uk: { name: 'Підтягування', description: 'Підтягування на турніку прямим хватом.' },
    en: { name: 'Pull-Up', description: 'Overhand-grip pull-up.' },
  },
  'Lat Pulldown': {
    ru: { name: 'Тяга верхнего блока', description: 'Вертикальная тяга блока сидя к груди.' },
    uk: { name: 'Тяга верхнього блоку', description: 'Вертикальна тяга блоку сидячи до грудей.' },
    en: { name: 'Lat Pulldown', description: 'Seated lat pulldown.' },
  },
  'Barbell Row': {
    ru: { name: 'Тяга штанги в наклоне', description: 'Горизонтальная тяга штанги в наклоне.' },
    uk: { name: 'Тяга штанги в нахилі', description: 'Горизонтальна тяга штанги в нахилі.' },
    en: { name: 'Barbell Row', description: 'Bent-over barbell row.' },
  },
  'Seated Cable Row': {
    ru: { name: 'Тяга горизонтального блока', description: 'Тяга нижнего блока сидя к поясу.' },
    uk: { name: 'Тяга горизонтального блоку', description: 'Тяга нижнього блоку сидячи до пояса.' },
    en: { name: 'Seated Cable Row', description: 'Seated cable row.' },
  },
  'Face Pull': {
    ru: { name: 'Тяга каната к лицу', description: 'Тяга каната к лицу на задние дельты.' },
    uk: { name: 'Тяга каната до обличчя', description: 'Тяга каната до обличчя на задні дельти.' },
    en: { name: 'Face Pull', description: 'Rope face pull.' },
  },
  'Barbell Curl': {
    ru: { name: 'Подъём штанги на бицепс', description: 'Сгибание рук со штангой стоя.' },
    uk: { name: 'Підйом штанги на біцепс', description: 'Згинання рук зі штангою стоячи.' },
    en: { name: 'Barbell Curl', description: 'Standing barbell curl.' },
  },
  'Hammer Curl': {
    ru: { name: 'Молотковые сгибания', description: 'Подъём гантелей нейтральным хватом.' },
    uk: { name: 'Молоткові згинання', description: 'Підйом гантелей нейтральним хватом.' },
    en: { name: 'Hammer Curl', description: 'Neutral-grip dumbbell curl.' },
  },
  'Triceps Pushdown': {
    ru: { name: 'Разгибания на трицепс в блоке', description: 'Разгибание рук на верхнем блоке.' },
    uk: { name: 'Розгинання на трицепс у блоці', description: 'Розгинання рук на верхньому блоці.' },
    en: { name: 'Triceps Pushdown', description: 'Cable triceps pushdown.' },
  },
  'Skull Crusher': {
    ru: { name: 'Французский жим лёжа', description: 'Разгибание рук со штангой лёжа на трицепс.' },
    uk: { name: 'Французький жим лежачи', description: 'Розгинання рук зі штангою лежачи на трицепс.' },
    en: { name: 'Skull Crusher', description: 'Lying triceps extension.' },
  },
  'Back Squat': {
    ru: { name: 'Приседания со штангой', description: 'Классические приседания со штангой на спине.' },
    uk: { name: 'Присідання зі штангою', description: 'Класичні присідання зі штангою на спині.' },
    en: { name: 'Back Squat', description: 'High-bar back squat.' },
  },
  'Front Squat': {
    ru: { name: 'Фронтальные приседания', description: 'Приседания со штангой на груди.' },
    uk: { name: 'Фронтальні присідання', description: 'Присідання зі штангою на грудях.' },
    en: { name: 'Front Squat', description: 'Barbell front squat.' },
  },
  'Romanian Deadlift': {
    ru: { name: 'Румынская тяга', description: 'Румынская тяга со штангой на заднюю поверхность бедра.' },
    uk: { name: 'Румунська тяга', description: 'Румунська тяга зі штангою на задню поверхню стегна.' },
    en: { name: 'Romanian Deadlift', description: 'Romanian deadlift.' },
  },
  'Conventional Deadlift': {
    ru: { name: 'Становая тяга', description: 'Классическая становая тяга со штангой.' },
    uk: { name: 'Станова тяга', description: 'Класична станова тяга зі штангою.' },
    en: { name: 'Conventional Deadlift', description: 'Conventional deadlift.' },
  },
  'Leg Press': {
    ru: { name: 'Жим ногами', description: 'Жим ногами в тренажёре.' },
    uk: { name: 'Жим ногами', description: 'Жим ногами у тренажері.' },
    en: { name: 'Leg Press', description: 'Machine leg press.' },
  },
  'Walking Lunge': {
    ru: { name: 'Выпады в движении', description: 'Выпады с гантелями в движении.' },
    uk: { name: 'Випади в русі', description: 'Випади з гантелями в русі.' },
    en: { name: 'Walking Lunge', description: 'Dumbbell walking lunge.' },
  },
  'Leg Curl': {
    ru: { name: 'Сгибание ног в тренажёре', description: 'Изолированное сгибание ног на бицепс бедра.' },
    uk: { name: 'Згинання ніг у тренажері', description: 'Ізольоване згинання ніг на біцепс стегна.' },
    en: { name: 'Leg Curl', description: 'Machine leg curl.' },
  },
  'Leg Extension': {
    ru: { name: 'Разгибание ног в тренажёре', description: 'Изолированное разгибание ног на квадрицепс.' },
    uk: { name: 'Розгинання ніг у тренажері', description: 'Ізольоване розгинання ніг на квадрицепс.' },
    en: { name: 'Leg Extension', description: 'Machine leg extension.' },
  },
  'Standing Calf Raise': {
    ru: { name: 'Подъём на носки стоя', description: 'Подъём на носки в тренажёре на икры.' },
    uk: { name: 'Підйом на носки стоячи', description: 'Підйом на носки у тренажері на литки.' },
    en: { name: 'Standing Calf Raise', description: 'Standing calf raise.' },
  },
  'Hip Thrust': {
    ru: { name: 'Ягодичный мост', description: 'Подъём таза со штангой с опорой спиной.' },
    uk: { name: 'Сідничний міст', description: 'Підйом таза зі штангою з опорою спиною.' },
    en: { name: 'Hip Thrust', description: 'Barbell hip thrust.' },
  },
  'Plank': {
    ru: { name: 'Планка', description: 'Статическое удержание прямой планки.' },
    uk: { name: 'Планка', description: 'Статичне утримання прямої планки.' },
    en: { name: 'Plank', description: 'Front plank hold.' },
  },
  'Hanging Leg Raise': {
    ru: { name: 'Подъём ног в висе', description: 'Подъём ног в висе на турнике на пресс.' },
    uk: { name: 'Підйом ніг у висі', description: 'Підйом ніг у висі на турніку на прес.' },
    en: { name: 'Hanging Leg Raise', description: 'Hanging leg raise.' },
  },
  'Shrug': {
    ru: { name: 'Шраги с гантелями', description: 'Подъём плеч с гантелями на трапеции.' },
    uk: { name: 'Шраги з гантелями', description: 'Підйом плечей з гантелями на трапеції.' },
    en: { name: 'Shrug', description: 'Dumbbell shrug.' },
  },
  'Rear Delt Fly': {
    ru: { name: 'Разведения на задние дельты', description: 'Махи гантелями в наклоне на заднюю дельту.' },
    uk: { name: 'Розведення на задні дельти', description: 'Махи гантелями в нахилі на задню дельту.' },
    en: { name: 'Rear Delt Fly', description: 'Bent-over rear delt fly.' },
  },
};

export function hasCanonicalSystemExerciseName(name: string | null | undefined): boolean {
  if (!name) return false;
  return Object.prototype.hasOwnProperty.call(SYSTEM_EXERCISE_TRANSLATIONS, name);
}

export function localizeExerciseName(
  name: string | null | undefined,
  language: Language,
  isSystem = true,
): string {
  if (!name) return '';
  if (!isSystem) return name;
  const entry = SYSTEM_EXERCISE_TRANSLATIONS[name];
  if (!entry) return name;
  return entry[language]?.name ?? name;
}

export function localizeExerciseDescription(
  canonicalName: string | null | undefined,
  description: string | null | undefined,
  language: Language,
  isSystem = true,
): string | null {
  if (!canonicalName || !isSystem) return description ?? null;
  const entry = SYSTEM_EXERCISE_TRANSLATIONS[canonicalName];
  if (!entry) return description ?? null;
  // Only replace canonical English system description; preserve custom edited descriptions.
  if (!description || description === entry.en.description) {
    return entry[language]?.description ?? description ?? null;
  }
  return description;
}
