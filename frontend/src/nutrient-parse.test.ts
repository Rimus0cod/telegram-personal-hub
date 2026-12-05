import { describe, expect, it } from 'vitest';
import { parseNutrient } from './nutrient-parse';

describe('parseNutrient', () => {
  it('keeps empty and whitespace inputs as unknown (empty), not zero', () => {
    expect(parseNutrient('')).toEqual({ kind: 'empty' });
    expect(parseNutrient('   ')).toEqual({ kind: 'empty' });
    expect(parseNutrient(null)).toEqual({ kind: 'empty' });
    expect(parseNutrient(undefined)).toEqual({ kind: 'empty' });
  });

  it('keeps an explicit zero distinct from an empty field', () => {
    expect(parseNutrient('0')).toEqual({ kind: 'value', value: 0 });
    expect(parseNutrient('0.0')).toEqual({ kind: 'value', value: 0 });
  });

  it('accepts whole and decimal positive values', () => {
    expect(parseNutrient('5')).toEqual({ kind: 'value', value: 5 });
    expect(parseNutrient('12.5')).toEqual({ kind: 'value', value: 12.5 });
    expect(parseNutrient('.5')).toEqual({ kind: 'value', value: 0.5 });
    expect(parseNutrient(42)).toEqual({ kind: 'value', value: 42 });
  });

  it('rejects negative values', () => {
    expect(parseNutrient('-1')).toEqual({ kind: 'invalid' });
    expect(parseNutrient('-0.5')).toEqual({ kind: 'invalid' });
  });

  it('rejects non-numeric and malformed input', () => {
    expect(parseNutrient('abc')).toEqual({ kind: 'invalid' });
    expect(parseNutrient('12abc')).toEqual({ kind: 'invalid' });
    expect(parseNutrient('1.2.3')).toEqual({ kind: 'invalid' });
    expect(parseNutrient('1e3')).toEqual({ kind: 'invalid' });
  });

  it('rejects NaN and Infinity-like input', () => {
    expect(parseNutrient('NaN')).toEqual({ kind: 'invalid' });
    expect(parseNutrient('Infinity')).toEqual({ kind: 'invalid' });
    expect(parseNutrient('-Infinity')).toEqual({ kind: 'invalid' });
  });
});
