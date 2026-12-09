import type { ProgramDetail, ProgramWeek, ScheduleEntry } from './types';

/**
 * Pure Gregorian calendar date (1-based month and day), strictly separated
 * from wall-clock timestamps and timezone offsets.
 */
export interface CalendarDate {
  year: number;
  month: number;
  day: number;
}

export interface ScheduleCalcOptions {
  /** Optional IANA timezone (e.g. 'Europe/Kyiv', 'America/New_York'). Defaults to local device timezone. */
  timeZone?: string;
}

export type ProgramSchedulePhase =
  | 'unscheduled'
  | 'before_start'
  | 'in_progress'
  | 'completed';

export interface ProgramScheduleState {
  phase: ProgramSchedulePhase;
  today: string;
  startDate: string | null;
  hasStarted: boolean;
  currentWeekNumber: number | null;
  daysUntilStart: number;
}

export interface NextScheduledWorkout {
  programId: number;
  programName: string;
  week: ProgramWeek;
  entry: ScheduleEntry;
  isToday: boolean;
  scheduledDate: string;
  programStartDate: string | null;
  isBeforeProgramStart: boolean;
  daysUntilWorkout: number;
  daysUntilProgramStart: number;
}

const MS_PER_UTC_DAY = 86_400_000;

export function parseCalendarDate(dateStr: string | null | undefined): CalendarDate | null {
  if (typeof dateStr !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;

  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() + 1 !== month ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

export function formatCalendarDate(date: CalendarDate): string {
  const yyyy = String(date.year).padStart(4, '0');
  const mm = String(date.month).padStart(2, '0');
  const dd = String(date.day).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Converts a CalendarDate to a UTC epoch-day integer.
 * Because UTC has no DST transitions, Date.UTC(y, m - 1, d) / 86_400_000 is
 * an exact integer for every calendar date.
 */
export function toEpochDay(date: CalendarDate): number {
  return Math.round(Date.UTC(date.year, date.month - 1, date.day) / MS_PER_UTC_DAY);
}

/**
 * Exact integer calendar-day difference (target - base), immune to DST
 * 23-hour / 25-hour local days and timezone offset changes.
 */
export function diffCalendarDays(target: CalendarDate, base: CalendarDate): number {
  return toEpochDay(target) - toEpochDay(base);
}

/**
 * Pure Gregorian calendar day addition without +24h timestamp drift.
 */
export function addCalendarDays(date: CalendarDate, deltaDays: number): CalendarDate {
  const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day + Math.trunc(deltaDays)));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/**
 * ISO-8601 day of week for a CalendarDate: 1 = Monday .. 7 = Sunday.
 */
export function calendarIsoWeekday(date: CalendarDate): number {
  const utcDay = new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay();
  return utcDay === 0 ? 7 : utcDay;
}

/**
 * Extracts the user's current calendar date from an instant `now` in the given
 * IANA timezone (or device local timezone when omitted).
 */
export function getTodayCalendarDate(
  now: Date = new Date(),
  timeZone?: string,
): CalendarDate {
  if (timeZone) {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);

    const year = Number(parts.find((part) => part.type === 'year')?.value);
    const month = Number(parts.find((part) => part.type === 'month')?.value);
    const day = Number(parts.find((part) => part.type === 'day')?.value);
    if (Number.isFinite(year) && Number.isFinite(month) && Number.isFinite(day)) {
      return { year, month, day };
    }
  }

  return {
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    day: now.getDate(),
  };
}

/**
 * Safe local midday Date for display formatting (`Intl.DateTimeFormat`) so
 * a pure YYYY-MM-DD date never shifts to the previous day in UTC-negative zones.
 */
export function calendarDateToLocalMidday(
  value: CalendarDate | string | null | undefined,
): Date | null {
  const parsed = typeof value === 'string' ? parseCalendarDate(value) : value;
  if (!parsed) return null;
  return new Date(parsed.year, parsed.month - 1, parsed.day, 12, 0, 0, 0);
}

function sortEntries(entries: ScheduleEntry[]): ScheduleEntry[] {
  return [...entries].sort(
    (a, b) => a.day_of_week - b.day_of_week || a.sort_order - b.sort_order || a.id - b.id,
  );
}

/**
 * Computes the concrete calendar date of `(weekNumber, entryDayOfWeek)` for a
 * program starting on `startDate`. Each 7-day program week `[startDate + 7*(W-1), startDate + 7*W - 1]`
 * contains each ISO weekday 1..7 exactly once at offset `(entryDayOfWeek - startIso + 7) % 7`.
 */
export function resolveScheduledEntryDate(
  startDate: CalendarDate,
  weekNumber: number,
  entryDayOfWeek: number,
): CalendarDate {
  const startIso = calendarIsoWeekday(startDate);
  const offsetWithinWeek = (((entryDayOfWeek - startIso) % 7) + 7) % 7;
  return addCalendarDays(startDate, (weekNumber - 1) * 7 + offsetWithinWeek);
}

export function resolveProgramScheduleState(
  program: Pick<ProgramDetail, 'start_date' | 'duration_weeks'> | null | undefined,
  now: Date = new Date(),
  options: ScheduleCalcOptions = {},
): ProgramScheduleState | null {
  if (!program) return null;
  const today = getTodayCalendarDate(now, options.timeZone);
  const todayIsoStr = formatCalendarDate(today);

  if (!program.start_date) {
    return {
      phase: 'unscheduled',
      today: todayIsoStr,
      startDate: null,
      hasStarted: true,
      currentWeekNumber: null,
      daysUntilStart: 0,
    };
  }

  const startDate = parseCalendarDate(program.start_date);
  if (!startDate) {
    return {
      phase: 'unscheduled',
      today: todayIsoStr,
      startDate: null,
      hasStarted: false,
      currentWeekNumber: null,
      daysUntilStart: 0,
    };
  }

  const startIsoStr = formatCalendarDate(startDate);
  const daysSinceStart = diffCalendarDays(today, startDate);

  if (daysSinceStart < 0) {
    return {
      phase: 'before_start',
      today: todayIsoStr,
      startDate: startIsoStr,
      hasStarted: false,
      currentWeekNumber: null,
      daysUntilStart: -daysSinceStart,
    };
  }

  const totalProgramDays = Math.max(1, program.duration_weeks) * 7;
  if (daysSinceStart >= totalProgramDays) {
    return {
      phase: 'completed',
      today: todayIsoStr,
      startDate: startIsoStr,
      hasStarted: true,
      currentWeekNumber: null,
      daysUntilStart: 0,
    };
  }

  return {
    phase: 'in_progress',
    today: todayIsoStr,
    startDate: startIsoStr,
    hasStarted: true,
    currentWeekNumber: Math.floor(daysSinceStart / 7) + 1,
    daysUntilStart: 0,
  };
}

/**
 * Picks the nearest scheduled workout from a program's weeks/schedule using
 * pure calendar arithmetic (DST-safe and future-start-aware).
 */
export function findNextScheduledWorkout(
  program: ProgramDetail | null | undefined,
  now: Date = new Date(),
  options: ScheduleCalcOptions = {},
): NextScheduledWorkout | null {
  if (!program || program.weeks.length === 0) return null;

  const maxWeek = Math.max(1, program.duration_weeks);
  const weeksWithEntries = [...program.weeks]
    .filter((week) => week.week_number >= 1 && week.week_number <= maxWeek)
    .sort((a, b) => a.week_number - b.week_number)
    .map((week) => ({ week, entries: sortEntries(week.schedule) }))
    .filter((item) => item.entries.length > 0);

  if (weeksWithEntries.length === 0) return null;

  const today = getTodayCalendarDate(now, options.timeZone);
  const todayIso = calendarIsoWeekday(today);

  if (program.start_date !== null && program.start_date !== '') {
    const startDate = parseCalendarDate(program.start_date);
    if (!startDate) return null;

    const daysSinceStart = diffCalendarDays(today, startDate);
    const isBeforeProgramStart = daysSinceStart < 0;
    const daysUntilProgramStart = isBeforeProgramStart ? -daysSinceStart : 0;
    const programStartDateStr = formatCalendarDate(startDate);

    interface DatedCandidate {
      week: ProgramWeek;
      entry: ScheduleEntry;
      date: CalendarDate;
      epochDay: number;
    }

    const candidates: DatedCandidate[] = [];
    for (const { week, entries } of weeksWithEntries) {
      for (const entry of entries) {
        if (entry.day_of_week < 1 || entry.day_of_week > 7) continue;
        const date = resolveScheduledEntryDate(startDate, week.week_number, entry.day_of_week);
        candidates.push({
          week,
          entry,
          date,
          epochDay: toEpochDay(date),
        });
      }
    }

    candidates.sort(
      (a, b) =>
        a.epochDay - b.epochDay ||
        a.entry.sort_order - b.entry.sort_order ||
        a.entry.id - b.entry.id,
    );

    const todayEpoch = toEpochDay(today);
    const nextCandidate = candidates.find((candidate) => candidate.epochDay >= todayEpoch);
    if (!nextCandidate) {
      // All scheduled dates of this dated program are already in the past.
      return null;
    }

    const daysUntilWorkout = nextCandidate.epochDay - todayEpoch;
    return {
      programId: program.id,
      programName: program.name,
      week: nextCandidate.week,
      entry: nextCandidate.entry,
      isToday: !isBeforeProgramStart && daysUntilWorkout === 0,
      scheduledDate: formatCalendarDate(nextCandidate.date),
      programStartDate: programStartDateStr,
      isBeforeProgramStart,
      daysUntilWorkout,
      daysUntilProgramStart,
    };
  }

  // Undated program (`start_date === null`): pick nearest upcoming weekday in the first scheduled week.
  const firstWeek = weeksWithEntries[0];
  const upcoming = firstWeek.entries.find((entry) => entry.day_of_week >= todayIso);
  const picked = upcoming ?? firstWeek.entries[0];
  const daysUntilWorkout = upcoming
    ? picked.day_of_week - todayIso
    : 7 - todayIso + picked.day_of_week;
  const scheduledDate = formatCalendarDate(addCalendarDays(today, daysUntilWorkout));

  return {
    programId: program.id,
    programName: program.name,
    week: firstWeek.week,
    entry: picked,
    isToday: daysUntilWorkout === 0,
    scheduledDate,
    programStartDate: null,
    isBeforeProgramStart: false,
    daysUntilWorkout,
    daysUntilProgramStart: 0,
  };
}
