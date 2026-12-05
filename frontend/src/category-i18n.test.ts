import { describe, expect, it } from 'vitest';
import { CATEGORY_KEYS, CATEGORY_TRANSLATIONS, localizeCategory } from './category-i18n';

describe('category localization', () => {
  it('translates known categories', () => {
    expect(localizeCategory('Овощи', 'uk')).toBe('Овочі');
    expect(localizeCategory('Овощи', 'en')).toBe('Vegetables');
    expect(localizeCategory('Мясо', 'uk')).toBe('М’ясо');
    expect(localizeCategory('Мои продукты', 'en')).toBe('My products');
  });

  it('keeps Russian labels for the Russian interface', () => {
    expect(localizeCategory('Овощи', 'ru')).toBe('Овощи');
    expect(localizeCategory('Общий каталог', 'ru')).toBe('Общий каталог');
  });

  it('falls back to the stored value for unknown categories', () => {
    expect(localizeCategory('Новая категория', 'uk')).toBe('Новая категория');
    expect(localizeCategory('Новая категория', 'en')).toBe('Новая категория');
    expect(localizeCategory('', 'en')).toBe('');
  });

  it('declares non-empty translations for every known category', () => {
    expect(CATEGORY_KEYS.length).toBeGreaterThan(0);
    for (const key of CATEGORY_KEYS) {
      expect(CATEGORY_TRANSLATIONS[key].uk.trim(), `uk:${key}`).not.toBe('');
      expect(CATEGORY_TRANSLATIONS[key].en.trim(), `en:${key}`).not.toBe('');
    }
  });
});
