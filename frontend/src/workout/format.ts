import type { Translator } from './labels';
import type { SessionDetail } from './types';

export type NumberFormatter = (value: number, options?: Intl.NumberFormatOptions) => string;

function isValidNumber(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

export function formatWeight(
  weight: number | null | undefined,
  formatNumber: NumberFormatter,
  t: Translator,
): string {
  if (!isValidNumber(weight)) return '—';
  return t('{value} кг', {
    value: formatNumber(weight, { maximumFractionDigits: 2 }),
  });
}

export function formatReps(
  reps: number | null | undefined,
  formatNumber: NumberFormatter,
): string {
  if (!isValidNumber(reps)) return '—';
  return formatNumber(reps);
}

export function formatRepRange(
  min: number | null | undefined,
  max: number | null | undefined,
  formatNumber: NumberFormatter,
): string {
  const hasMin = isValidNumber(min);
  const hasMax = isValidNumber(max);
  if (!hasMin && !hasMax) return '—';
  if (hasMin && hasMax) {
    if (min === max) return formatNumber(min);
    return `${formatNumber(min)}–${formatNumber(max)}`;
  }
  if (hasMin) return `${formatNumber(min)}+`;
  return `≤${formatNumber(max as number)}`;
}

export function formatRir(
  rir: number | null | undefined,
  formatNumber: NumberFormatter,
): string | null {
  if (!isValidNumber(rir)) return null;
  return `RIR ${formatNumber(rir)}`;
}

export function formatRpe(
  rpe: number | null | undefined,
  formatNumber: NumberFormatter,
): string | null {
  if (!isValidNumber(rpe)) return null;
  return `RPE ${formatNumber(rpe, { maximumFractionDigits: 1 })}`;
}

export function formatRestSeconds(
  seconds: number | null | undefined,
  formatNumber: NumberFormatter,
  t: Translator,
): string {
  if (!isValidNumber(seconds)) return '—';
  const safeSeconds = Math.max(0, Math.round(seconds));
  if (safeSeconds < 60) {
    return t('{value} с', { value: formatNumber(safeSeconds) });
  }
  const minutes = Math.floor(safeSeconds / 60);
  const remSeconds = safeSeconds % 60;
  if (remSeconds === 0) {
    return t('{minutes} мин', { minutes: formatNumber(minutes) });
  }
  return t('{minutes} мин {seconds} с', {
    minutes: formatNumber(minutes),
    seconds: formatNumber(remSeconds),
  });
}

export function formatDurationSeconds(
  seconds: number | null | undefined,
  formatNumber: NumberFormatter,
  t: Translator,
): string {
  if (!isValidNumber(seconds)) return '—';
  const safeSeconds = Math.max(0, Math.round(seconds));
  if (safeSeconds < 60) {
    return t('{value} с', { value: formatNumber(safeSeconds) });
  }
  const totalMinutes = Math.floor(safeSeconds / 60);
  if (totalMinutes < 60) {
    return t('{minutes} мин', { minutes: formatNumber(totalMinutes) });
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (remMinutes === 0) {
    return t('{hours} ч', { hours: formatNumber(hours) });
  }
  return t('{hours} ч {minutes} мин', {
    hours: formatNumber(hours),
    minutes: formatNumber(remMinutes),
  });
}

export function formatVolume(
  volume: number | null | undefined,
  formatNumber: NumberFormatter,
  t: Translator,
): string {
  if (!isValidNumber(volume)) return '—';
  const rounded = Math.round(volume * 10) / 10;
  return t('{value} кг', {
    value: formatNumber(rounded, { maximumFractionDigits: 1 }),
  });
}

export interface VolumeSummaryInput {
  volume: number | null | undefined;
  /** Number of working (or completed working) sets in this aggregate. */
  totalSets: number;
  /** Number of those sets with missing (NULL) weight or reps. */
  unknownSets: number;
}

export interface FormattedVolumeSummary {
  /** Formatted volume string, or '—' when all sets in the aggregate have unknown weight. */
  text: string;
  /** True when at least one set in the aggregate has unknown weight. */
  isIncomplete: boolean;
  /** True when every set in the aggregate (> 0) has unknown weight. */
  isFullyUnknown: boolean;
  /** Clamped non-negative count of sets with unknown weight. */
  unknownSets: number;
}

/**
 * Formats an aggregated volume while preserving the distinction between an
 * explicit 0 kg load and missing (NULL) weights tracked via `unknownSets`.
 */
export function formatVolumeSummary(
  input: VolumeSummaryInput,
  formatNumber: NumberFormatter,
  t: Translator,
): FormattedVolumeSummary {
  const safeTotal = isValidNumber(input.totalSets) ? Math.max(0, Math.trunc(input.totalSets)) : 0;
  const safeUnknown = isValidNumber(input.unknownSets)
    ? Math.max(0, Math.trunc(input.unknownSets))
    : 0;
  const isIncomplete = safeUnknown > 0;
  const isFullyUnknown = safeUnknown > 0 && (safeTotal === 0 || safeUnknown >= safeTotal);

  if (isFullyUnknown || !isValidNumber(input.volume)) {
    return {
      text: '—',
      isIncomplete,
      isFullyUnknown,
      unknownSets: safeUnknown,
    };
  }

  return {
    text: formatVolume(input.volume, formatNumber, t),
    isIncomplete,
    isFullyUnknown: false,
    unknownSets: safeUnknown,
  };
}

/**
 * Formats `planned_volume` for a `SessionDetail` using its loaded sets so that
 * working sets with `target_weight === null` (or missing `target_reps_min`)
 * are not masked as 0 kg, while warmup sets are excluded.
 */
export function formatSessionPlannedVolume(
  session: Pick<SessionDetail, 'planned_volume' | 'exercises'>,
  formatNumber: NumberFormatter,
  t: Translator,
): FormattedVolumeSummary {
  let workingSets = 0;
  let unknownSets = 0;
  for (const exercise of session.exercises) {
    for (const setItem of exercise.sets) {
      if (setItem.set_type === 'warmup') continue;
      workingSets += 1;
      if (setItem.target_weight === null || setItem.target_reps_min === null) {
        unknownSets += 1;
      }
    }
  }
  return formatVolumeSummary(
    {
      volume: session.planned_volume,
      totalSets: workingSets,
      unknownSets,
    },
    formatNumber,
    t,
  );
}
