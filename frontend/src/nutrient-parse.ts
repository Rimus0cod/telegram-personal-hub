/**
 * Parse a single nutrient field entered by the user.
 *
 * The critical rule: an empty field means "unknown" (NULL), never zero.
 * `Number("")` and `Number("   ")` are both `0` in JavaScript, so inputs must be
 * checked before numeric conversion to keep "0" (known zero) and "" (unknown)
 * distinct.
 */

export type NutrientParse =
  | { kind: 'empty' }
  | { kind: 'invalid' }
  | { kind: 'value'; value: number };

// Strict decimal: optional sign, digits with an optional fraction. This rejects
// scientific notation ("1e3"), hex ("0x1A"), "Infinity", "NaN" and any junk,
// while still allowing "12", "12.5" and ".5". Negative values are rejected here
// as invalid rather than passed through.
const DECIMAL_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

export function parseNutrient(input: unknown): NutrientParse {
  if (input === null || input === undefined) return { kind: 'empty' };
  const text = String(input).trim();
  if (text === '') return { kind: 'empty' };
  if (!DECIMAL_RE.test(text)) return { kind: 'invalid' };
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) return { kind: 'invalid' };
  return { kind: 'value', value };
}
