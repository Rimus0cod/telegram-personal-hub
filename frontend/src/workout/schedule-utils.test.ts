import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  calendarIsoWeekday,
  diffCalendarDays,
  findNextScheduledWorkout,
  formatCalendarDate,
  getTodayCalendarDate,
  parseCalendarDate,
  resolveProgramScheduleState,
  resolveScheduledEntryDate,
} from './schedule-utils';
import type { ProgramDetail, ScheduleEntry } from './types';

function makeEntry(id: number, day: number, title: string): ScheduleEntry {
  return {
    id,
    day_of_week: day,
    template_id: null,
    template_name: null,
    title,
    notes: null,
    sort_order: 0,
    exercise_count: 3,
    planned_sets: 9,
    working_sets: 9,
    planned_volume: 1000,
    unknown_weight_sets: 0,
  };
}

function makeProgram(overrides: Partial<ProgramDetail> = {}): ProgramDetail {
  return {
    id: 1,
    name: 'Upper/Lower',
    description: null,
    goal: 'hypertrophy',
    duration_weeks: 4,
    start_date: null,
    status: 'active',
    weeks_count: 2,
    created_at: '2026-12-01T00:00:00Z',
    updated_at: '2026-12-01T00:00:00Z',
    weeks: [],
    ...overrides,
  };
}

describe('calendar date primitives (DST, leap year, month/year boundaries)', () => {
  it('validates leap-year dates and rejects invalid Feb 29 and malformed date strings', () => {
    expect(parseCalendarDate('2024-02-29')).toEqual({ year: 2024, month: 2, day: 29 });
    expect(parseCalendarDate('2000-02-29')).toEqual({ year: 2000, month: 2, day: 29 });
    expect(parseCalendarDate('2026-02-29')).toBeNull();
    expect(parseCalendarDate('1900-02-29')).toBeNull();
    expect(parseCalendarDate('2026-13-01')).toBeNull();
    expect(parseCalendarDate('2026-3-5')).toBeNull();
    expect(parseCalendarDate('2026-03-05T00:00:00Z')).toBeNull();
    expect(parseCalendarDate('')).toBeNull();
    expect(parseCalendarDate(null)).toBeNull();
    expect(parseCalendarDate(undefined)).toBeNull();
  });

  it('supports negative addCalendarDays offsets and negative diffCalendarDays', () => {
    const afterLeap = parseCalendarDate('2024-03-04')!;
    const beforeLeap = addCalendarDays(afterLeap, -7);
    expect(formatCalendarDate(beforeLeap)).toBe('2024-02-26');
    expect(diffCalendarDays(beforeLeap, afterLeap)).toBe(-7);

    const afterNonLeap = parseCalendarDate('2026-03-02')!;
    const beforeNonLeap = addCalendarDays(afterNonLeap, -7);
    expect(formatCalendarDate(beforeNonLeap)).toBe('2026-02-23');
    expect(diffCalendarDays(beforeNonLeap, afterNonLeap)).toBe(-7);

    const nextYear = parseCalendarDate('2027-01-04')!;
    const prevYear = addCalendarDays(nextYear, -7);
    expect(formatCalendarDate(prevYear)).toBe('2026-12-28');
    expect(diffCalendarDays(parseCalendarDate('2026-12-31')!, parseCalendarDate('2027-01-01')!)).toBe(
      -1,
    );
  });

  it('adds and diffs calendar days across leap year, end of month, and end of year', () => {
    const leapBase = parseCalendarDate('2024-02-26')!;
    const afterLeap = addCalendarDays(leapBase, 7);
    expect(formatCalendarDate(afterLeap)).toBe('2024-03-04');
    expect(diffCalendarDays(afterLeap, leapBase)).toBe(7);

    const nonLeapBase = parseCalendarDate('2026-02-23')!;
    const afterNonLeap = addCalendarDays(nonLeapBase, 7);
    expect(formatCalendarDate(afterNonLeap)).toBe('2026-03-02');
    expect(diffCalendarDays(afterNonLeap, nonLeapBase)).toBe(7);

    const yearEnd = parseCalendarDate('2026-12-28')!;
    const nextYear = addCalendarDays(yearEnd, 7);
    expect(formatCalendarDate(nextYear)).toBe('2027-01-04');
    expect(diffCalendarDays(nextYear, yearEnd)).toBe(7);
    expect(calendarIsoWeekday(parseCalendarDate('2026-12-31')!)).toBe(4);
    expect(calendarIsoWeekday(parseCalendarDate('2027-01-01')!)).toBe(5);
  });

  it('extracts distinct calendar dates across timezones and day boundaries for one UTC instant', () => {
    // 2026-03-29T22:30:00Z:
    // - America/New_York (EDT, UTC-4): 2026-03-29 18:30 (Sunday)
    // - UTC:                            2026-03-29 22:30 (Sunday)
    // - Europe/Kyiv (EEST, UTC+3):      2026-03-30 01:30 (Monday, after spring forward!)
    // - Asia/Tokyo (JST, UTC+9):        2026-03-30 07:30 (Monday)
    const instant = new Date('2026-03-29T22:30:00Z');
    expect(formatCalendarDate(getTodayCalendarDate(instant, 'America/New_York'))).toBe('2026-03-29');
    expect(formatCalendarDate(getTodayCalendarDate(instant, 'UTC'))).toBe('2026-03-29');
    expect(formatCalendarDate(getTodayCalendarDate(instant, 'Europe/Kyiv'))).toBe('2026-03-30');
    expect(formatCalendarDate(getTodayCalendarDate(instant, 'Asia/Tokyo'))).toBe('2026-03-30');
  });
});

describe('findNextScheduledWorkout & resolveProgramScheduleState', () => {
  it('returns null when program is missing or has no scheduled entries', () => {
    expect(findNextScheduledWorkout(null)).toBeNull();
    expect(
      findNextScheduledWorkout(
        makeProgram({
          weeks: [
            { id: 10, week_number: 1, name: null, week_type: 'normal', notes: null, schedule: [] },
          ],
        }),
      ),
    ).toBeNull();
  });

  it('handles DST spring forward in Europe/Kyiv (2026-03-29) without losing a day', () => {
    // Program starts Monday 2026-03-23. Europe/Kyiv springs forward on Sunday 2026-03-29.
    // On Monday 2026-03-30 00:10 EEST (2026-03-29T21:10:00Z), diff must be 7 days -> Week 2!
    const program = makeProgram({
      start_date: '2026-03-23',
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 1, 'W1 Mon'), makeEntry(102, 7, 'W1 Sun')],
        },
        {
          id: 2,
          week_number: 2,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(201, 1, 'W2 Mon')],
        },
      ],
    });

    const justAfterSpringForward = new Date('2026-03-29T21:10:00Z'); // 2026-03-30 00:10 Europe/Kyiv
    const state = resolveProgramScheduleState(program, justAfterSpringForward, {
      timeZone: 'Europe/Kyiv',
    });
    expect(state).toEqual({
      phase: 'in_progress',
      today: '2026-03-30',
      startDate: '2026-03-23',
      hasStarted: true,
      currentWeekNumber: 2,
      daysUntilStart: 0,
    });

    const next = findNextScheduledWorkout(program, justAfterSpringForward, {
      timeZone: 'Europe/Kyiv',
    });
    expect(next?.week.week_number).toBe(2);
    expect(next?.entry.id).toBe(201);
    expect(next?.scheduledDate).toBe('2026-03-30');
    expect(next?.isToday).toBe(true);
  });

  it('handles DST fall back in Europe/Kyiv (2026-10-25) and America/New_York (2026-11-01)', () => {
    // Europe/Kyiv falls back on Sunday 2026-10-25 (25-hour day).
    const kyivProgram = makeProgram({
      start_date: '2026-10-19', // Monday
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 7, 'W1 Sun')],
        },
        {
          id: 2,
          week_number: 2,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(201, 1, 'W2 Mon')],
        },
      ],
    });

    const sundayLate = new Date('2026-10-25T21:45:00Z'); // 2026-10-25 23:45 EET
    const mondayEarly = new Date('2026-10-25T22:05:00Z'); // 2026-10-26 00:05 EET

    const nextOnSunday = findNextScheduledWorkout(kyivProgram, sundayLate, {
      timeZone: 'Europe/Kyiv',
    });
    expect(nextOnSunday?.entry.id).toBe(101);
    expect(nextOnSunday?.scheduledDate).toBe('2026-10-25');
    expect(nextOnSunday?.isToday).toBe(true);

    const nextOnMonday = findNextScheduledWorkout(kyivProgram, mondayEarly, {
      timeZone: 'Europe/Kyiv',
    });
    expect(nextOnMonday?.week.week_number).toBe(2);
    expect(nextOnMonday?.entry.id).toBe(201);
    expect(nextOnMonday?.scheduledDate).toBe('2026-10-26');
    expect(nextOnMonday?.isToday).toBe(true);

    // America/New_York falls back on Sunday 2026-11-01.
    const nyProgram = makeProgram({
      start_date: '2026-10-26', // Monday
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 7, 'W1 Sun')],
        },
        {
          id: 2,
          week_number: 2,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(201, 1, 'W2 Mon')],
        },
      ],
    });
    const nyMondayMorning = new Date('2026-11-02T12:00:00Z'); // 2026-11-02 07:00 EST
    const nextNy = findNextScheduledWorkout(nyProgram, nyMondayMorning, {
      timeZone: 'America/New_York',
    });
    expect(nextNy?.week.week_number).toBe(2);
    expect(nextNy?.scheduledDate).toBe('2026-11-02');
    expect(nextNy?.isToday).toBe(true);
  });

  it('does not treat a future start_date program as already started and never skips early Week 1 days', () => {
    // Today is Thursday 2026-12-10 (ISO weekday 4).
    // Program starts Monday 2026-12-14 (4 days in the future).
    // Week 1 has Monday (1) and Friday (5). Previously `day_of_week >= todayIso (4)` skipped Monday!
    const now = new Date('2026-12-10T10:00:00Z');
    const program = makeProgram({
      start_date: '2026-12-14',
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 1, 'W1 Mon'), makeEntry(102, 5, 'W1 Fri')],
        },
      ],
    });

    const state = resolveProgramScheduleState(program, now, { timeZone: 'UTC' });
    expect(state).toEqual({
      phase: 'before_start',
      today: '2026-12-10',
      startDate: '2026-12-14',
      hasStarted: false,
      currentWeekNumber: null,
      daysUntilStart: 4,
    });

    const next = findNextScheduledWorkout(program, now, { timeZone: 'UTC' });
    expect(next?.week.week_number).toBe(1);
    expect(next?.entry.id).toBe(101);
    expect(next?.scheduledDate).toBe('2026-12-14');
    expect(next?.isBeforeProgramStart).toBe(true);
    expect(next?.isToday).toBe(false);
    expect(next?.daysUntilProgramStart).toBe(4);
    expect(next?.daysUntilWorkout).toBe(4);
  });

  it('never marks isToday=true when a future program starts on the same weekday next week', () => {
    // Today is Monday 2026-12-07; program starts Monday 2026-12-14.
    const now = new Date('2026-12-07T09:00:00Z');
    const program = makeProgram({
      start_date: '2026-12-14',
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 1, 'W1 Mon')],
        },
      ],
    });

    const next = findNextScheduledWorkout(program, now, { timeZone: 'UTC' });
    expect(next?.isBeforeProgramStart).toBe(true);
    expect(next?.isToday).toBe(false);
    expect(next?.scheduledDate).toBe('2026-12-14');
    expect(next?.daysUntilWorkout).toBe(7);
  });

  it('handles program starting today and mid-week start monotonically into Week 2', () => {
    // Program starts Wednesday 2026-12-09 (ISO weekday 3), Week 1 has Mon(1) & Fri(5), Week 2 has Wed(3).
    // In a 7-day week starting Wed 2026-12-09:
    // - Fri(5) is 2026-12-11
    // - Mon(1) is 2026-12-14 (day 5 of Week 1)
    // - Week 2 Wed(3) is 2026-12-16
    const start = parseCalendarDate('2026-12-09')!;
    expect(formatCalendarDate(resolveScheduledEntryDate(start, 1, 5))).toBe('2026-12-11');
    expect(formatCalendarDate(resolveScheduledEntryDate(start, 1, 1))).toBe('2026-12-14');
    expect(formatCalendarDate(resolveScheduledEntryDate(start, 2, 3))).toBe('2026-12-16');

    const program = makeProgram({
      start_date: '2026-12-09',
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 1, 'W1 Mon'), makeEntry(102, 5, 'W1 Fri')],
        },
        {
          id: 2,
          week_number: 2,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(201, 3, 'W2 Wed')],
        },
      ],
    });

    // On start day 2026-12-09 -> Fri 2026-12-11
    const onStartDay = findNextScheduledWorkout(program, new Date('2026-12-09T10:00:00Z'), {
      timeZone: 'UTC',
    });
    expect(onStartDay?.entry.id).toBe(102);
    expect(onStartDay?.scheduledDate).toBe('2026-12-11');
    expect(onStartDay?.isBeforeProgramStart).toBe(false);

    // On Saturday 2026-12-12 -> Mon 2026-12-14 (still Week 1, NOT Week 2 Wed!)
    const onSaturday = findNextScheduledWorkout(program, new Date('2026-12-12T10:00:00Z'), {
      timeZone: 'UTC',
    });
    expect(onSaturday?.week.week_number).toBe(1);
    expect(onSaturday?.entry.id).toBe(101);
    expect(onSaturday?.scheduledDate).toBe('2026-12-14');

    // On Tuesday 2026-12-15 -> Week 2 Wed 2026-12-16
    const onTuesday = findNextScheduledWorkout(program, new Date('2026-12-15T10:00:00Z'), {
      timeZone: 'UTC',
    });
    expect(onTuesday?.week.week_number).toBe(2);
    expect(onTuesday?.entry.id).toBe(201);
    expect(onTuesday?.scheduledDate).toBe('2026-12-16');
  });

  it('returns null and completed phase once a past program schedule has fully elapsed', () => {
    const program = makeProgram({
      start_date: '2026-11-02',
      duration_weeks: 2,
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 1, 'W1 Mon')],
        },
        {
          id: 2,
          week_number: 2,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(201, 5, 'W2 Fri')], // 2026-11-13
        },
      ],
    });

    const afterEnd = new Date('2026-11-20T12:00:00Z');
    expect(resolveProgramScheduleState(program, afterEnd, { timeZone: 'UTC' })).toEqual({
      phase: 'completed',
      today: '2026-11-20',
      startDate: '2026-11-02',
      hasStarted: true,
      currentWeekNumber: null,
      daysUntilStart: 0,
    });
    expect(findNextScheduledWorkout(program, afterEnd, { timeZone: 'UTC' })).toBeNull();

    // Exact boundary: daysSinceStart === duration_weeks * 7 - 1 (day 13 -> 2026-11-15) is still in_progress.
    const exactLastDay = new Date('2026-11-15T12:00:00Z');
    expect(resolveProgramScheduleState(program, exactLastDay, { timeZone: 'UTC' })).toEqual({
      phase: 'in_progress',
      today: '2026-11-15',
      startDate: '2026-11-02',
      hasStarted: true,
      currentWeekNumber: 2,
      daysUntilStart: 0,
    });
    // Exact boundary: daysSinceStart === duration_weeks * 7 (day 14 -> 2026-11-16) is completed.
    const firstDayAfterEnd = new Date('2026-11-16T00:05:00Z');
    expect(resolveProgramScheduleState(program, firstDayAfterEnd, { timeZone: 'UTC' })).toEqual({
      phase: 'completed',
      today: '2026-11-16',
      startDate: '2026-11-02',
      hasStarted: true,
      currentWeekNumber: null,
      daysUntilStart: 0,
    });
    expect(findNextScheduledWorkout(program, firstDayAfterEnd, { timeZone: 'UTC' })).toBeNull();
  });

  it('handles a 1-week program across start day, exact last day, and first day after end', () => {
    const program = makeProgram({
      start_date: '2026-05-04', // Monday
      duration_weeks: 1,
      weeks_count: 1,
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 1, 'W1 Mon'), makeEntry(102, 7, 'W1 Sun')],
        },
      ],
    });

    // Day 0 (start day): in_progress, week 1
    expect(
      resolveProgramScheduleState(program, new Date('2026-05-04T09:00:00Z'), { timeZone: 'UTC' }),
    ).toEqual({
      phase: 'in_progress',
      today: '2026-05-04',
      startDate: '2026-05-04',
      hasStarted: true,
      currentWeekNumber: 1,
      daysUntilStart: 0,
    });

    // Day 6 (daysSinceStart === 1 * 7 - 1): still in_progress, week 1, Sunday entry is today
    const lastDay = new Date('2026-05-10T18:00:00Z');
    expect(resolveProgramScheduleState(program, lastDay, { timeZone: 'UTC' })).toEqual({
      phase: 'in_progress',
      today: '2026-05-10',
      startDate: '2026-05-04',
      hasStarted: true,
      currentWeekNumber: 1,
      daysUntilStart: 0,
    });
    const lastDayNext = findNextScheduledWorkout(program, lastDay, { timeZone: 'UTC' });
    expect(lastDayNext?.entry.id).toBe(102);
    expect(lastDayNext?.scheduledDate).toBe('2026-05-10');
    expect(lastDayNext?.isToday).toBe(true);

    // Day 7 (daysSinceStart === 1 * 7): completed, no next workout
    const dayAfterEnd = new Date('2026-05-11T00:05:00Z');
    expect(resolveProgramScheduleState(program, dayAfterEnd, { timeZone: 'UTC' })).toEqual({
      phase: 'completed',
      today: '2026-05-11',
      startDate: '2026-05-04',
      hasStarted: true,
      currentWeekNumber: null,
      daysUntilStart: 0,
    });
    expect(findNextScheduledWorkout(program, dayAfterEnd, { timeZone: 'UTC' })).toBeNull();
  });

  it('picks today entry on active week and rolls over across leap/year-end boundaries', () => {
    // Year-end transition: starts Monday 2026-12-28; Week 1 Sun is 2027-01-03, Week 2 Mon is 2027-01-04.
    const program = makeProgram({
      start_date: '2026-12-28',
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 4, 'Thu Dec 31')],
        },
        {
          id: 2,
          week_number: 2,
          name: null,
          week_type: 'intensity',
          notes: null,
          schedule: [makeEntry(201, 1, 'Mon Jan 4')],
        },
      ],
    });

    const onDec31 = findNextScheduledWorkout(program, new Date('2026-12-31T10:00:00Z'), {
      timeZone: 'UTC',
    });
    expect(onDec31?.entry.id).toBe(101);
    expect(onDec31?.scheduledDate).toBe('2026-12-31');
    expect(onDec31?.isToday).toBe(true);

    const onJan1 = findNextScheduledWorkout(program, new Date('2027-01-01T10:00:00Z'), {
      timeZone: 'UTC',
    });
    expect(onJan1?.week.week_number).toBe(2);
    expect(onJan1?.entry.id).toBe(201);
    expect(onJan1?.scheduledDate).toBe('2027-01-04');
    expect(onJan1?.isToday).toBe(false);
  });

  it('picks nearest upcoming weekday in first scheduled week when start_date is null', () => {
    // 2026-12-09 is Wednesday (ISO weekday 3)
    const now = new Date('2026-12-09T10:00:00Z');
    const program = makeProgram({
      start_date: null,
      weeks: [
        {
          id: 1,
          week_number: 1,
          name: null,
          week_type: 'normal',
          notes: null,
          schedule: [makeEntry(101, 1, 'Mon'), makeEntry(102, 4, 'Thu')],
        },
      ],
    });

    const next = findNextScheduledWorkout(program, now, { timeZone: 'UTC' });
    expect(next?.entry.id).toBe(102);
    expect(next?.scheduledDate).toBe('2026-12-10');
    expect(next?.isToday).toBe(false);
    expect(next?.isBeforeProgramStart).toBe(false);
  });
});
