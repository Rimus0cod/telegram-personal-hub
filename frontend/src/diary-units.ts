import type { Language } from './i18n';

/**
 * Localize the unit inside stored diary ingredient text at render time.
 *
 * Ingredient strings are stored as e.g. "Куриная грудка — 100 г". They are never
 * rewritten. Only the standalone unit after a number is converted (`г` → `g`),
 * so a letter `г` inside a product name (e.g. "Гречка") is left untouched.
 */
export function localizeIngredientUnits(text: string, language: Language): string {
  if (!text || language !== 'en') return text;
  return text.replace(/(\d(?:[.,]\d+)?)\s*г(?=$|[\s,;.:)])/g, '$1 g');
}
