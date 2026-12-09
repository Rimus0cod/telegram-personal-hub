import { describe, expect, it } from 'vitest';
import { en, uk, validationEn, validationRu, validationUk } from './i18n-messages';
import { CATEGORY_TRANSLATIONS } from './category-i18n';
import { FOCUS_MODES } from './focus/modes';
import { WORKOUT_SECTIONS } from './workout/WorkoutHome';
import {
  DAY_OF_WEEK_LABELS,
  DAY_OF_WEEK_SHORT_LABELS,
  EQUIPMENT_LABELS,
  EXERCISE_SCOPE_LABELS,
  MOVEMENT_TYPE_LABELS,
  MUSCLE_GROUP_LABELS,
  PROGRAM_STATUS_LABELS,
  SESSION_EXERCISE_STATUS_LABELS,
  SESSION_STATUS_LABELS,
  SET_TYPE_LABELS,
  WEEK_TYPE_LABELS,
} from './workout/labels';

// Vite loads the component sources as raw strings, so the completeness check
// needs no Node-only imports and still runs under `tsc -b`.
const sources = import.meta.glob('./**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

const CYRILLIC = /[\u0400-\u04FF]/;

function usedKeys(): string[] {
  const keys = new Set<string>();
  const pattern = /\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g;
  for (const [path, text] of Object.entries(sources)) {
    if (/\.test\.(ts|tsx)$/.test(path)) continue;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      keys.add(match[2].replace(/\\'/g, "'").replace(/\\"/g, '"'));
    }
  }
  return [...keys];
}

/** Diagnostic strings returned by the Focus persistence layer. */
function persistenceMessages(): string[] {
  const text = sources['./focus/persistence.ts'] ?? '';
  const found = new Set<string>();
  for (const match of text.matchAll(/fail\('([^']+)'\)/g)) found.add(match[1]);
  for (const match of text.matchAll(/message:\s*'([^']+)'/g)) found.add(match[1]);
  return [...found];
}

describe('translation completeness', () => {
  it('has the same key set in Ukrainian and English', () => {
    expect(Object.keys(uk).sort()).toEqual(Object.keys(en).sort());
  });

  it('has no empty translations', () => {
    for (const [key, value] of Object.entries(uk)) {
      expect(value.trim(), `uk:${key}`).not.toBe('');
    }
    for (const [key, value] of Object.entries(en)) {
      expect(value.trim(), `en:${key}`).not.toBe('');
    }
  });

  it('uses Cyrillic Russian source strings as UI keys', () => {
    for (const key of [...Object.keys(uk), ...Object.keys(en)]) {
      expect(CYRILLIC.test(key), `non-Russian key: ${key}`).toBe(true);
    }
  });

  it('translates every literal t("...") used in the app', () => {
    const missing = usedKeys().filter((key) => !(key in uk) || !(key in en));
    expect(missing).toEqual([]);
  });

  it('covers every focus mode label', () => {
    for (const mode of FOCUS_MODES) {
      expect(uk[mode.label], `uk:${mode.label}`).toBeTruthy();
      expect(en[mode.label], `en:${mode.label}`).toBeTruthy();
    }
  });

  it('covers every Focus persistence diagnostic label', () => {
    const messages = persistenceMessages();
    expect(messages.length).toBeGreaterThan(0);
    for (const message of messages) {
      expect(uk[message], `uk:${message}`).toBeTruthy();
      expect(en[message], `en:${message}`).toBeTruthy();
    }
  });

  it('declares aligned, non-empty validation tables', () => {
    const keys = Object.keys(validationRu).sort();
    expect(keys).toEqual(Object.keys(validationUk).sort());
    expect(keys).toEqual(Object.keys(validationEn).sort());
    for (const table of [validationRu, validationUk, validationEn]) {
      for (const [key, value] of Object.entries(table)) {
        expect(value.trim(), `validation:${key}`).not.toBe('');
      }
    }
    expect(keys.length).toBeGreaterThan(0);
  });

  it('covers every declared category translation', () => {
    for (const [key, value] of Object.entries(CATEGORY_TRANSLATIONS)) {
      expect(value.uk.trim(), `uk:${key}`).not.toBe('');
      expect(value.en.trim(), `en:${key}`).not.toBe('');
    }
  });

  it('covers every Workout section label', () => {
    for (const section of WORKOUT_SECTIONS) {
      expect(uk[section.label], `uk:${section.label}`).toBeTruthy();
      expect(en[section.label], `en:${section.label}`).toBeTruthy();
    }
  });

  it('covers every Workout domain label map', () => {
    const maps = [
      MUSCLE_GROUP_LABELS,
      EQUIPMENT_LABELS,
      MOVEMENT_TYPE_LABELS,
      PROGRAM_STATUS_LABELS,
      WEEK_TYPE_LABELS,
      SET_TYPE_LABELS,
      SESSION_STATUS_LABELS,
      SESSION_EXERCISE_STATUS_LABELS,
      EXERCISE_SCOPE_LABELS,
      DAY_OF_WEEK_LABELS,
      DAY_OF_WEEK_SHORT_LABELS,
    ];
    for (const map of maps) {
      for (const label of Object.values(map)) {
        expect(uk[label], `uk:${label}`).toBeTruthy();
        expect(en[label], `en:${label}`).toBeTruthy();
      }
    }
  });
});
