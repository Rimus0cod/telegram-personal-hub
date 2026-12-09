import type { Translator } from './labels';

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
