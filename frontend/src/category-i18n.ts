import type { Language } from './i18n';

/**
 * Display-time translations for catalog category labels.
 *
 * Catalog and personal-food categories are stored in Russian in the database;
 * they are never rewritten. This map only converts the label at render time.
 * An unknown category falls back to the stored value, so new data never breaks.
 */
export const CATEGORY_TRANSLATIONS: Record<string, { uk: string; en: string }> = {
  'Мясо': { uk: 'М’ясо', en: 'Meat' },
  'Мясо и рыба': { uk: 'М’ясо і риба', en: 'Meat & fish' },
  'Мясные блюда': { uk: 'М’ясні страви', en: 'Meat dishes' },
  'Рыба и морепродукты': { uk: 'Риба та морепродукти', en: 'Fish & seafood' },
  'Рыбные блюда': { uk: 'Рибні страви', en: 'Fish dishes' },
  'Овощи': { uk: 'Овочі', en: 'Vegetables' },
  'Овощи · приготовленные': { uk: 'Овочі · приготовлені', en: 'Vegetables · cooked' },
  'Фрукты': { uk: 'Фрукти', en: 'Fruits' },
  'Сухофрукты': { uk: 'Сухофрукти', en: 'Dried fruit' },
  'Крупы и бобовые': { uk: 'Крупи та бобові', en: 'Grains & legumes' },
  'Крупы и хлеб': { uk: 'Крупи та хліб', en: 'Grains & bread' },
  'Бобовые': { uk: 'Бобові', en: 'Legumes' },
  'Супы': { uk: 'Супи', en: 'Soups' },
  'Салаты': { uk: 'Салати', en: 'Salads' },
  'Гарниры': { uk: 'Гарніри', en: 'Sides' },
  'Завтраки': { uk: 'Сніданки', en: 'Breakfasts' },
  'Готовые блюда': { uk: 'Готові страви', en: 'Ready meals' },
  'Домашние блюда': { uk: 'Домашні страви', en: 'Homemade dishes' },
  'Молочное': { uk: 'Молочне', en: 'Dairy' },
  'Колбасы': { uk: 'Ковбаси', en: 'Sausages' },
  'Напитки': { uk: 'Напої', en: 'Drinks' },
  'Соусы': { uk: 'Соуси', en: 'Sauces' },
  'Орехи': { uk: 'Горіхи', en: 'Nuts' },
  'Другое': { uk: 'Інше', en: 'Other' },
  'Своё': { uk: 'Своє', en: 'Custom' },
  'Тест': { uk: 'Тест', en: 'Test' },
  'Мои продукты': { uk: 'Мої продукти', en: 'My products' },
  'Общий каталог': { uk: 'Спільний каталог', en: 'Shared catalog' },
  'Каталог пользователей': { uk: 'Каталог користувачів', en: 'User catalog' },
  'Каталог': { uk: 'Каталог', en: 'Catalog' },
};

export function localizeCategory(category: string, language: Language): string {
  if (language === 'ru') return category;
  return CATEGORY_TRANSLATIONS[category]?.[language] ?? category;
}

/** Exposed for the completeness test so every declared category is covered. */
export const CATEGORY_KEYS = Object.keys(CATEGORY_TRANSLATIONS);
