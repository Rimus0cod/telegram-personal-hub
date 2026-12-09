import { describe, expect, it } from 'vitest';
import { formatNumber, translate } from '../i18n';
import {
  formatDurationSeconds,
  formatRepRange,
  formatReps,
  formatRestSeconds,
  formatRir,
  formatRpe,
  formatSessionPlannedVolume,
  formatVolume,
  formatVolumeSummary,
  formatWeight,
} from './format';
import type { SessionSet } from './types';

function makeSet(overrides: Partial<SessionSet> = {}): SessionSet {
  return {
    id: 1,
    set_number: 1,
    set_type: 'working',
    target_reps_min: 10,
    target_reps_max: 10,
    target_weight: 50,
    target_rir: null,
    target_rpe: null,
    actual_reps: null,
    actual_weight: null,
    actual_rir: null,
    actual_rpe: null,
    completed: false,
    completed_at: null,
    rest_seconds: null,
    notes: null,
    ...overrides,
  };
}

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

  it('distinguishes explicit 0 kg from fully unknown and partially unknown volume', () => {
    // Explicit 0 kg (e.g. bodyweight sets with weight = 0): stays '0 кг'
    expect(
      formatVolumeSummary({ volume: 0, totalSets: 3, unknownSets: 0 }, num, t),
    ).toEqual({
      text: '0 кг',
      isIncomplete: false,
      isFullyUnknown: false,
      unknownSets: 0,
    });

    // All sets have NULL weight: never rendered as '0 кг'
    expect(
      formatVolumeSummary({ volume: 0, totalSets: 3, unknownSets: 3 }, num, t),
    ).toEqual({
      text: '—',
      isIncomplete: true,
      isFullyUnknown: true,
      unknownSets: 3,
    });

    // Partially known volume: renders known sum and flags incomplete
    expect(
      formatVolumeSummary({ volume: 800, totalSets: 3, unknownSets: 1 }, num, t),
    ).toEqual({
      text: '800 кг',
      isIncomplete: true,
      isFullyUnknown: false,
      unknownSets: 1,
    });

    // Empty (0 sets, 0 unknown): stays '0 кг', not incomplete
    expect(
      formatVolumeSummary({ volume: 0, totalSets: 0, unknownSets: 0 }, num, t),
    ).toEqual({
      text: '0 кг',
      isIncomplete: false,
      isFullyUnknown: false,
      unknownSets: 0,
    });
  });

  it('computes SessionDetail planned volume excluding warmup and distinguishing NULL from 0 kg (W103B3A-001)', () => {
    const ex = (sets: SessionSet[]) => [
      {
        id: 10,
        source_exercise_id: 1,
        exercise_name: 'Pull-ups',
        sort_order: 0,
        notes: null,
        status: 'pending',
        sets,
      },
    ];

    // All working weights NULL, warmup has weight -> '—' (warmup ignored)
    expect(
      formatSessionPlannedVolume(
        {
          planned_volume: 0,
          exercises: ex([
            makeSet({ id: 1, set_type: 'warmup', target_weight: 20, target_reps_min: 10 }),
            makeSet({ id: 2, set_type: 'working', target_weight: null, target_reps_min: 8 }),
            makeSet({ id: 3, set_type: 'working', target_weight: null, target_reps_min: 8 }),
          ]),
        },
        num,
        t,
      ),
    ).toEqual({
      text: '—',
      isIncomplete: true,
      isFullyUnknown: true,
      unknownSets: 2,
    });

    // Partial NULL working weight -> known volume + incomplete flag
    expect(
      formatSessionPlannedVolume(
        {
          planned_volume: 500,
          exercises: ex([
            makeSet({ id: 1, set_type: 'working', target_weight: 50, target_reps_min: 10 }),
            makeSet({ id: 2, set_type: 'working', target_weight: null, target_reps_min: 10 }),
          ]),
        },
        num,
        t,
      ),
    ).toEqual({
      text: '500 кг',
      isIncomplete: true,
      isFullyUnknown: false,
      unknownSets: 1,
    });

    // Explicit 0 kg working weight -> '0 кг', not incomplete
    expect(
      formatSessionPlannedVolume(
        {
          planned_volume: 0,
          exercises: ex([
            makeSet({ id: 1, set_type: 'working', target_weight: 0, target_reps_min: 10 }),
          ]),
        },
        num,
        t,
      ),
    ).toEqual({
      text: '0 кг',
      isIncomplete: false,
      isFullyUnknown: false,
      unknownSets: 0,
    });

    // Warmup with NULL weight does not mark known working sets as incomplete
    expect(
      formatSessionPlannedVolume(
        {
          planned_volume: 600,
          exercises: ex([
            makeSet({ id: 1, set_type: 'warmup', target_weight: null, target_reps_min: 10 }),
            makeSet({ id: 2, set_type: 'working', target_weight: 60, target_reps_min: 10 }),
          ]),
        },
        num,
        t,
      ),
    ).toEqual({
      text: '600 кг',
      isIncomplete: false,
      isFullyUnknown: false,
      unknownSets: 0,
    });

    // No exercises -> '0 кг', not confused with unknown weight
    expect(
      formatSessionPlannedVolume({ planned_volume: 0, exercises: [] }, num, t),
    ).toEqual({
      text: '0 кг',
      isIncomplete: false,
      isFullyUnknown: false,
      unknownSets: 0,
    });
  });

  it('renders grammatically neutral unknown-weight messages in RU, UK, and EN for count=1 and count>1 (W103B3A-003)', () => {
    const keys = [
      'Вес не указан (подходов без веса: {count}).',
      'Объём неполный · подходов без указанного веса: {count}.',
      'Плановый вес не указан (подходов без веса: {count}).',
      'Плановый объём неполный · подходов без указанного веса: {count}.',
    ] as const;

    for (const lang of ['ru', 'uk', 'en'] as const) {
      for (const key of keys) {
        const one = translate(lang, key, { count: 1 });
        const many = translate(lang, key, { count: 3 });
        expect(one).toContain('1');
        expect(many).toContain('3');
        expect(one).not.toContain('{count}');
        expect(many).not.toContain('{count}');
      }
      expect(translate(lang, 'Завершённых тренировок пока нет.')).toBeTruthy();
    }
    expect(translate('en', 'Вес не указан (подходов без веса: {count}).', { count: 1 })).toBe(
      'Weight not specified (sets without weight: 1).',
    );
    expect(translate('uk', 'Объём неполный · подходов без указанного веса: {count}.', { count: 1 })).toBe(
      'Обсяг неповний · підходів без указаної ваги: 1.',
    );
  });
});
