import { describe, expect, it } from 'vitest';
import { formatNumber, translate } from '../i18n';
import {
  formatDurationSeconds,
  formatRepRange,
  formatReps,
  formatRestSeconds,
  formatRir,
  formatRpe,
  formatVolume,
  formatWeight,
} from './format';

const num = (value: number, options?: Intl.NumberFormatOptions) =>
  formatNumber('ru', value, options);
const t = (source: string, vars?: Record<string, string | number>) =>
  translate('ru', source, vars);

describe('workout NULL vs 0 formatting', () => {
  it('distinguishes null from 0 for weights and volumes', () => {
    expect(formatWeight(null, num, t)).toBe('—');
    expect(formatWeight(undefined, num, t)).toBe('—');
    expect(formatWeight(0, num, t)).toBe('0 кг');
    expect(formatWeight(82.5, num, t)).toContain('82,5');

    expect(formatVolume(null, num, t)).toBe('—');
    expect(formatVolume(0, num, t)).toBe('0 кг');
    expect(formatVolume(1250, num, t)).toContain('кг');
  });

  it('distinguishes null from 0 for reps and rep ranges', () => {
    expect(formatReps(null, num)).toBe('—');
    expect(formatReps(0, num)).toBe('0');
    expect(formatReps(12, num)).toBe('12');

    expect(formatRepRange(null, null, num)).toBe('—');
    expect(formatRepRange(8, 8, num)).toBe('8');
    expect(formatRepRange(8, 12, num)).toBe('8–12');
    expect(formatRepRange(6, null, num)).toBe('6+');
    expect(formatRepRange(null, 10, num)).toBe('≤10');
  });

  it('distinguishes null from 0 for RIR, RPE, rest, and duration', () => {
    expect(formatRir(null, num)).toBeNull();
    expect(formatRir(0, num)).toBe('RIR 0');
    expect(formatRir(2, num)).toBe('RIR 2');

    expect(formatRpe(null, num)).toBeNull();
    expect(formatRpe(8.5, num)).toBe('RPE 8,5');

    expect(formatRestSeconds(null, num, t)).toBe('—');
    expect(formatRestSeconds(0, num, t)).toBe('0 с');
    expect(formatRestSeconds(45, num, t)).toBe('45 с');
    expect(formatRestSeconds(90, num, t)).toBe('1 мин 30 с');
    expect(formatRestSeconds(120, num, t)).toBe('2 мин');

    expect(formatDurationSeconds(null, num, t)).toBe('—');
    expect(formatDurationSeconds(0, num, t)).toBe('0 с');
    expect(formatDurationSeconds(2700, num, t)).toBe('45 мин');
    expect(formatDurationSeconds(3900, num, t)).toBe('1 ч 5 мин');
  });
});
