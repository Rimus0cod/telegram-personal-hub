import { describe, expect, it } from 'vitest';
import { localizeIngredientUnits } from './diary-units';

describe('diary ingredient unit localization', () => {
  const text = 'Куриная грудка — 100 г, Гречка — 150 г';

  it('keeps the Cyrillic unit for Russian and Ukrainian', () => {
    expect(localizeIngredientUnits(text, 'ru')).toBe(text);
    expect(localizeIngredientUnits(text, 'uk')).toBe(text);
  });

  it('converts the unit for English', () => {
    expect(localizeIngredientUnits(text, 'en')).toBe(
      'Куриная грудка — 100 g, Гречка — 150 g',
    );
    expect(localizeIngredientUnits('Творог — 50 г', 'en')).toBe('Творог — 50 g');
  });

  it('does not touch a letter г inside a product name', () => {
    expect(localizeIngredientUnits('Гречка', 'en')).toBe('Гречка');
    expect(localizeIngredientUnits('Говядина', 'en')).toBe('Говядина');
    expect(localizeIngredientUnits('Творог', 'en')).toBe('Творог');
  });

  it('handles decimals and empty input', () => {
    expect(localizeIngredientUnits('1.5 г', 'en')).toBe('1.5 g');
    expect(localizeIngredientUnits('', 'en')).toBe('');
    expect(localizeIngredientUnits(text, 'en')).not.toContain('100 г');
    expect(localizeIngredientUnits(text, 'en')).not.toContain('150 г');
  });
});
