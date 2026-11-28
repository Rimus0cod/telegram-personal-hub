import { describe, expect, it } from 'vitest';
import { resolveCatalogLanguage } from './catalog-language';

describe('resolveCatalogLanguage', () => {
  it('prefers Telegram user locale over the browser locale', () => {
    expect(resolveCatalogLanguage('uk', 'ru-RU')).toBe('uk');
    expect(resolveCatalogLanguage('ru', 'uk-UA')).toBe('ru');
  });

  it('normalizes region and underscore locale codes', () => {
    expect(resolveCatalogLanguage('uk-UA', 'en-US')).toBe('uk');
    expect(resolveCatalogLanguage('ru_RU', 'en-US')).toBe('ru');
  });

  it('falls back to the browser when Telegram has an unsupported locale', () => {
    expect(resolveCatalogLanguage('pl', 'uk-UA')).toBe('uk');
  });

  it('never switches the Russian/Ukrainian interface to English names', () => {
    expect(resolveCatalogLanguage(undefined, 'en-GB')).toBe('ru');
    expect(resolveCatalogLanguage('en', 'en-US')).toBe('ru');
  });

  it('defaults to Russian when neither locale is supported', () => {
    expect(resolveCatalogLanguage('de', 'pl-PL')).toBe('ru');
  });
});
