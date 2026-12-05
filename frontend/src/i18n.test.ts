import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LANGUAGE,
  formatDate,
  formatIssueParams,
  formatNumber,
  loadSavedLanguage,
  normalizeLanguage,
  resolveLanguage,
  saveLanguage,
  translate,
  type Language,
} from './i18n';

describe('normalizeLanguage', () => {
  it.each([
    ['uk', 'uk'],
    ['uk-UA', 'uk'],
    ['ru', 'ru'],
    ['ru-RU', 'ru'],
    ['en', 'en'],
    ['en-US', 'en'],
    ['en-GB', 'en'],
    ['RU_ru', 'ru'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeLanguage(input)).toBe(expected as Language);
  });

  it('returns null for unsupported and empty locales', () => {
    expect(normalizeLanguage('pl')).toBeNull();
    expect(normalizeLanguage('de-DE')).toBeNull();
    expect(normalizeLanguage('')).toBeNull();
    expect(normalizeLanguage(undefined)).toBeNull();
  });
});

describe('resolveLanguage precedence', () => {
  it('lets a saved preference win over Telegram', () => {
    expect(resolveLanguage('uk', 'ru')).toBe('uk');
    expect(resolveLanguage('ru', 'uk')).toBe('ru');
    expect(resolveLanguage('en', 'uk')).toBe('en');
  });

  it('uses Telegram when nothing is saved', () => {
    expect(resolveLanguage(undefined, 'ru-RU')).toBe('ru');
    expect(resolveLanguage(null, 'en')).toBe('en');
    expect(resolveLanguage('pl', 'uk-UA')).toBe('uk');
  });

  it('falls back to Ukrainian for unsupported or missing locales', () => {
    expect(resolveLanguage(undefined, 'pl')).toBe('uk');
    expect(resolveLanguage(undefined, undefined)).toBe('uk');
    expect(resolveLanguage('de', 'fr')).toBe('uk');
  });

  it('defaults to Ukrainian', () => {
    expect(DEFAULT_LANGUAGE).toBe('uk');
  });
});

describe('language persistence', () => {
  function memoryStorage() {
    const map = new Map<string, string>();
    return {
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => void map.set(key, value),
      removeItem: (key: string) => void map.delete(key),
    } as unknown as Storage;
  }

  it('saves and reloads the selected language', () => {
    const storage = memoryStorage();
    saveLanguage('en', storage);
    expect(loadSavedLanguage(storage)).toBe('en');
    saveLanguage('uk', storage);
    expect(loadSavedLanguage(storage)).toBe('uk');
  });
});

describe('translate', () => {
  it('keeps the Russian source unchanged', () => {
    expect(translate('ru', 'Задачи')).toBe('Задачи');
  });

  it('translates to Ukrainian and English', () => {
    expect(translate('uk', 'Задачи')).toBe('Завдання');
    expect(translate('en', 'Задачи')).toBe('Tasks');
    expect(translate('uk', 'Питание')).toBe('Харчування');
  });

  it('interpolates variables', () => {
    expect(translate('uk', 'Привет, {name}', { name: 'Оля' })).toBe('Привіт, Оля');
    expect(translate('en', 'Фокус · {minutes} мин', { minutes: 25 })).toBe('Focus · 25 min');
  });

  it('falls back to the source for unknown keys', () => {
    expect(translate('uk', 'Unknown key')).toBe('Unknown key');
  });
});

describe('locale-aware formatting', () => {
  it('formats numbers with locale-specific separators', () => {
    expect(formatNumber('en', 1234.5)).toBe('1,234.5');
    expect(formatNumber('uk', 1234.5)).toMatch(/^1[\s\u00a0\u202f]234,5$/);
    expect(formatNumber('ru', 1234.5)).toMatch(/^1[\s\u00a0\u202f]234,5$/);
  });

  it('formats the same date differently per locale', () => {
    const date = new Date(Date.UTC(2026, 0, 15, 12, 0, 0));
    const ukrainian = formatDate('uk', date, { day: 'numeric', month: 'long' });
    const english = formatDate('en', date, { day: 'numeric', month: 'long' });
    expect(ukrainian).not.toBe(english);
    expect(english).toContain('January');
  });
});

describe('validation messages', () => {
  it('localizes validation keys in every language with parameters', () => {
    expect(translate('ru', 'nutrition.validation.proteinInvalid', { max: '1 000' }))
      .toBe('Цель по белкам: целое число от 0 до 1 000.');
    expect(translate('uk', 'nutrition.validation.proteinInvalid', { max: '1 000' }))
      .toBe('Ціль за білками: ціле число від 0 до 1 000.');
    expect(translate('en', 'nutrition.validation.proteinInvalid', { max: '1,000' }))
      .toBe('Protein goal: a whole number from 0 to 1,000.');
  });

  it('formats numeric issue params with the active locale', () => {
    expect(formatIssueParams('en', { max: 1000, total: 90.5 }))
      .toEqual({ max: '1,000', total: '90.5' });
    expect(String(formatIssueParams('uk', { max: 1000 })!.max))
      .toMatch(/^1[\s\u00a0\u202f]000$/);
    expect(formatIssueParams('en', undefined)).toBeUndefined();
  });
});
